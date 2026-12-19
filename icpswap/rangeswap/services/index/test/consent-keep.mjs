// Upgrade the populated operator catalog to an image with wallet discovery.
// Exercise the old Wire codec after KEEP, with a staged LP scan and pending export.
import assert from 'node:assert/strict';
import {alice,bob} from '../../../test/rehearse.mjs';
import {adapter} from './consent.mjs';
import {verify as verifyRetention} from './operators.mjs';
export {seed,args} from './operators.mjs';

export async function verify(ctx) {
  const {current,state,call,callAs}=ctx;
  const {fields,call:preview}=adapter(ctx);
  const remove=['remove_if_empty',state.pool];
  const before=async()=>[await call(current,'metadata',state.pool),await call(current,'totals',state.pool),
    await call(current,'pending',state.pool,null),await call(current,'admin_changes',0n,8),
    await call(current,'get_user_pools',alice.toUint8Array()),await call(current,'get_user_pools',bob.toUint8Array())];
  const saved=await before();
  // Alice already has an LP. Consent describes a conditional attempt and
  // never guesses the result from a possibly stale ownership snapshot.
  await ctx.pic.advanceTime(61_000);
  await ctx.pic.tick(1);
  const checked=await fields(alice,remove);
  assert.equal(checked.Account,alice.toText());
  assert.equal(checked['Currently listed'],'Yes');
  assert.match(checked.Effect,/confirmed empty/);
  assert.ok((await preview(bob,remove)).Err.ConsentMessageUnavailable);
  const original=await fields(bob,['follow',state.pool,true]);
  const after=await adapter({...ctx,baseline:current}).fields(bob,['follow',state.pool,true]);
  assert.deepEqual(original,after);
  assert.equal(original['Currently listed'],'No');
  assert.deepEqual(await before(),saved);
  await verifyRetention(ctx);
  assert.equal(await callAs(alice,current,...remove),false);
  assert.ok((await preview(alice,remove)).Err.ConsentMessageUnavailable);
  assert.equal(await callAs(bob,ctx.baseline,'follow',state.pool,true),true);
  assert.equal((await fields(bob,['follow',state.pool,false]))['Currently listed'],'Yes');
  return 'New ICRC-21 endpoints reviewed original client bytes without changing pending work or grants. Old Wire writes still apply after KEEP.';
}
