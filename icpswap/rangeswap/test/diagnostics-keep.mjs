import assert from 'node:assert/strict';
import {seed as exercise} from './diagnostics.mjs';
import {bob} from './rehearse.mjs';
export {args} from './diagnostics.mjs';

export async function seed(ctx) {
  await exercise(ctx);
  const pause = await ctx.call(ctx.baseline,'set_dispatch_paused',true);
  assert.equal(pause.paused,true);
  assert.equal(pause.pending_call_callbacks,0n);
  assert.equal(pause.pending_timer_callbacks,0);
  const first=(await ctx.call(ctx.baseline,'debug_log',null,null,8)).ok;
  const second=(await ctx.call(ctx.baseline,'debug_log',null,first.next,8)).ok;
  assert.ok(first.next);
  return {first,second};
}

export async function verify(ctx) {
  const {first,second}=ctx.state;
  for (const image of [ctx.baseline,ctx.current]) {
    assert.deepEqual((await ctx.call(image,'debug_log',null,null,8)).ok,first);
    assert.deepEqual((await ctx.call(image,'debug_log',null,first.next,8)).ok,second);
    await assert.rejects(ctx.callAs(bob,image,'debug_log',null,first.next,8),/controller required/);
  }
  assert.equal(await ctx.call(ctx.current,'set_mode',2),true);
  assert.equal((await ctx.call(ctx.current,'debug_log',null,first.next,8)).err.tag,'Stale');
  const latest=(await ctx.call(ctx.current,'debug_log',{some:1},null,8)).ok;
  assert.equal(latest.revision,first.revision+1n);
  assert.equal(latest.entries[0].tag,'mode');
  return 'The saved cursor survived same-image KEEP, then failed after a new commit.';
}
