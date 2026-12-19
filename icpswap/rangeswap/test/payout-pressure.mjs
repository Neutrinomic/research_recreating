// Full-size local saturation case. All original 384 ledger writes commit but
// return ambiguous replies. The 385th payout must await Takt admission.
import assert from 'node:assert/strict';
import {market, pulse} from './automation.mjs';
import {bob, waitFor} from './rehearse.mjs';
import {request} from './payouts.mjs';
export {args} from './chunked.mjs';

export async function seed(ctx) {
  const f = await market(ctx, false);
  const {taker, left, admin, pic} = f;
  assert.equal(await admin('set_mode', 1), true);
  const first = (await left.history()).log_length;
  for (let id = 3; id < 387; ++id) {
    await left.fault(2);
    assert.equal(await taker('submit', request(f, id, 5n)), 0);
    await waitFor(pic, taker, id, op => op.output.state === 3);
  }
  const health = () => admin('operator_health');
  assert.equal((await health()).workflow_pending, 384);
  for (const id of [387, 388]) {
    assert.equal(await taker('submit', request(f, id, 5n)), 0);
  }
  const exhausted = await health();
  await pulse(pic, 15_000);
  assert.equal((await health()).records, exhausted.records);
  assert.equal((await taker('operation', 387n)).output.execution, null);
  assert.equal((await taker('operation', 388n)).output.execution, null);
  assert.equal(await taker('reconcile_at', 3n, 1, first), true);
  await pulse(pic);
  for (const id of [387, 388]) {
    const paid = await waitFor(pic, taker, id);
    assert.equal(paid.output.state, 4);
  }
  await pulse(pic, 60_000);
  assert.equal((await health()).workflow_pending, 383);
  assert.equal((await health()).pending_operations, 383);
  assert.equal((await left.history()).log_length, first + 386n);
  assert.equal(await left.balance(bob), 386n * (5n - left.fee));
  assert.equal((await taker('balances')).reserved0, 383n * 5n);
}
