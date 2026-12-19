// Populated KEEP and its refusal control. Use the same exact image for both
// arguments. The rejection run holds one blocked Takt operation. The success
// run drains Takt and keeps an *unscheduled* payment in the private book.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, named, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

import {IDL} from '@icp-sdk/core/candid';
import {createHash} from 'node:crypto';

// Prepare the identical image *before* dispatch so uploading its chunks
// cannot give the physical callback additional rounds to retire.
async function stage({pic, canisterId, sender, baseline}) {
  const targetSubnetId = await pic.getCanisterSubnetId(canisterId);
  const management = (method, type, value) => pic.updateCall({
    canisterId: Principal.managementCanister(), sender, targetSubnetId, method,
    arg: IDL.encode([type], [value]),
  });
  const blob = IDL.Vec(IDL.Nat8);
  const entry = IDL.Record({hash: blob});
  const hashes = [];
  const target = IDL.Record({canister_id: IDL.Principal});
  const id = {canister_id: canisterId};
  const stored = await management('stored_chunks', target, id);
  assert.deepEqual(IDL.decode([IDL.Vec(entry)], stored)[0], []);
  for (let offset = 0; offset < baseline.wasm.length; offset += 1048576) {
    const chunk = baseline.wasm.subarray(offset, offset + 1048576);
    const bytes = await management('upload_chunk', IDL.Record({canister_id: IDL.Principal, chunk: blob}),
      {...id, chunk});
    const [item] = IDL.decode([entry], bytes);
    assert.deepEqual(Buffer.from(item.hash), createHash('sha256').update(chunk).digest());
    hashes.push(item);
  }
  const opts = IDL.Record({skip_pre_upgrade: IDL.Opt(IDL.Bool),
    wasm_memory_persistence: IDL.Opt(IDL.Variant({keep: IDL.Null, replace: IDL.Null}))});
  const install = IDL.Record({mode: IDL.Variant({upgrade: IDL.Opt(opts)}),
    target_canister: IDL.Principal, store_canister: IDL.Opt(IDL.Principal),
    chunk_hashes_list: IDL.Vec(entry), wasm_module_hash: blob,
    arg: blob, sender_canister_version: IDL.Opt(IDL.Nat64)});
  return async () => {
    try {
      await assert.rejects(management('install_chunked_code', install, {
        mode: {upgrade: [{skip_pre_upgrade: [], wasm_memory_persistence: [{keep: null}]}]},
        target_canister: canisterId, store_canister: [], chunk_hashes_list: hashes,
        wasm_module_hash: Buffer.from(baseline.wasmSha256, 'hex'),
        arg: baseline.constructor.encode([null]), sender_canister_version: [],
      }), /typed-root KEEP requires drained callbacks and executor tasks/);
    } finally {
      await management('clear_chunk_store', target, id);
    }
  };
}

const operator = named('keep-operator');
const PULL = 2, DEPOSIT = 4;
const OK = 0, CONFLICT = 2, RETIRED = 3, POLICY = 6;
const RESERVED = 1, UNKNOWN = 3, PAID = 4;
const PAUSED = 2, EXIT_ONLY = 1;

const client = (ctx, image, principal) => (...args) => ctx.callAs(principal, image, ...args);

async function pause(f) {
  for (let i = 0; i < 20; ++i) {
    const status = await f.admin('set_dispatch_paused', true);
    assert.equal(status.paused, true);
    if (status.pending_call_callbacks === 0n && status.pending_timer_callbacks === 0) return;
    await f.pic.tick(2);
  }
  assert.fail('SDK physical callbacks did not drain');
}

async function ledgers(f) {
  const values = [];
  for (const token of [f.token0, f.token1]) {
    const balances = [];
    for (const principal of [alice, bob, f.canisterId]) balances.push(await token.balance(principal));
    const {log_length, blocks} = await token.history();
    assert.equal(log_length, BigInt(blocks.length), 'fixture exceeded the observed page');
    values.push({balances, blocks});
  }
  return values;
}

async function snapshot(ctx, f, image) {
  const lp = client(ctx, image, alice), trader = client(ctx, image, bob);
  return {
    meta: await lp('metadata'),
    market: await lp('pool_terms'),
    tickTable: await lp('ticks', -887273, 64),
    lpIds: await lp('positions', alice.toUint8Array(), 0n, 32),
    position: await lp('position', 1n),
    order: await lp('liquidity_receipt', 3n),
    lp: await lp('balances'),
    lpDeposit: await lp('operation', 1n),
    trading: await trader('balances'),
    ids: await trader('list_operations', 0n, 32),
    sale: await trader('operation', 7n),
    second: await trader('operation', 8n),
    activity: await lp('activity_status'),
    fill: await lp('activity_record', 1n),
    role: (await client(ctx, image, operator)('pool_terms')).role,
    custody: await ledgers(f),
  };
}

async function preparePosition(ctx, f) {
  const {token0, desk, expires, pic} = f;
  await token0.mint(alice, 3004n);
  await token0.approve(alice, 3002n);
  const rejectWhileCalling = await stage(ctx);
  await token0.delay(255);
  const deposit = intent(1, DEPOSIT, 3000, {expires});
  assert.equal(await desk('submit', deposit), OK);
  // Only one tick per probe here. With two ticks between probes, the whole
  // ledger call can retire before the controller receives the pause request.
  for (let i = 0; i < 20; ++i) {
    if ((await desk('operation', 1n)).funding.state === 2) break;
    await pic.tick(1);
  }
  const status = await f.admin('set_dispatch_paused', true);
  assert.equal(status.pending_call_callbacks, 1n);
  await rejectWhileCalling();
  await pause(f);
  assert.equal((await desk('operation', 1n)).settled, false);
  assert.equal(await token0.balance(f.canisterId), 5996n);
  assert.equal((await desk('balances')).available0, 0n);
  assert.equal(await desk('submit', deposit), OK);
  assert.equal(await desk('submit', {...deposit, id:2n}), POLICY);
  assert.equal(await f.admin('set_mode', PAUSED), false);
  assert.equal(await f.admin('set_access', operator.toUint8Array(), 3), false);
  assert.equal((await f.admin('set_dispatch_paused', false)).paused, false);
  assert.equal((await waitFor(pic, desk, 1n)).funding.block.some, 1n);
  assert.equal((await desk('balances')).available0, 3000n);
  assert.equal((await token0.history()).log_length, 2n);
  const place = {
    id: 3n, op: 7, position: 1n, lower: 0, upper: 0, desired0: 0n, desired1: 0n,
    liquidity: [], minimum0: 0n, minimum1: 0n, other: Principal.anonymous().toUint8Array(),
    limit: 120, order: 0n, fee0: 2n, fee1: 3n, expires, subaccount: [],
  };
  assert.equal(await desk('liquidity', {...place, id: 2n, op: 1, position: 0n,
    lower: 60, upper: 180, desired0: 3000n, limit: 0, liquidity: [503033n]}), OK);
  await waitFor(pic, desk, 2n);
  assert.equal(await desk('liquidity', place), OK);
  const position = await desk('position', 1n);
  assert.deepEqual([position.order, position.state, position.limit], [1n, 1, 120]);
  assert.deepEqual([...position.owner], [...alice.toUint8Array()]);
  return place;
}

export async function seed(ctx) {
  const f = await setup(ctx);
  const {admin, desk, as, token0, token1, pic, expires} = f;
  const trader = as(bob);
  await assert.rejects(desk('set_dispatch_paused', true), /controller required/);
  assert.equal(await admin('set_access', operator.toUint8Array(), 3), true);
  const place = await preparePosition(ctx, f);
  await token0.mint(bob, 4004n);
  await token0.approve(bob, 4002n);
  const sale = intent(7, PULL, 4000, {expires, minimum: 2995n, partial: true});
  // The actual transfer committed at block zero. Simulate a lost receipt.
  await token1.fault(2);
  assert.equal(await trader('submit', sale), OK);
  const blocked = await waitFor(pic, trader, 7n,
    row => row.output.state === UNKNOWN && row.refund.state === PAID);
  assert.deepEqual([blocked.used, blocked.gross, blocked.refund.gross, blocked.settled],
    [3015n, 2995n, 985n, false]);
  assert.equal((await trader('balances')).reserved1, 2995n);
  assert.equal(await token1.balance(bob), 2992n);
  assert.equal(await admin('set_mode', PAUSED), true);
  await pause(f);
  if (ctx.expectedRejection) {
    return {f, sale, place, before: await snapshot(ctx, f, ctx.baseline)};
  }

  // Abandon the first pause and drain logical work on the old image.
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  if (ctx.baseline.wire.assist_reconcile_at) {
    await assert.rejects(trader('assist_reconcile_at', bob.toUint8Array(), 7n, 1, 0n), /controller required/);
    const prove = (owner, block) => admin('assist_reconcile_at', owner.toUint8Array(), 7n, 1, block);
    assert.equal(await prove(alice, 0n), false);
    assert.equal(await prove(bob, 1n), false);
    assert.equal((await trader('balances')).reserved1, 2995n);
    assert.equal(await prove(bob, 0n), true);
    assert.equal(await prove(bob, 0n), false);
    assert.equal(await token1.balance(bob), 2992n);
  } else {
    assert.equal(await trader('reconcile', 7n, 1), true);
  }
  assert.equal((await waitFor(pic, trader, 7n)).output.block.some, 0n);
  assert.equal(await admin('set_mode', 0), true);
  // A second pull from the other ledger commits before its reply is lost.
  // Recovery under a business hold owes a refund, with no Takt task yet.
  await token1.approve(bob, 1003n);
  await token1.fault(2);
  const second = intent(8, PULL, 1000, {expires, zero_for_one: false});
  assert.equal(await trader('submit', second), OK);
  await waitFor(pic, trader, 8n, row => row.funding.state === UNKNOWN);
  assert.equal(await admin('set_mode', PAUSED), true);
  if (ctx.baseline.wire.assist_reconcile_at) {
    assert.equal(await admin('assist_reconcile_at', bob.toUint8Array(), 8n, 0, 0n), false);
    assert.equal(await admin('assist_reconcile_at', bob.toUint8Array(), 8n, 0, 2n), true);
  } else {
    assert.equal(await trader('reconcile', 8n, 0), true);
  }
  const held = await waitFor(pic, trader, 8n, row => row.refund.state === RESERVED);
  assert.deepEqual([held.funding.block.some, held.refund.gross, held.refund.execution, held.settled],
    [2n, 1000n, null, false]);
  assert.equal(await trader('resume', 8n), false);
  assert.equal(await admin('set_mode', EXIT_ONLY), true);
  await pause(f);
  const before = await snapshot(ctx, f, ctx.baseline);
  assert.equal(before.meta.mode, EXIT_ONLY);
  assert.equal(before.role, 3);
  assert.deepEqual(before.lpIds, [1n]);
  assert.deepEqual(before.ids, [7n, 8n]);
  assert.equal(before.activity.count, 1n);
  assert.deepEqual([before.trading.high, before.trading.available1, before.trading.reserved1], [8n, 0n, 1000n]);
  assert.deepEqual(before.custody.map(x => x.balances), [[0n, 983n, 9011n], [0n, 1986n, 1001n]]);
  return {f, sale, second, place, before};
}

export async function rollback(ctx) {
  const {f, sale, before} = ctx.state;
  const {desk, admin, as, pic, token1} = f;
  const trader = as(bob);
  assert.deepEqual(await snapshot(ctx, f, ctx.baseline), before);
  // A fresh history lookup requires an outgoing SDK call. It fails while
  // the old image remains paused even though the ledger has the receipt.
  assert.equal(await trader('reconcile', 7n, 1), false);
  assert.equal(await trader('submit', sale), OK);
  assert.equal(await trader('submit', {...sale, amount: 3999n}), CONFLICT);
  assert.deepEqual(await snapshot(ctx, f, ctx.baseline), before);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  assert.equal(await desk('reconcile', 7n, 1), false);
  if (ctx.baseline.wire.assist_reconcile_at) {
    await assert.rejects(trader('assist_reconcile_at', bob.toUint8Array(), 7n, 1, 0n), /controller required/);
    const prove = (owner, block) => admin('assist_reconcile_at', owner.toUint8Array(), 7n, 1, block);
    assert.equal(await prove(alice, 0n), false);
    assert.equal(await prove(bob, 1n), false);
    assert.equal((await trader('balances')).reserved1, 2995n);
    assert.equal(await prove(bob, 0n), true);
    assert.equal(await prove(bob, 0n), false);
    assert.equal(await token1.balance(bob), 2992n);
  } else {
    assert.equal(await trader('reconcile', 7n, 1), true);
  }
  const closed = await waitFor(pic, trader, 7n);
  assert.equal(closed.output.block.some, 0n);
  assert.deepEqual(closed.refund, before.sale.refund);
  assert.equal((await trader('balances')).reserved1, 0n);
  assert.deepEqual(await ledgers(f), before.custody);
  assert.ok((await desk('metadata')).records > before.meta.records);
  return 'Rejected blocked output, kept the old dispatch pause and settled block zero after manual resume';
}

export async function verify(ctx) {
  const {f, sale, second, before, place} = ctx.state;
  const old = client(ctx, ctx.baseline, bob), trader = client(ctx, ctx.current, bob);
  const operatorClient = client(ctx, ctx.current, operator);
  for (const image of [ctx.baseline, ctx.current]) {
    assert.deepEqual(await snapshot(ctx, f, image), before);
  }
  await assert.rejects(old('set_mode', 0), /controller required/);
  assert.equal(await f.desk('resume', 8n), false);
  assert.equal(await f.desk('liquidity', place), OK);
  assert.equal(await old('submit', sale), OK);
  assert.equal(await trader('submit', second), OK);
  assert.equal(await old('submit', {...second, amount: 999n}), CONFLICT);
  assert.equal(await old('submit', {...sale, id: 6n}), RETIRED);
  assert.equal(await trader('submit', {...second, id: 9n}), POLICY);
  assert.deepEqual(await snapshot(ctx, f, ctx.current), before);

  // No set_dispatch_paused(false) on the successor. This payment proves
  // automatic dispatch resumption, reattached timers and the original terms.
  assert.equal(await old('resume', 8n), true);
  const after = await waitFor(f.pic, trader, 8n);
  assert.equal(await trader('resume', 8n), false);
  assert.equal(await old('reconcile', 8n, 2), false);
  assert.deepEqual(after.funding, before.second.funding);
  assert.deepEqual([after.refund.state, after.refund.gross, after.refund.fee, after.refund.block.some],
    [PAID, 1000n, 3n, 3n]);
  const final = await snapshot(ctx, f, ctx.baseline);
  assert.deepEqual(final, await snapshot(ctx, f, ctx.current));
  assert.deepEqual(final.sale, before.sale);
  assert.deepEqual({...final.trading}, {...before.trading, reserved1: 0n});
  assert.deepEqual(final.custody[0], before.custody[0]);
  assert.deepEqual(final.custody[1].balances, [0n, 2983n, 1n]);
  assert.equal(final.custody[1].blocks.length, 4);
  assert.deepEqual(final.custody[1].blocks.slice(0, 3), before.custody[1].blocks);
  assert.deepEqual(final.position, before.position);
  assert.deepEqual({...final.meta}, {...before.meta, records: before.meta.records + 3n});
  assert.equal(await operatorClient('set_operator_mode', 0), true);
  assert.equal(await f.admin('set_access', operator.toUint8Array(), 0), true);
  assert.equal(await operatorClient('set_operator_mode', PAUSED), false);
  assert.equal((await f.desk('metadata')).mode, 0);
  return 'Preserved market, order, authority, high-water marks and receipts. One held refund paid 997 after KEEP';
}
