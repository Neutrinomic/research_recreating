import assert from 'node:assert/strict';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
import {inspectTransfer, requestId as id, save} from './ledger-trace.mjs';
export {args} from './ledger-trace.mjs';

export async function seed(ctx) {
  const f = await setup(ctx);
  const {as, desk, expires, pic, token0, token1} = f;
  const request = intent(id, 2, 4000, {expires, partial: true, minimum: 2995n});
  await token0.mint(alice, 10_000n);
  assert.equal(await token0.approve(alice, 4002n), 0n);
  await token1.fault(2);
  assert.equal(await desk('submit', request), 0);
  const blocked = await waitFor(pic, desk, id, op => op.output.state === 3 && op.refund.state === 4);
  assert.equal(blocked.decision, 2);
  assert.equal(blocked.output.block, null);
  assert.equal(blocked.settled, false);
  assert.equal(blocked.refund.block.some, 2n);
  const sample = async (op, step) => ({
    ...await inspectTransfer(f, op, step, false),
    refundBlock: Number(op.refund.block.some), refundGross: Number(op.refund.gross),
  });
  const first = await sample(blocked, 'ReplyLost');
  const withdraw = intent(id + 1n, 5, 2995, {expires, zero_for_one: false});
  assert.equal(await desk('submit', withdraw), 5);
  assert.equal(await as(bob)('reconcile', id, 1), false);
  assert.equal(await desk('submit', request), 0);
  assert.equal(await desk('resume', id), false);
  assert.deepEqual(await desk('operation', id), blocked);
  assert.equal(await desk('reconcile', id, 1), true);
  const paid = await waitFor(pic, desk, id);
  assert.equal(paid.output.block.some, 0n);
  assert.deepEqual(paid.refund, blocked.refund);
  assert.equal(await desk('reconcile', id, 1), false);
  assert.equal(await desk('submit', request), 0);
  assert.equal(await desk('submit', withdraw), 5);
  await pic.tick(6);
  assert.deepEqual(await desk('operation', id), paid);
  const last = await sample(paid, 'ReceiptApplied');
  assert.deepEqual([first.held, first.free, last.held, last.free], [2995, 0, 0, 0]);
  for (const row of [first, last]) {
    assert.deepEqual([row.wallet, row.vault], [2992, 1]);
  }
  await save('rangeswap.payment', first, last);
}
