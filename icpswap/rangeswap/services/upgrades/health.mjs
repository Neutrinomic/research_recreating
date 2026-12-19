// One-image smoke test for the controller-only dispatch and work counters.
// This deliberately bypasses batch admission, which requires distinct images.
import assert from 'node:assert/strict';
import {seed as populated} from './batch.mjs';
import {pocket} from './pocket.mjs';
export {args} from '../../test/chunked.mjs';

const idle = {incoming: '0', outgoing: '0', workflow: 0, logical: 0, physical: 0};
export async function seed(ctx) {
  const state = await populated(ctx);
  const target = state.primary.canisterId.toText();
  const island = pocket(ctx);
  await assert.rejects(state.primary.desk('operator_health'), /controller required/);
  assert.equal(await island.dispatchPaused(target, false), true);
  assert.deepEqual(await island.work(target, false), idle);
  return {...state, target};
}
export async function verify(ctx) {
  const island = pocket(ctx);
  const {primary, before, target} = ctx.state;
  assert.equal(ctx.current.wasmSha256, ctx.baseline.wasmSha256);
  assert.equal(await island.mode(target), 2);
  assert.equal(await island.dispatchPaused(target, true), false);
  assert.equal(await island.pause(target, true), true);
  assert.deepEqual(await island.work(target, true), idle);
  assert.deepEqual(await primary.desk('metadata'), before.metadata);
  assert.deepEqual(await primary.desk('position', 1n), before.marker);
  assert.deepEqual(await primary.desk('operation', 1n), before.deposit);
  assert.equal(await island.pause(target, false), true);
  await island.setMode(target, 0);
  assert.equal(await island.dispatchPaused(target, true), false);
  assert.equal(await primary.desk('submit', primary.payment), 0);
  assert.equal((await primary.token0.history()).log_length, 2n);
  return 'Controller health verified before and after KEEP. Prior mode fence, LP and receipt retained.';
}
