// The new receiver must itself support KEEP with an idle one-shot pending.
// Hold a daily deadline through teardown and prove it can still run and stop.
import assert from 'node:assert/strict';
import {around,changed,elapse} from './wake.mjs';
export {args} from '../../../test/chunked.mjs';

const DAY=86_400_000_000_000n;
export async function seed({baseline,pic,call}) {
  const fees=(...args)=>call(baseline,...args);
  const {policy}=await fees('status');
  assert.equal(await fees('set_policy',{...policy,automatic:true}),true);
  await elapse(pic,61_000);
  const idle=await fees('status');
  assert.ok(idle.last_check>0n);
  assert.deepEqual([idle.phase,idle.completed,idle.count],[0,0n,0]);
  await elapse(pic,3_600_000);
  assert.deepEqual(await fees('status'),idle);
  const paused=await fees('set_dispatch_paused',true);
  assert.deepEqual([paused.paused,paused.pending_timer_callbacks,paused.pending_call_callbacks],[true,0,0n]);
  return idle;
}
export async function verify({state:idle,baseline,current,pic,call}) {
  assert.equal(current.wasmSha256,baseline.wasmSha256);
  const fees=(...args)=>call(current,...args);
  assert.equal((await fees('info')).paused,false);
  assert.deepEqual(await fees('status'),idle);
  await elapse(pic,120_000);
  assert.deepEqual(await fees('status'),idle);
  const due=idle.last_check+DAY;
  await around(pic,due,async()=>assert.deepEqual(await fees('status'),idle));
  const checked=await fees('status');
  assert.ok(checked.last_check>=due && checked.last_check<due+1_000_000_000n);
  assert.deepEqual(checked,changed(idle,{last_check:checked.last_check}));
  const policy=changed(idle.policy,{automatic:false});
  assert.equal(await call(baseline,'set_policy',policy),true);
  await elapse(pic,172_801_000);
  assert.deepEqual(await fees('status'),changed(checked,{policy}));
  console.log('J19_REBIND',JSON.stringify({elapsedNs:String(checked.last_check-idle.last_check),
    completed:Number(checked.completed),disabledDays:2}));
  return 'The daily deadline survived a second KEEP and the original client stopped the next check.';
}
