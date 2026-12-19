import assert from 'node:assert/strict';
import {flow} from '../../test/transactions/matrix-flow.mjs';
import {exercise} from './scenario.mjs';
export {args} from '../../test/chunked.mjs';

export async function seed(ctx) {
  const f = await flow(ctx);
  assert.equal(await f.admin('set_mode', 1), true);
  await ctx.pic.tick(12);
  const pause = await f.admin('set_dispatch_paused', true);
  assert.ok(pause.paused && !pause.pending_call_callbacks && !pause.pending_timer_callbacks);
  return f;
}

export async function verify(ctx) {
  return exercise(ctx, ctx.state, true);
}
