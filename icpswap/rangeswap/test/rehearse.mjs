export {args} from "./chunked.mjs";
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {inspect} from 'node:util';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory, init} from '../peers/ledger/idl.mjs';

export const named = name => Principal.selfAuthenticating(new TextEncoder().encode('rangeswap/' + name));
export const alice = named('alice');
export const bob = named('bob');
export const deadline = async pic => (BigInt(Math.floor(await pic.getTime())) + 600_000n) * 1_000_000n;

const visitor = Principal.anonymous();
const DIRECT = 0, STAGED_SWAP = 1, ALLOWANCE_SWAP = 2, STAGED_DEPOSIT = 3, ALLOWANCE_DEPOSIT = 4, WITHDRAW = 5;
const ACCEPTED = 0, INVALID = 1, CONFLICT = 2, RETIRED = 3, INSUFFICIENT = 5, POLICY = 6, SLIPPAGE = 7;
const PENDING = 1, FILLED = 2, REFUNDED = 3, REFUSED = 4, DEPOSITED = 5, WITHDRAWN = 6;
const ABSENT = 0, RESERVED = 1, UNKNOWN = 3, PAID = 4, RELEASED = 5, DUST = 6;

export function intent(id, route, amount, overrides) {
  return {
    id: BigInt(id), route, amount: BigInt(amount), zero_for_one: true,
    minimum: route <= ALLOWANCE_SWAP ? 1n : 0n, partial: false,
    fee0: 2n, fee1: 3n, subaccount: [], ...overrides,
  };
}

// The runner verifies the primary pool. Check the installed hash on every
// other canister, including new pools used to reset the market to tick 0.
export async function install({pic, sender}, wasm, arg) {
  const canisterId = await pic.createCanister({sender, controllers: [sender], cycles: 100_000_000_000_000n});
  await pic.installCode({sender, canisterId, wasm, arg});
  const reply = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
  assert.deepEqual(Buffer.from(status.module_hash[0]), createHash('sha256').update(wasm).digest());
  return canisterId;
}

const installPool = ctx => install(ctx, ctx.baseline.wasm, ctx.baseline.constructor.encode([null]));

function client({pic, baseline}, canisterId, sender) {
  return async (name, ...args) => {
    const method = baseline.wire[name];
    const request = {canisterId, sender, method: method.methodName, arg: method.encodeRequest(args)};
    const reply = await (method.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request));
    return method.decodeResponse(reply);
  };
}

const account = (owner, subaccount) => ({owner, subaccount: subaccount ? [subaccount] : []});

function staged(owner) {
  const bytes = owner.toUint8Array();
  const sub = new Uint8Array(32);
  sub[0] = bytes.length;
  sub.set(bytes, 1);
  return sub;
}

export async function ledger(ctx, pool, fee) {
  const {pic, sender} = ctx;
  const wasm = await readFile(new URL('../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm', import.meta.url));
  const id = await install(ctx, wasm, IDL.encode(init({IDL}), [fee]));
  const as = principal => {
    const actor = pic.createActor(idlFactory, id);
    actor.setPrincipal(principal);
    return actor;
  };
  const admin = as(sender);
  assert.equal(await admin.icrc1_fee(), fee);
  await admin.mint(account(pool), 2996n);
  const balance = (owner, sub) => admin.icrc1_balance_of(account(owner, sub));
  assert.equal(await balance(pool), 2996n);
  const spender = account(pool);
  const allowance = owner => admin.icrc2_allowance({account: account(owner), spender});
  return {
    id, fee, allowance, balance,
    history: () => admin.icrc3_get_blocks([{start: 0n, length: 10n}]),
    mint: (owner, amount) => admin.mint(account(owner), BigInt(amount)),
    fault: code => admin.set_fault(code),
    changeFee: amount => admin.set_fee(amount),
    delay: rounds => admin.set_delay(rounds),
    async approve(owner, amount) {
      const result = await as(owner).icrc2_approve({
        spender, amount: BigInt(amount), fee: [fee], expected_allowance: [(await allowance(owner)).allowance],
        expires_at: [await deadline(pic)], from_subaccount: [], memo: [], created_at_time: [],
      });
      assert.equal(result.Err, undefined, inspect(result));
      return result.Ok;
    },
    async stage(owner, amount) {
      const result = await as(owner).icrc1_transfer({
        to: account(pool, staged(owner)), amount: BigInt(amount), fee: [fee],
        from_subaccount: [], memo: [], created_at_time: [],
      });
      assert.equal(result.Err, undefined, inspect(result));
      return result.Ok;
    },
  };
}

export async function setup(ctx, {fresh = false} = {}) {
  const {pic, sender} = ctx;
  const canisterId = fresh ? await installPool(ctx) : ctx.canisterId;
  const as = principal => client(ctx, canisterId, principal);
  const admin = as(sender);
  const token0 = await ledger(ctx, canisterId, 2n);
  const token1 = await ledger(ctx, canisterId, 3n);
  const roles = [sender, alice, bob, visitor, canisterId, token0.id, token1.id];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  assert.equal(await admin('configure', token0.id.toUint8Array(), token1.id.toUint8Array(), 2n, 3n), true);
  assert.equal((await admin('metadata')).tick, 0);
  return {pic, canisterId, admin, as, desk: as(alice), token0, token1, expires: await deadline(pic)};
}

async function poll(pic, read, ready, label) {
  let value;
  for (let i = 0; i < 80; ++i) {
    value = await read();
    if (ready(value)) return value;
    await pic.tick(2);
  }
  assert.fail(label + ' still pending ' + inspect(value, {depth: null}));
}

export function waitFor(pic, desk, id, predicate = op => op.settled) {
  return poll(pic, () => desk('operation', BigInt(id)),
    op => op.id === BigInt(id) && predicate(op), 'request ' + id);
}

async function run({pic, desk}, request, decision, predicate) {
  assert.equal(await desk('submit', request), ACCEPTED, inspect(request));
  const op = await waitFor(pic, desk, request.id, predicate);
  assert.equal(op.id, request.id);
  assert.equal(op.decision, decision, inspect(op));
  return op;
}

function checkFill({used, gross, fee, tick}, ...expected) {
  assert.deepEqual([used, gross, fee, tick], expected);
}

function checkLeg(leg, state, gross, fee, block) {
  assert.deepEqual([leg.state, leg.gross, leg.fee], [state, gross, fee]);
  if (state === PAID) {
    assert.equal(typeof leg.block?.some, 'bigint');
    if (block !== undefined) assert.equal(leg.block.some, block);
  } else {
    assert.equal(leg.block, null);
  }
}

async function balances(desk, a0, a1, r0 = 0n, r1 = 0n) {
  const b = await desk('balances');
  assert.deepEqual([b.available0, b.available1, b.reserved0, b.reserved1], [a0, a1, r0, r1]);
  return b.high;
}

async function physical({canisterId, token0, token1}, owner) {
  return [
    await token0.balance(owner), await token1.balance(owner),
    await token0.balance(canisterId), await token1.balance(canisterId),
  ];
}

async function consumer(ctx, {admin, canisterId}) {
  const id = await installPool(ctx);
  const peer = client(ctx, id, ctx.sender);
  assert.equal(await admin('configure_activity', id.toUint8Array(), false), true);
  assert.equal(await peer('configure_activity', canisterId.toUint8Array(), true), true);
  await peer('set_dispatch_paused', true);
  return peer;
}

async function activity({pic, desk}, peer) {
  const expected = {
    zero_for_one: true, requested: 4000n, effective: 3015n,
    minimum: 2995n, swap_fee: 10n, residual: 985n, gross: 2995n,
  };
  assert.deepEqual({...(await desk('activity_record', 1n)).some}, expected);
  assert.equal(await desk('flush_activity'), true);
  // A paused consumer can acknowledge the frame without applying the fill.
  const unconfirmed = await poll(pic, () => desk('activity_status'),
    x => x.pending && x.outgoing === 0n, 'transport acknowledgement');
  assert.equal(unconfirmed.confirmed, 0n);
  const inbox = await peer('activity_status');
  assert.equal(inbox.count, 0n);
  assert.equal(inbox.incoming, 1n);
  await peer('set_dispatch_paused', false);
  const saved = await poll(pic, () => desk('activity_status'),
    x => x.confirmed === 1n && !x.pending, 'consumer receipt');
  assert.equal(saved.count, 1n);
  assert.equal(await desk('flush_activity'), false);
  assert.equal((await peer('activity_status')).count, 1n);
  assert.deepEqual({...(await peer('activity_record', 1n)).some}, expected);
  assert.equal(await peer('activity_record', 2n), null);
}

// A4 + A8. The output ledger commits at block zero and sends malformed
// bytes. The refund has independent final evidence and must still finish.
async function partialRecovery(ctx) {
  const f = await setup(ctx);
  const {desk, token0, token1, admin, as, expires} = f;
  const peer = await consumer(ctx, f);
  const request = intent(2, ALLOWANCE_SWAP, 4000, {expires, minimum: 2995n, partial: true});
  const guest = as(visitor);
  await assert.rejects(guest('set_mode', 2), /controller required/);
  assert.equal(await guest('submit', request), INVALID);
  assert.equal(await desk('submit', {...request, expires: 1n}), INVALID);
  assert.equal(await desk('submit', {...request, fee0: 1n}), INVALID);
  assert.equal(await desk('submit', {...request, amount: 1_000_000_000_001n}), INVALID);
  assert.equal(await desk('submit', intent(7, DIRECT, 1_000_000_000_000n, {expires})), INSUFFICIENT);
  const method = ctx.baseline.wire.submit;
  const arg = method.encodeRequest([request]).slice(0, -1);
  await assert.rejects(ctx.pic.updateCall({
    canisterId: f.canisterId, sender: alice, method: method.methodName, arg,
  }), /invalid or excessive .*Wire arguments/);
  assert.equal(await balances(desk, 0n, 0n), 0n);

  const initial = await desk('metadata');
  checkFill(await guest('quote', true, 3015n), 3015n, 2995n, 10n, -61);
  checkFill(await desk('quote', true, 4000n), 3015n, 2995n, 10n, -887272);
  checkFill(await desk('quote', false, 4000n), 3015n, 2995n, 10n, 887271);
  assert.equal((await desk('quote', true, 2n)).gross, 0n);
  assert.deepEqual(await desk('metadata'), initial);
  await token0.mint(alice, 10_000n);
  assert.equal(await token0.approve(alice, 4002n), 0n);
  assert.deepEqual(await physical(f, alice), [9998n, 0n, 2996n, 2996n]);
  await token1.fault(2);
  const blocked = await run(f, request, FILLED, s => s.output.state === UNKNOWN && s.refund.state === PAID);
  checkFill(blocked, 3015n, 2995n, 10n, -887272);
  assert.equal(blocked.settled, false);
  assert.equal(blocked.funding.block.some, 1n);
  checkLeg(blocked.output, UNKNOWN, 2995n, 3n);
  checkLeg(blocked.refund, PAID, 985n, 2n, 2n);
  assert.equal(await balances(desk, 0n, 0n, 0n, 2995n), 2n);
  assert.equal((await token0.allowance(alice)).allowance, 0n);
  // Net of the approval, wallet deltas are -3019, +2992. The pool moves
  // +3015, -2995. The remaining 4 and 3 atoms were burned as ledger fees.
  const paid = [6979n, 2992n, 6011n, 1n];
  assert.deepEqual(await physical(f, alice), paid);
  const before = await desk('metadata');
  assert.equal(before.tick, -887272);
  assert.ok(before.records > initial.records);
  const other = as(bob);
  assert.equal((await other('operation', 2n)).id, 0n);
  assert.equal(await other('reconcile', 2n, 1), false);
  assert.equal(await desk('submit', request), ACCEPTED);
  assert.equal(await desk('submit', {...request, minimum: 1n}), CONFLICT);
  assert.equal(await desk('submit', {...request, id: 1n}), RETIRED);
  assert.equal(await desk('submit', intent(3, WITHDRAW, 2995, {expires, zero_for_one: false})), INSUFFICIENT);
  assert.deepEqual(await desk('operation', 2n), blocked);
  assert.deepEqual(await desk('metadata'), before);

  await activity(f, peer);
  assert.deepEqual(await desk('operation', 2n), blocked);
  await balances(desk, 0n, 0n, 0n, 2995n);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await desk('reconcile', 2n, 1), true);
  const settled = await waitFor(f.pic, desk, 2n);
  checkLeg(settled.output, PAID, 2995n, 3n, 0n);
  assert.deepEqual(settled.refund, blocked.refund);
  assert.equal(await balances(desk, 0n, 0n), 2n);
  const confirmed = await desk('metadata');
  assert.ok(confirmed.records > before.records);
  assert.equal(await desk('reconcile', 2n, 1), false);
  assert.equal(await desk('submit', request), ACCEPTED);
  assert.deepEqual(await desk('metadata'), confirmed);
  assert.equal(await admin('set_mode', 0), true);
  // Expiry applies only to first admission. Even a renewed expiry must
  // never turn this retained key into a new debit.
  await f.pic.advanceTime(601_000);
  assert.equal(await desk('submit', request), ACCEPTED);
  assert.equal(await desk('submit', {...request, expires: await deadline(f.pic)}), CONFLICT);
  assert.deepEqual(await physical(f, alice), paid);
  assert.deepEqual(await desk('operation', 2n), settled);
  const input = await token0.history();
  const output = await token1.history();
  assert.equal(input.log_length, 3n);
  assert.equal(output.log_length, 1n);
  // Independent Candid readback of the approval, pull, refund and output.
  const transfers = [...input.blocks, ...output.blocks].map(({id, block}) => {
    const {btype, tx} = Object.fromEntries(block.Map);
    const {amt, fee} = Object.fromEntries(tx.Map);
    return [id, btype.Text, amt.Nat, fee.Nat];
  });
  assert.deepEqual(transfers, [
    [0n, '2approve', 4002n, 2n], [1n, '2xfer', 4000n, 2n],
    [2n, '1xfer', 983n, 2n], [0n, '1xfer', 2992n, 3n],
  ]);
}

// A2 + A3. The two deposits of 100 have different fee semantics. Alice's
// staged balance is never a source of funds for Bob's sweep.
async function depositsAndTrade(ctx) {
  const f = await setup(ctx, {fresh: true});
  const {desk, token0, token1, canisterId, expires, admin, as} = f;
  checkFill(await desk('quote', true, 1000n), 1000n, 996n, 3n, -20);
  checkFill(await desk('quote', false, 1000n), 1000n, 996n, 3n, 19);
  await token0.mint(alice, 5000n);
  assert.equal(await token0.stage(alice, 100n), 0n);
  assert.deepEqual([...await desk('staging_subaccount')], [...staged(alice)]);
  const stagedBalance = () => token0.balance(canisterId, staged(alice));
  assert.equal(await stagedBalance(), 100n);
  const sweep = intent(1, STAGED_DEPOSIT, 100, {expires});
  if (ctx.baseline.wire.operator_limits) {
    assert.equal(await as(bob)('submit',sweep), INSUFFICIENT);
    assert.equal((await as(bob)('operation',1n)).id, 0n);
  } else {
    const denied = await run({...f, desk: as(bob)}, sweep, REFUSED);
    assert.equal(denied.funding.state, RELEASED);
  }
  await balances(as(bob), 0n, 0n);
  assert.equal(await stagedBalance(), 100n);
  const deposited = await run(f, sweep, DEPOSITED);
  assert.equal(deposited.funding.block.some, 1n);
  assert.equal(await stagedBalance(), 0n);
  await balances(desk, 98n, 0n);
  assert.deepEqual(await physical(f, alice), [4898n, 0n, 3094n, 2996n]);

  await token0.approve(alice, 102n);
  await run(f, intent(2, ALLOWANCE_DEPOSIT, 100, {expires}), DEPOSITED);
  await balances(desk, 198n, 0n);
  assert.deepEqual(await physical(f, alice), [4794n, 0n, 3194n, 2996n]);
  await token0.stage(alice, 804n);
  await run(f, intent(3, STAGED_DEPOSIT, 804, {expires}), DEPOSITED);
  assert.equal(await balances(desk, 1000n, 0n), 3n);
  const before = await desk('metadata');
  assert.equal(before.tick, 0);
  assert.equal(await desk('submit', intent(4, DIRECT, 1000, {expires, minimum: 997n})), SLIPPAGE);
  assert.deepEqual(await desk('metadata'), before);
  assert.equal(await balances(desk, 1000n, 0n), 3n);
  const trade = await run(f, intent(5, DIRECT, 1000, {expires, minimum: 996n}), FILLED);
  checkFill(trade, 1000n, 996n, 3n, -20);
  assert.equal((await desk('metadata')).records, before.records + 1n);
  await balances(desk, 0n, 996n);
  assert.deepEqual(await physical(f, alice), [3988n, 0n, 3996n, 2996n]);

  const subaccount = Array(32).fill(42);
  const withdrawal = intent(6, WITHDRAW, 996, {expires, zero_for_one: false, subaccount});
  assert.equal(await desk('submit', {...withdrawal, subaccount: subaccount.slice(1)}), INVALID);
  assert.equal(await admin('set_mode', 1), true);
  assert.equal(await desk('submit', intent(7, STAGED_DEPOSIT, 100, {expires})), POLICY);
  const paid = await run(f, withdrawal, WITHDRAWN);
  assert.deepEqual(await desk('list_operations', 0n, 2), [1n, 2n]);
  assert.deepEqual(await desk('list_operations', 2n, 32), [3n, 5n, 6n]);
  assert.deepEqual(await as(bob)('list_operations', 0n, 32), ctx.baseline.wire.operator_limits ? [] : [1n]);
  checkLeg(paid.output, PAID, 996n, 3n, 0n);
  assert.deepEqual([...paid.subaccount], subaccount);
  assert.equal(paid.expires, expires);
  assert.equal(paid.partial, false);
  await balances(desk, 0n, 0n);
  assert.equal(await token1.balance(alice, Uint8Array.from(subaccount)), 993n);
  assert.deepEqual(await physical(f, alice), [3988n, 0n, 3996n, 2000n]);
}

// A3 in the opposite direction. Staging pays its own fee and the sweep
// consumes 1003. Only 1000 enters the AMM.
async function stagedSwap(ctx) {
  const f = await setup(ctx, {fresh: true});
  const {desk, token1, canisterId, expires} = f;
  await token1.mint(alice, 1006n);
  await token1.stage(alice, 1003n);
  const request = intent(1, STAGED_SWAP, 1000, {zero_for_one: false, expires, minimum: 996n});
  const trade = await run(f, request, FILLED);
  checkFill(trade, 1000n, 996n, 3n, 19);
  checkLeg(trade.output, PAID, 996n, 2n, 0n);
  assert.equal(trade.refund.state, ABSENT);
  await balances(desk, 0n, 0n);
  assert.equal(await token1.balance(canisterId, staged(alice)), 0n);
  assert.deepEqual(await physical(f, alice), [994n, 0n, 2000n, 3996n]);
  if (ctx.baseline.wire.operator_limits) {
    const before = await desk('metadata');
    assert.equal(await desk('submit', {...request, id: 2n}), INSUFFICIENT);
    assert.deepEqual(await desk('metadata'), before);
    assert.equal((await desk('operation', 2n)).id, 0n);
  } else {
    await run(f, {...request, id: 2n}, REFUSED);
  }
  assert.deepEqual(await physical(f, alice), [994n, 0n, 2000n, 3996n]);
}

// A4. Failing either the full-fill condition or the gross minimum after
// funding assigns all input to a refund and leaves the original market.
async function compensation(ctx) {
  const f = await setup(ctx, {fresh: true});
  const {desk, token0, token1, expires} = f;
  await token0.mint(alice, 20_000n);
  for (const [id, partial, minimum] of [[1n, false, 2995n], [2n, true, 2996n]]) {
    await token0.approve(alice, 4002n);
    const op = await run(f, intent(id, ALLOWANCE_SWAP, 4000, {expires, partial, minimum}), REFUNDED);
    assert.deepEqual([op.used, op.gross, op.output.state], [0n, 0n, ABSENT]);
    checkLeg(op.refund, PAID, 4000n, 2n);
    assert.equal((await desk('metadata')).tick, 0);
    assert.equal((await desk('activity_status')).count, 0n);
    assert.deepEqual(await physical(f, alice), [20_000n - 6n * id, 0n, 2996n, 2996n]);
  }

  // Precisely fee-sized residual stays spendable. A definitive ledger
  // refusal releases the entire gross output just once.
  await token0.approve(alice, 3019n);
  await token1.fault(1);
  const request = intent(3, ALLOWANCE_SWAP, 3017, {expires, partial: true, minimum: 2995n});
  const op = await run(f, request, FILLED);
  checkFill(op, 3015n, 2995n, 10n, -887272);
  checkLeg(op.output, RELEASED, 2995n, 3n);
  assert.deepEqual([op.refund.state, op.refund.gross, op.refund.block], [DUST, 2n, null]);
  await balances(desk, 2n, 2995n);
  const before = await desk('metadata');
  assert.equal(await desk('submit', request), ACCEPTED);
  assert.equal(await desk('reconcile', 3n, 1), false);
  assert.deepEqual(await desk('metadata'), before);
  await balances(desk, 2n, 2995n);
  assert.deepEqual(await physical(f, alice), [16_967n, 0n, 6013n, 2996n]);
  await token0.stage(alice, 100n);
  await run(f, intent(4, STAGED_DEPOSIT, 100, {expires}), DEPOSITED);
  await run(f, intent(5, WITHDRAW, 100, {expires}), WITHDRAWN);
  await balances(desk, 0n, 2995n);
  assert.deepEqual((await desk('operation', 3n)).refund, op.refund);
  assert.deepEqual(await physical(f, alice), [16_963n, 0n, 6011n, 2996n]);
}

// A8. A lost pull reply must not become a second debit. When reconciliation
// finds the payment during a pause, hold the refund until dispatch resumes.
async function heldRefund(ctx) {
  const f = await setup(ctx, {fresh: true});
  const {pic, admin, desk, token0, expires, as} = f;
  await token0.mint(alice, 1004n);
  await token0.approve(alice, 1002n);
  await token0.fault(2);
  const request = intent(1, ALLOWANCE_SWAP, 1000, {expires, minimum: 996n});
  await run(f, request, PENDING, s => s.funding.state === UNKNOWN);
  const afterPull = [0n, 0n, 3996n, 2996n];
  assert.deepEqual(await physical(f, alice), afterPull);
  assert.equal(await desk('submit', request), ACCEPTED);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await desk('reconcile', 1n, 0), true);
  const held = await waitFor(pic, desk, 1n, s => s.decision === REFUNDED);
  checkLeg(held.refund, RESERVED, 1000n, 2n);
  assert.equal(held.settled, false);
  assert.equal(held.funding.block.some, 1n);
  assert.equal(await desk('resume', 1n), false);
  await pic.tick(6);
  assert.deepEqual(await physical(f, alice), afterPull);
  await balances(desk, 0n, 0n, 1000n, 0n);
  assert.equal((await desk('metadata')).tick, 0);
  assert.equal(await admin('set_mode', 0), true);
  assert.equal(await as(bob)('resume', 1n), false);
  await token0.changeFee(4n);
  assert.equal(await desk('resume', 1n), true);
  const feeHold = await waitFor(pic, desk, 1n, s => s.refund.state === 7);
  assert.equal(feeHold.settled, false);
  assert.equal(await desk('resume', 1n), false);
  await balances(desk, 0n, 0n, 1000n, 0n);
  assert.deepEqual(await physical(f, alice), afterPull);
  assert.equal((await token0.history()).log_length, 2n);
  await token0.changeFee(2n);
  assert.equal(await desk('resume', 1n), true);
  const restored = await waitFor(pic, desk, 1n);
  checkLeg(restored.refund, PAID, 1000n, 2n, 2n);
  assert.equal(await desk('resume', 1n), false);
  await balances(desk, 0n, 0n);
  assert.deepEqual(await physical(f, alice), [998n, 0n, 2996n, 2996n]);
}

// A4. Both updates enter ingress before the first round runs. Both owners
// saw the same capacity and used the same request number. Exactly one can
// consume the range. Neither owner can be charged for the other's transfer.
async function compete(ctx) {
  const f = await setup(ctx, {fresh: true});
  const {pic, canisterId, as, token0, token1, expires} = f;
  const traders = [alice, bob];
  const method = ctx.baseline.wire.submit;
  const request = intent(1, ALLOWANCE_SWAP, 4000, {expires, partial: true, minimum: 2995n});
  const payload = method.encodeRequest([request]);
  for (const owner of traders) {
    await token0.mint(owner, 4004n);
    await token0.approve(owner, 4002n);
    checkFill(await as(owner)('quote', true, 4000n), 3015n, 2995n, 10n, -887272);
  }
  const tickets = [];
  for (const sender of traders) {
    tickets.push(await pic.client.submitCall({canisterId, sender, method: method.methodName, payload}));
  }
  for (const ticket of tickets) {
    const reply = await pic.client.awaitCall(ticket);
    assert.equal(method.decodeResponse(new Uint8Array(reply.body)), ACCEPTED);
  }
  const decisions = [];
  for (const owner of traders) {
    const desk = as(owner);
    const op = await waitFor(pic, desk, 1n);
    decisions.push(op.decision);
    const won = op.decision === FILLED;
    if (won) checkFill(op, 3015n, 2995n, 10n, -887272);
    assert.equal(op.output.state, won ? PAID : ABSENT);
    checkLeg(op.refund, PAID, won ? 985n : 4000n, 2n);
    assert.equal(await token0.balance(owner), won ? 983n : 3998n);
    assert.equal(await token1.balance(owner), won ? 2992n : 0n);
    await balances(desk, 0n, 0n);
  }
  assert.deepEqual(decisions.sort(), [FILLED, REFUNDED]);
  assert.equal(await token0.balance(canisterId), 6011n);
  assert.equal(await token1.balance(canisterId), 1n);
  assert.equal((await f.desk('activity_status')).count, 1n);
}

export async function seed(ctx) {
  await partialRecovery(ctx);
  await depositsAndTrade(ctx);
  await stagedSwap(ctx);
  await compensation(ctx);
  await heldRefund(ctx);
  await compete(ctx);
}
