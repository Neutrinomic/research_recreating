// Real activation with a crossing, a selected order, two owners with
// overlapping IDs and a full page of liquidity receipts at the same tick.
import assert from 'node:assert/strict';
import {alice, bob, intent, waitFor} from '../rehearse.mjs';
import {market} from '../automation.mjs';
export {args} from '../chunked.mjs';
export const bytes = p => p.toUint8Array();
export const some = x => ({some:x});
export const reader = (ctx, image, who = ctx.sender) => (...args) => ctx.callAs(who, image, ...args);

export async function populate(ctx) {
  const f = await market(ctx, false);
  const {left, right, admin, taker, desk, command, expires} = f;
  const terms = {expires, fee0:left.fee, fee1:right.fee};
  const held = intent(3, 5, 50, terms);
  // A definite fee refusal consumes no credit but leaves a pending leg
  // until the original owner decides whether to retry or release it.
  await left.changeFee(left.fee + 1n);
  assert.equal(await taker('submit', held), 0);
  const pending = await waitFor(ctx.pic, taker, 3, r => r.output.state === 7);
  assert.equal(pending.settled, false);
  await left.changeFee(left.fee);
  const mint = id => command(id, 1, {lower:240, upper:360, desired0:20n});
  for (let id=4;id<=108;id++) assert.equal(await taker('liquidity', mint(id)), 0, 'mint '+id);
  await ctx.pic.tick(12);
  const limits = await admin('operator_limits');
  assert.equal(limits.positions,106);
  const health = await admin('operator_health');
  assert.deepEqual([health.admissions,health.pending_operations],[111,1]);
  assert.equal((await desk('position',1n)).state,2);
  assert.deepEqual(await taker('operation',3n),pending);
  assert.equal(await left.balance(bob),0n);
  assert.equal(await right.balance(alice),0n);
  return {...f,mint,pending};
}

export async function seed(ctx) {
  const f = await populate(ctx);
  assert.equal(await f.taker('resume',3n),true);
  const row = await waitFor(ctx.pic,f.taker,3);
  assert.equal(row.output.state,4);
  assert.equal(await f.left.balance(bob),50n-f.left.fee);
  assert.equal((await f.admin('operator_health')).pending_operations,0);
}
