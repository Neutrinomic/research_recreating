import assert from 'node:assert/strict';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
import {inspectTransfer, requestId as id, save} from './ledger-trace.mjs';
export {args} from './ledger-trace.mjs';

export async function seed(ctx) {
  const f = await setup(ctx);
  const {admin, as, desk, expires, pic, token0} = f;
  const request = intent(id, 2, 1000, {expires, minimum: 996n});
  // A second debit is affordable and authorized. The zero balance case
  // would hide a repeat by inducing an unrelated ledger refusal.
  await token0.mint(alice, 2006n);
  assert.equal(await token0.approve(alice, 2004n), 0n);
  await token0.fault(2);
  assert.equal(await desk('submit', request), 0);
  const blocked = await waitFor(pic, desk, id, op => op.funding.state === 3);
  assert.equal(blocked.decision, 1);
  assert.equal(blocked.funding.block, null);
  const sample = async (op, step) => ({
    ...await inspectTransfer(f, op, step, true),
    amount: Number(op.requested), decision: op.decision, refundState: op.refund.state,
    allowance: Number((await token0.allowance(alice)).allowance),
  });
  const first = await sample(blocked, 'ReplyLost');
  assert.equal(await as(bob)('reconcile', id, 0), false);
  assert.equal(await desk('submit', request), 0);
  assert.equal(await desk('submit', {...request, minimum: 1n}), 2);
  assert.equal(await desk('resume', id), false);
  assert.deepEqual(await desk('operation', id), blocked);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await desk('reconcile', id, 0), true);
  const held = await waitFor(pic, desk, id, op => op.decision === 3);
  assert.equal(held.funding.block.some, 1n);
  assert.equal(held.refund.gross, 1000n);
  assert.equal(held.settled, false);
  assert.equal(await desk('reconcile', id, 0), false);
  assert.equal(await desk('submit', request), 0);
  await pic.tick(6);
  assert.deepEqual(await desk('operation', id), held);
  const last = await sample(held, 'RefundHeld');
  assert.deepEqual([first.held, first.free, last.held, last.free], [0, 0, 1000, 0]);
  for (const row of [first, last]) {
    assert.deepEqual([row.wallet, row.vault, row.allowance], [1002, 3996, 1002]);
  }
  await save('rangeswap.swap', first, last);
}
