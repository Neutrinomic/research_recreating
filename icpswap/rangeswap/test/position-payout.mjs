// Shared observations for the two release boundaries. Takt starts after the
// local liquidity decision. The ledger history authenticates fixture effects
// independently of the workflow's opaque Rust handler.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, waitFor} from './rehearse.mjs';

export const units = limbs => limbs.reduceRight((sum, limb) => (sum << 64n) + limb, 0n);
const nobody = Principal.anonymous().toUint8Array();
const DIRECT = 0, DEPOSIT_FROM = 4, WITHDRAW = 5, LP = 6;
export const MINT = 1, CLAIM = 3, REDUCE = 4, PLACE = 7, CANCEL = 8;
const UNKNOWN = 3, PAID = 4;

export function instruction(f, id, op, fields) {
  return {
    id: BigInt(id), op, position: op === MINT ? 0n : 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, liquidity: [], minimum0: 0n, minimum1: 0n,
    other: nobody, limit: 0, order: 0n, fee0: 2n, fee1: 3n,
    expires: f.expires, subaccount: [], ...fields,
  };
}

export async function deposit(f, user, asset, amount, id = 1) {
  const token = [f.token0, f.token1][asset], desk = f.as(user);
  await token.mint(user, amount + 2n * token.fee);
  await token.approve(user, amount + token.fee);
  const request = intent(id, DEPOSIT_FROM, amount, {expires: f.expires, zero_for_one: asset === 0});
  assert.equal(await desk('submit', request), 0);
  const paid = await waitFor(f.pic, desk, request.id);
  assert.equal(paid.funding.state, PAID);
  assert.equal((await token.allowance(user)).allowance, 0n);
  assert.equal(await token.balance(user), 0n);
}

export async function change(f, id, op, fields) {
  const cmd = instruction(f, id, op, fields);
  assert.equal(await f.desk('liquidity', cmd), 0);
  return waitFor(f.pic, f.desk, cmd.id);
}

export async function trade(f, id, left, amount, minimum, tick) {
  const desk = f.as(bob);
  const request = intent(id, DIRECT, amount, {expires: f.expires, zero_for_one: left, minimum});
  assert.equal(await desk('submit', request), 0);
  const fill = await waitFor(f.pic, desk, request.id);
  assert.deepEqual([fill.used, fill.gross, fill.tick], [amount, minimum, tick]);
  assert.equal((await desk('metadata')).tick, tick);
}

export async function place(f, upper) {
  await deposit(f, alice, upper ? 0 : 1, 3000n);
  await change(f, 2, MINT, upper ? {lower: 60, upper: 180, desired0: 3000n}
    : {lower: -180, upper: -60, desired1: 3000n});
  await change(f, 3, PLACE, {limit: upper ? 120 : -120});
  const p = await f.desk('position', 1n);
  assert.deepEqual([p.id, p.order, p.state, p.upper_order, units(p.liquidity)], [1n, 1n, 1, upper, 503033n]);
  await deposit(f, bob, upper ? 1 : 0, 6062n);
}

export async function select(f) {
  const p = await f.desk('position', 1n);
  assert.equal(p.state, 2);
  const generation = await f.admin('begin_order');
  assert.ok(generation > 0n);
  assert.equal((await f.desk('position', p.id)).state, 5);
  assert.notEqual(await f.desk('liquidity', instruction(f, 5, CANCEL, {order: p.order})), 0);
  return generation;
}

async function observe(f, spec, step, op) {
  const {desk, canisterId} = f;
  const {asset, slot, block, gross, owner = alice, remains = false} = spec;
  const token = [f.token0, f.token1][asset];
  const leg = asset === 0 ? op.output : op.refund;
  const local = await desk('liquidity_receipt', op.id);
  assert.equal(local.position, 1n);
  assert.equal(local['paid' + asset], gross);
  assert.equal(op.route, LP);
  assert.equal(leg.gross, gross);
  assert.equal(typeof leg.execution?.some, 'bigint');
  const history = await token.history();
  assert.equal(history.log_length, block + 1n);
  assert.equal(history.blocks.length, Number(history.log_length));
  assert.deepEqual(history.archived_blocks, []);
  const entry = history.blocks.at(-1);
  assert.equal(entry.id, block);
  const {btype, tx} = Object.fromEntries(entry.block.Map);
  assert.equal(btype.Text, '1xfer');
  const fields = Object.fromEntries(tx.Map);
  assert.equal(fields.op.Text, 'xfer');
  assert.deepEqual(fields.from.Array, [{Blob: canisterId.toUint8Array()}]);
  assert.deepEqual(fields.to.Array, [{Blob: owner.toUint8Array()}]);
  assert.equal(fields.spender, undefined);
  assert.equal(fields.amt.Nat, gross - token.fee);
  assert.equal(fields.fee.Nat, token.fee);
  assert.ok(fields.ts.Nat > 0n && fields.ts.Nat < f.expires);
  const memo = Buffer.alloc(24);
  memo.write('rsxswap1');
  memo.writeBigUInt64BE(op.id, 8);
  memo.writeUInt16BE(slot, 16);
  memo[18] = asset + 1;
  memo[19] = LP;
  assert.deepEqual(Buffer.from(fields.memo.Blob), memo);
  const b = await desk('balances');
  const p = await desk('position', local.position);
  const ticks = await desk('ticks', -887273, 32);
  const total = remains ? 2001550n : 1000000n;
  assert.deepEqual(ticks.map(t => [t.id, units(t.gross), units(t.net), t.negative]),
    spec.unseeded ? [] : [[-60, total, total, false], [60, total, total, true]]);
  assert.deepEqual(await desk('positions', nobody, 0n, 32), remains ? [1n] : []);
  if (remains) {
    assert.deepEqual(p.owner, owner.toUint8Array());
    assert.deepEqual([p.income0, p.income1, units(p.liquidity)], [0n, 0n, 1001550n]);
  }
  const state = await desk('metadata'), pool = await desk('pool_terms');
  assert.equal(op.tick, state.tick);
  assert.equal(p.id, remains ? 1n : 0n);
  if (local.order) {
    const exit = await desk('order_result', local.order);
    assert.deepEqual([exit.request, exit.position, exit.state], [op.id, local.position, local.state]);
    assert.equal((await f.as(bob)('order_result', local.order)).request, 0n);
  }
  return {
    step, execution: String(leg.execution.some), request: Number(op.id),
    position: Number(local.position), live: p.id !== 0n, order: Number(local.order), disposition: local.state,
    tick: String(state.tick), active: Number(units(pool.active)),
    boundaries: ticks.length, upperGross: ticks.length ? Number(units(ticks[1].gross)) : 0,
    worker: String(await desk('active_worker')),
    wallet: Number(await token.balance(owner)), vault: Number(await token.balance(canisterId)),
    protocol: Number(pool.protocol0), protocol1: Number(pool.protocol1), income: Number(p.income0),
    block: Number(entry.id), blocks: Number(history.log_length), net: Number(fields.amt.Nat),
    gross: Number(leg.gross), fee: Number(leg.fee), legState: leg.state,
    receipt: String(leg.block?.some ?? 'absent'), settled: op.settled,
    free: Number(b['available' + asset]), held: Number(b['reserved' + asset]),
    otherFree: Number(b['available' + (1 - asset)]), otherHeld: Number(b['reserved' + (1 - asset)]),
  };
}

// Only the selected payment is mapped to Takt. Local burns, order transitions
// and earlier transfers are observed separately in the scenario.
export async function recover(f, spec, replay) {
  const {desk, expires, pic} = f;
  const {asset, id, block, gross} = spec;
  const number = asset + 1;
  const leg = o => asset === 0 ? o.output : o.refund;
  const first = await waitFor(pic, desk, id, o => leg(o).state === UNKNOWN);
  assert.equal(first.settled, false);
  assert.equal(leg(first).block, null);
  const before = await observe(f, spec, 'ReplyLost', first);
  const spend = intent(id + 1n, WITHDRAW, gross,
    {zero_for_one: asset === 0, expires, fee0: f.token0.fee, fee1: f.token1.fee});
  assert.equal(await desk('submit', spend), 5);
  assert.equal(await desk('resume', id), false);
  assert.equal(await f.as(bob)('reconcile_at', id, number, block), false);
  assert.equal(await desk('reconcile_at', id, number, block - 1n), false);
  await replay();
  assert.deepEqual(await desk('operation', id), first);
  assert.equal(await desk('reconcile_at', id, number, block), true);
  const paid = await waitFor(pic, desk, id);
  assert.equal(leg(paid).state, PAID);
  assert.equal(leg(paid).block.some, block);
  assert.equal(await desk('reconcile_at', id, number, block), false);
  assert.equal(await desk('submit', spend), 5);
  await replay();
  await pic.tick(6);
  assert.deepEqual(await desk('operation', id), paid);
  const after = await observe(f, spec, 'ReceiptApplied', paid);
  assert.equal(before.execution, after.execution);
  assert.deepEqual([before.held, before.free, after.held, after.free], [Number(gross), 0, 0, 0]);
  for (const point of [before, after]) {
    assert.deepEqual([point.wallet, point.vault, point.otherFree, point.otherHeld],
      [spec.wallet, spec.vault, spec.dust, 0]);
  }
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow: 'rangeswap.payment', version: 1, execution: before.execution, checkpoints: [before, after],
    }), {flag: 'wx'});
  }
}
