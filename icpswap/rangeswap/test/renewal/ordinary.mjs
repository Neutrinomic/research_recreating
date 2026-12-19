// A C11 selected order must survive both a fenced KEEP and a rejected
// upgrade. A signed-in owner with ordinary attempts cannot use a renewal.
import assert from 'node:assert/strict';
import {alice, waitFor} from '../rehearse.mjs';
import {market, pulse} from '../automation.mjs';
export {args} from '../chunked.mjs';

function snapshot(read) {
  return Promise.all([read('balances'), read('metadata'), read('position', 1n),
    read('operation', 1n), read('operation', 3n), read('limit_order_queue'),
    read('ticks', -887273, 8), read('liquidity_capacity')]);
}

export async function seed(ctx) {
  const f = await market(ctx, false);
  if (!ctx.expectedRejection) assert.equal(await f.admin('set_mode', 1), true);
  await ctx.pic.tick(8);
  assert.equal((await f.admin('set_dispatch_paused', true)).paused, true);
  await ctx.pic.tick(8);
  assert.equal((await f.position()).state, 2);
  return {...f, before: await snapshot(f.desk), chain: await f.right.history()};
}

async function settle(ctx) {
  const {admin, desk, right, position, chain} = ctx.state;
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  if (ctx.expectedRejection) {
    // The rejection kept trading open. Exercise both mode changes.
    assert.equal(await admin('set_mode', 1), true);
  }
  assert.equal(await admin('set_mode', 0), true);
  await pulse(ctx.pic);
  await pulse(ctx.pic);
  const op = await waitFor(ctx.pic, desk, 4n);
  assert.deepEqual([op.refund.gross, op.refund.state], [3044n, 4]);
  assert.equal((await position()).id, 0n);
  await pulse(ctx.pic, 90_000);
  assert.equal(await right.balance(alice), 3044n - right.fee);
  assert.equal((await right.history()).log_length, chain.log_length + 1n);
  assert.equal((await desk('balances')).high, 4n);
}

export async function rollback(ctx) {
  const {desk, before} = ctx.state;
  assert.deepEqual(await snapshot(desk), before);
  await settle(ctx);
}

export async function verify(ctx) {
  const {desk, before, right} = ctx.state;
  const read = (...args) => ctx.callAs(alice, ctx.current, ...args);
  assert.deepEqual(await snapshot(desk), before);
  assert.deepEqual(await snapshot(read), before);
  assert.equal((await read('renewal_capacity', true)).reason, 'not_exhausted');
  assert.equal(await right.balance(alice), 0n);
  await settle(ctx);
  assert.deepEqual(await read('operation', 4n), await desk('operation', 4n));
  assert.equal((await read('renewal_status', false, 4n)).id, 0n);
  return 'Selected order retained and paid once. Both clients read request 4. No renewal was issued.';
}
