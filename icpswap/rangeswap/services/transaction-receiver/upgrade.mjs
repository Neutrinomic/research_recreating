import assert from 'node:assert/strict';
import {exercise,populate} from './scenario.mjs';
export {args} from './scenario.mjs';

export async function seed(ctx) {
  const f=await populate(ctx);
  assert.equal(await f.admin('set_mode',1),true);
  const pause=await f.admin('set_dispatch_paused',true);
  assert.equal(pause.paused,true);
  assert.equal(pause.pending_call_callbacks,0n);
  assert.equal(pause.pending_timer_callbacks,0);
  await ctx.pic.tick(12);
  return f;
}

export async function verify(ctx) {
  return exercise(ctx,ctx.state,true);
}
