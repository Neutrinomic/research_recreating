// A registry-activated pool always runs its worker on Reactor, even in a
// binary that also supports the manual fixture controller.
import assert from 'node:assert/strict';
import {alice, bob, waitFor} from './rehearse.mjs';
import {market, started, pulse} from './automation.mjs';
export {args} from './chunked.mjs';

const RESTING = 1, SELECTED = 2, FILLED = 3;

async function interrupted(f, state) {
  const {desk, position} = f;
  assert.equal(await desk('active_worker'), 0n);
  assert.equal((await position()).state, state);
  assert.deepEqual(await desk('failed_limit_orders'), []);
  assert.equal((await desk('balances')).high, 3n);
  const queue = await desk('limit_order_queue');
  assert.equal(queue.pending, null);
  assert.deepEqual(queue.stack.map(item => item.order), state === SELECTED ? [1n] : []);
}

export async function seed(ctx) {
  const f = await market(ctx, false);
  const {admin, desk, right, pic, position} = f;
  const first = await started(f);
  const fee = right.fee + 1n;
  await right.changeFee(fee);
  assert.equal(await desk('request_fee_refresh'), true);
  assert.equal((await desk('metadata')).fee1, fee);
  await interrupted(f, SELECTED);
  const second = await started(f);
  assert.ok(second > first);
  assert.equal(await admin('set_access', bob.toUint8Array(), 2), true);
  await interrupted(f, SELECTED);
  const third = await started(f);
  assert.ok(third > second);
  assert.equal(await admin('set_access', alice.toUint8Array(), 1), true);
  await interrupted(f, RESTING);
  await pulse(pic, 15_000);
  assert.equal(await right.balance(alice), 0n);
  assert.equal(await admin('set_access', alice.toUint8Array(), 0), true);
  await interrupted(f, SELECTED);
  const fourth = await started(f);
  assert.ok(fourth > third);
  assert.equal(await admin('set_mode', 1), true);
  await pulse(pic, 15_000);
  await interrupted(f, SELECTED);
  assert.equal(await admin('set_mode', 0), true);
  const last = await started(f);
  assert.ok(last > fourth);
  await pulse(pic);
  const result = await desk('order_result', 1n);
  assert.deepEqual([result.request, result.position, result.state], [4n, 1n, FILLED]);
  const op = await waitFor(pic, desk, 4);
  assert.deepEqual([op.refund.state, op.refund.gross, op.refund.fee], [4, 3044n, fee]);
  assert.equal((await position()).id, 0n);
  assert.equal(await right.balance(alice), 3044n - fee);
  const blocks = (await right.history()).log_length;
  await pulse(pic, 90_000);
  assert.equal((await desk('balances')).high, 4n);
  assert.equal((await right.history()).log_length, blocks);
  assert.equal(await right.balance(alice), 3044n - fee);
  assert.deepEqual(await desk('failed_limit_orders'), []);
}
