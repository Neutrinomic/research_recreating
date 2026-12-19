// The activated path uses no seed liquidity. The test ledgers' pre-existing
// 2,996 atoms per vault are external surplus, excluded from every state delta.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, deadline, install, intent, ledger, named, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const RESTING = 1, SELECTED = 2, FILLED = 3, CANCELED = 4, EXECUTING = 5, FAILED = 6, DISABLED = 7;
const MINT = 1, REDUCE = 4, PLACE = 7, CANCEL = 8;
const bytes = p => p.toUint8Array();
const registry = named('order-registry');

export async function pulse(pic, ms = 1_100) {
  await pic.tick(5);
  await pic.advanceTime(ms);
  await pic.tick(8);
}

export async function market(ctx, fresh = true, pair = false) {
  const {pic, sender, baseline} = ctx;
  const pool = fresh ? await install(ctx, baseline.wasm, baseline.constructor.encode([null])) : ctx.canisterId;
  const as = principal => async (name, ...args) => {
    const m = baseline.wire[name];
    const request = {sender: principal, canisterId: pool, method: m.methodName, arg: m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
  const desk = as(alice), taker = as(bob), admin = as(sender), factory = as(registry);
  const ledgers = [await ledger(ctx, pool, 2n), await ledger(ctx, pool, 3n)];
  if (ledgers[0].id.toText() > ledgers[1].id.toText()) ledgers.reverse();
  const [left, right] = ledgers;
  const roles = [sender, alice, bob, registry, pool, left.id, right.id];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const terms = {expires: await deadline(pic), fee0: left.fee, fee1: right.fee};
  assert.equal(await admin('authorize_registry', bytes(registry)), true);
  assert.equal(await factory('activate_pool', 1n, bytes(alice), bytes(left.id), bytes(right.id),
    left.fee, right.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  assert.equal(await admin('set_mode', 0), true);
  const command = (id, op, extra = {}) => ({
    ...terms, id: BigInt(id), op, position: op === MINT ? 0n : 1n,
    lower: 0, upper: 0, desired0: 0n, desired1: 0n, minimum0: 0n, minimum1: 0n,
    liquidity: [], limit: 0, order: 0n, other: bytes(Principal.anonymous()), subaccount: [], ...extra,
  });
  async function deposit(token, owner, amount) {
    const caller = as(owner);
    await token.mint(owner, amount + 2n * token.fee);
    await token.approve(owner, amount + token.fee);
    const req = intent(1, 4, amount, {...terms, zero_for_one: token === left});
    assert.equal(await caller('submit', req), 0);
    assert.equal((await waitFor(pic, caller, 1)).funding.state, 4);
    assert.equal(await token.balance(owner), 0n);
  }
  async function trade(id, zero_for_one, amount, output, tick) {
    const req = intent(id, 0, amount, {...terms, zero_for_one, minimum: output});
    assert.equal(await taker('submit', req), 0);
    const op = await waitFor(pic, taker, id);
    assert.deepEqual([op.tick, op.gross, op.used], [tick, output, amount]);
  }
  await deposit(left, alice, pair ? 6000n : 3000n);
  assert.equal(await desk('liquidity', command(2, MINT, {lower: 60, upper: 180, desired0: 3000n})), 0);
  assert.equal(await desk('liquidity', command(3, PLACE, {limit: 120})), 0);
  if (pair) {
    assert.equal(await desk('liquidity', command(4, MINT, {lower: 60, upper: 180, desired0: 3000n})), 0);
    assert.equal(await desk('liquidity', command(5, PLACE, {position: 2n, limit: 120})), 0);
    await deposit(right, bob, 6092n);
    await trade(2, false, 6092n, 5999n, 180);
  } else {
    await deposit(right, bob, 3050n);
    await trade(2, false, 3047n, 2999n, 180);
  }
  const position = () => desk('position', 1n);
  const p = await position();
  assert.deepEqual([p.state, p.principal1, p.income1], [SELECTED, 3036n, 8n]);
  assert.equal(await admin('begin_order'), 0n, 'only fixtures accept manual worker calls');
  assert.equal(await desk('active_worker'), 0n);
  return {pic, pool, left, right, desk, taker, admin, factory, command, trade, position,
    as, expires: terms.expires};
}

export async function started({pic, desk, position}) {
  await pulse(pic);
  const worker = await desk('active_worker');
  assert.ok(worker > 0n);
  assert.equal((await position()).state, EXECUTING);
  assert.equal(await desk('execute_order', worker), false);
  return worker;
}

async function paidOnce(f, state, gross = 3044n) {
  const {pic, pool, left, right, desk, taker, position} = f;
  const result = await desk('order_result', 1n);
  assert.deepEqual([result.request, result.position, result.state], state ? [4n, 1n, state] : [0n, 0n, 0]);
  assert.equal((await taker('order_result', 1n)).request, 0n);
  const op = await waitFor(pic, desk, 4);
  assert.deepEqual([op.output.state, op.refund.state, op.refund.gross], [0, 4, gross]);
  assert.equal((await position()).id, 0n);
  assert.equal(await desk('active_worker'), 0n);
  assert.equal(await right.balance(alice), gross - right.fee);
  await pulse(pic, 90_000);
  assert.equal((await desk('balances')).high, 4n);
  assert.equal(await right.balance(alice), gross - right.fee, 'late wake paid twice');
  const vault = await desk('metadata'), b = await taker('balances'), a = await desk('balances');
  assert.equal(await left.balance(pool), 2996n + vault.inventory0 + b.available0 + a.available0);
  assert.equal(await right.balance(pool), 2996n + vault.inventory1 + b.available1 + a.available1);
}

async function reversal(f) {
  const {pic, desk, trade, position, right} = f;
  const first = await started(f);
  await trade(3, true, 3n, 2n, 179);
  await pulse(pic);
  const p = await position();
  assert.deepEqual([p.state, p.order, p.principal0, p.principal1], [RESTING, 1n, 1n, 3034n]);
  assert.equal((await desk('balances')).high, 3n);
  assert.equal(await desk('active_worker'), 0n);
  assert.equal(await right.balance(alice), 0n);
  await trade(4, false, 4n, 1n, 180);
  const second = await started(f);
  assert.ok(second > first);
  assert.equal(await desk('execute_order', first), false);
  const current = await position();
  await pulse(pic);
  await paidOnce(f, FILLED, current.principal1 + current.income1);
}

async function recover(ctx, f) {
  const {pic, pool, desk, admin, position} = f;
  const {baseline, sender} = ctx;
  assert.equal(await admin('set_mode', 1), true);
  assert.equal((await position()).state, SELECTED);
  await pic.tick(10);
  await pic.upgradeCanister({
    canisterId: pool, sender, wasm: baseline.wasm, arg: baseline.constructor.encode([null]),
    upgradeModeOptions: {skip_pre_upgrade: [], wasm_memory_persistence: [{keep: null}]},
  });
  const reply = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(pool),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: pool}]),
  });
  const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
  assert.equal(Buffer.from(status.module_hash[0]).toString('hex'), baseline.wasmSha256);
  await pulse(pic);
  assert.equal(await desk('active_worker'), 0n);
  assert.equal((await position()).state, SELECTED, 'KEEP lost the pending order');
  assert.equal(await admin('set_mode', 0), true);
  const first = await started(f);
  await admin('set_dispatch_paused', true);
  await pulse(pic, 13_000);
  assert.equal(await desk('active_worker'), first);
  await admin('set_dispatch_paused', false);
  await pic.tick(8);
  const second = await desk('active_worker');
  assert.ok(second > first, 'watchdog did not recover the lost delivery');
  assert.equal(await desk('execute_order', first), false);
  await pulse(pic);
  await paidOnce(f, FILLED);
}

async function stop(f, kind, op, executing) {
  const {pic, desk, admin, factory, command, position, taker} = f;
  const worker = executing ? await started(f) : 0n;
  if (kind === 'retire') assert.equal(await factory('retire_pool', 1n), true);
  if (kind === 'withdraw') assert.equal(await admin('set_mode', 1), true);
  if (kind === 'disable') assert.equal(await admin('set_orders_enabled', false), true);
  await pulse(pic, 15_000);
  assert.equal(await desk('active_worker'), 0n);
  assert.equal(await desk('execute_order', worker), false);
  const p = await position();
  if (kind !== 'withdraw') assert.equal(p.state, DISABLED);
  const exit = command(4, op, op === CANCEL ? {order: 1n} : {liquidity: p.liquidity});
  assert.notEqual(await taker('liquidity', exit), 0);
  assert.notEqual(await desk('liquidity', {...exit, minimum1: 3045n}), 0);
  assert.deepEqual(await position(), p);
  assert.equal(await desk('liquidity', exit), 0);
  assert.equal(await desk('liquidity', exit), 0);
  await paidOnce(f, op === CANCEL ? CANCELED : 0);
}

async function timeout(f) {
  const {pic, desk, position, command} = f;
  let previous = await started(f);
  for (const ms of [13_000, 25_000]) {
    await pulse(pic, ms);
    const current = await desk('active_worker');
    assert.ok(current > previous);
    previous = current;
  }
  await pulse(pic, 50_000);
  assert.equal(await desk('active_worker'), 0n);
  const p = await position();
  assert.equal(p.state, FAILED);
  assert.equal(await desk('liquidity', command(4, REDUCE, {liquidity: p.liquidity})), 0);
  await paidOnce(f, 0);
}

// Both orders convert in the same swap. The second order is popped first.
// There is no intervening update to prompt the scheduler to drain the queue.
async function drain({pic, pool, right, desk}) {
  for (const [id, request] of [[2n, 6n], [1n, 7n]]) {
    assert.equal((await desk('position', id)).state, SELECTED);
    await pulse(pic);
    assert.equal((await desk('position', id)).state, EXECUTING);
    await pulse(pic);
    const result = await desk('order_result', id);
    assert.deepEqual([result.request, result.position, result.state], [request, id, FILLED]);
    const op = await waitFor(pic, desk, request);
    assert.deepEqual([op.refund.state, op.refund.gross], [4, 3044n]);
  }
  await pulse(pic, 90_000);
  assert.equal(await desk('active_worker'), 0n);
  assert.equal((await desk('balances')).high, 7n);
  assert.equal((await desk('pool_terms')).protocol1, 2n);
  assert.equal(await right.balance(alice), 2n * (3044n - right.fee));
  assert.equal(await right.balance(pool), 2996n + 6092n - 2n * 3044n);
}

export async function run(ctx, fresh = true) {
  await drain(await market(ctx, true, true));
  await reversal(await market(ctx, fresh));
  await recover(ctx, await market(ctx));
  await timeout(await market(ctx));
  await stop(await market(ctx), 'withdraw', CANCEL, false);
  await stop(await market(ctx), 'withdraw', REDUCE, true);
  await stop(await market(ctx), 'disable', REDUCE, false);
  await stop(await market(ctx), 'retire', CANCEL, true);
}

export async function seed(ctx) {
  await run(ctx, false);
}
