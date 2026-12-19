import assert from 'node:assert/strict';
import {bob, intent, waitFor} from '../rehearse.mjs';
import {market} from '../automation.mjs';
import {wallet} from './wallet.mjs';
export {args} from '../chunked.mjs';

export async function seed(ctx) {
  const {pic, taker, factory, pool, left, right, expires} = await market(ctx, false);
  assert.equal(await factory('retire_pool', 1n), true);
  const a = wallet({owner: bob, pool, call: taker});
  const first = await taker('balances');
  await left.changeFee(left.fee + 1n);
  const request = intent(3, 5, 100, {fee0:left.fee, fee1:right.fee, expires});
  assert.equal(await taker('submit', request), 0);
  await waitFor(pic, taker, 3n, op => op.output.state === 7);
  const held = await taker('balances');
  assert.equal(held.reserved0, 100n);
  await assert.rejects(a.reviewFeeReturn(3n, 0), /outgoing/);
  await assert.rejects(a.reviewFeeReturn(3n, 2), /no definitive/);
  const stale = await a.reviewFeeReturn(3n, 1);
  a.invalidate();
  await assert.rejects(a.returnRefused(stale), /Stale/);
  const release = await a.reviewFeeReturn(3n, 1);
  assert.equal(release.ledger, left.id.toText());
  assert.equal(release.credit, 100n);
  assert.equal(release.agreedFee, left.fee);
  assert.equal(release.destination, 'pool balance');
  await assert.rejects(a.returnRefused({...release}), /Stale/);
  assert.equal((await a.returnRefused(release)).accepted, true);
  await assert.rejects(a.returnRefused(release), /Stale/);
  await assert.rejects(a.reviewFeeReturn(3n, 1), /no definitive/);
  assert.equal((await a.status(3n)).legs[0].releasedCredit, 100n);
  const after = await taker('balances');
  assert.equal(after.available0, first.available0);
  assert.equal(after.reserved0, 0n);
  assert.equal(await left.balance(bob), 0n);

  // The next send really pays the wallet and loses its reply. Reading
  // the same owner operation must not enable an internal return.
  await left.changeFee(left.fee);
  await left.fault(2);
  assert.equal(await taker('submit', {...request, id:4n}), 0);
  await waitFor(pic, taker, 4n, op => op.output.state === 3);
  await assert.rejects(a.reviewFeeReturn(4n, 1), /no definitive/);
  assert.equal((await taker('balances')).reserved0, 100n);
  assert.equal(await left.balance(bob), 100n - left.fee);
  assert.equal(await taker('reconcile', 4n, 1), true);
  await waitFor(pic, taker, 4n);
  assert.equal((await taker('balances')).available0, first.available0 - 100n);
  assert.equal(await left.balance(bob), 100n - left.fee);
}
