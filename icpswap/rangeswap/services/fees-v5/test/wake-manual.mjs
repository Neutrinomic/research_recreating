// An unresolved manual payment is never a timer command, including after KEEP.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {elapse,receiver} from './wake.mjs';
import {nextBlock} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {pic,canisterId:self}=ctx;
  const {a,fees}=await receiver(ctx);
  const target=Principal.selfAuthenticating(Uint8Array.of(101,77,2));
  await a.actor.mint({owner:self,subaccount:[]},32n);
  const block=await nextBlock(a);
  await a.actor.set_fault(2);
  assert.equal(await fees('set_policy',{...(await fees('status')).policy,automatic:true}),true);
  assert.equal(await fees('transfer_all',1n,0,0,target.toUint8Array()),true);
  assert.equal(await fees('advance'),true);
  const saved=await fees('status');
  assert.deepEqual([saved.phase,saved.last_check,saved.active.id,saved.active.stage],[0,0n,1n,2]);
  const paidOnce=async()=>{
    assert.equal(await a.balance(self),0n);
    assert.equal(await a.balance(target),30n);
    assert.equal(await nextBlock(a),block+1n);
  };
  await paidOnce();
  const interval=async()=>{
    const before=await pic.getCyclesBalance(self);
    await elapse(pic,61_000);
    const loss=before-await pic.getCyclesBalance(self);
    assert.ok(loss>=0);
    return loss;
  };
  const first=await interval();
  const quiet=await interval();
  // Compare to the single inherited tick. Allow periodic storage charges.
  assert.ok(first>0 && 2*quiet<first,'The timer is still polling a manual transfer');
  assert.deepEqual(await fees('status'),saved);
  await paidOnce();
  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_timer_callbacks,pause.pending_call_callbacks],[true,0,0n]);
  return {saved,paidOnce,interval,first,quiet,block};
}

export async function verify({state,call,current,pic}) {
  const {saved,paidOnce,interval,first,quiet,block}=state;
  const fees=(...args)=>call(current,...args);
  const kept=await interval();
  assert.ok(2*kept<first);
  assert.deepEqual(await fees('status'),saved);
  await paidOnce();
  assert.equal(await fees('confirm_transfer',1n,block+1n),false);
  assert.equal((await fees('status')).active.stage,2);
  assert.equal(await fees('confirm_transfer',1n,block),true);
  assert.equal(await fees('confirm_transfer',1n,block),false);
  const [paid]=await fees('logs',0n,1);
  assert.deepEqual([paid.wallet_ok,paid.wallet_block,paid.paid],[true,block,30n]);
  assert.equal((await fees('status')).last_check,0n);
  await paidOnce();
  await elapse(pic,61_000);
  const next=await fees('status');
  assert.ok(next.last_check>0n);
  assert.deepEqual([next.phase,next.completed],[1,2n]);
  await paidOnce();
  console.log('J19_MANUAL',JSON.stringify({first,quiet,kept,block:String(block),net:30}));
  return 'Unresolved manual payment slept across KEEP. Only its exact block resumed the schedule.';
}
