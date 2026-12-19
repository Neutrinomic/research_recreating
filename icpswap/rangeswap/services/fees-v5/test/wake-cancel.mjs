// Cancel an automatic conversion with a two-day delay. Without an explicit rearm,
// a future swap deadline can hide the earlier daily eligibility check.
import assert from 'node:assert/strict';
import {receiver,around,elapse,changed} from './wake.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {fees}=await receiver(ctx);
  const {pic}=ctx;
  const status=()=>fees('status');
  const policy={...(await status()).policy,automatic:true,delay:172800n,max_age:259200n};
  assert.equal(await fees('set_policy',policy),true);
  for (const phase of [1,1,2]) {
    await elapse(pic,61_000);
    assert.equal((await status()).phase,phase);
  }
  const wait=await status();
  const due=wait.last_check+86_400_000_000_000n;
  assert.ok(wait.next_swap>due);
  assert.deepEqual([wait.completed,wait.active.id,wait.lease],[2n,0n,0n]);
  assert.equal(await fees('recover_worker',wait.generation-1n,2,0n,true),false);
  assert.deepEqual(await status(),wait);
  assert.equal(await fees('recover_worker',wait.generation,2,0n,true),true);
  const idle=await status();
  assert.deepEqual([idle.phase,idle.completed,idle.next_swap,idle.last_check],[0,2n,0n,wait.last_check]);
  assert.equal(await fees('recover_worker',wait.generation,2,0n,true),false);
  await around(pic,due,async()=>assert.deepEqual(await status(),idle));
  const checked=await status();
  assert.ok(checked.last_check>=due && checked.last_check<due+1_000_000_000n,
    'Daily check still blocked by the cancelled swap');
  assert.deepEqual(checked,changed(idle,{last_check:checked.last_check}));
  await around(pic,wait.next_swap,async()=>assert.equal((await status()).phase,0));
  const again=await status();
  assert.deepEqual([again.phase,again.completed,again.active.id],[0,2n,0n]);
  assert.ok(again.last_check>=checked.last_check+86_400_000_000_000n);
  console.log('J19_CANCEL',JSON.stringify({delaySeconds:Number(policy.delay),
    checks:2,claims:Number(again.completed)}));
}
