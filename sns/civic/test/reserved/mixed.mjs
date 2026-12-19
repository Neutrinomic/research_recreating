// Recovery of an unposted mint and an unpaid exit in the same full journal.
import assert from 'node:assert/strict';
import {args,earnAndQueue,paid} from '../merge.mjs';
import {checkClosedHistories} from '../cert/history.mjs';
import {transferBatch,submitBatch} from '../launch.mjs';
import {DAY} from '../harness.mjs';
export {args};

export async function seed(ctx) {
  const {env,issued,queued}=await earnAndQueue(ctx,true);
  const {buyers:[a,b,d,f],config:c,pic,sender,id,advance,read,as,maturity,balance,supply}=env;
  const n=id(a), act=(...args)=>as(a,...args);
  const quota=async()=>(await read('history_capacity',3)).some;
  const neuron=async who=>(await read('get_neuron',id(who))).some;
  const stake=(await neuron(a)).stake;
  const sub=(await read('neuron_account',n)).some;
  const vault=()=> balance(c.token,c.governance,sub);
  for(const buyer of [b,d]) await as(buyer,'start_dissolving');
  await advance(366n*DAY);
  for(let i=0;i<60 && (await maturity(a)).pending.length;i++) await pic.tick(5);
  assert.equal((await maturity(a)).pending.length,0);
  assert.equal(await supply(),issued+queued.amount);
  const before=await maturity(a);
  await pic.stopCanister({canisterId:c.token,sender});
  const merge=await act('merge_maturity',n,100,before.revision,stake);
  const get=async run=>(await read('payment',(await paid(env,run,'Blocked')).operation_id)).some;
  const mint=await get(merge);
  const exit=await as(b,'disburse');
  const withdrawal=await get(exit);
  assert.notEqual(mint.id,withdrawal.id);
  await pic.startCanister({canisterId:c.token,sender});
  await advance(DAY);
  await paid(env,await as(d,'disburse'));
  for(let j=0;j<8;j++){
    await transferBatch(pic,Array.from({length:36},(_,k)=>
      [c.token,d,f,[],1n+BigInt(j*36+k),c.token_fee]));
    await pic.tick(10);
  }
  const full=await quota();
  assert.ok(full.written+full.reserved>=6n);
  assert.equal(full.reserved,2n);
  const outstanding=await supply();
  assert.equal((await maturity(a)).free,0n);
  const restore=()=>act('recover_maturity_merge',n,mint.id,mint.created_at_time);
  const release=()=>as(b,'recover_withdrawal',withdrawal.id,withdrawal.created_at_time);
  const first=await restore();
  assert.equal(first.status,'Scanning');
  assert.equal((await release()).next_end,first.next_end);
  await assert.rejects(act('recover_withdrawal',mint.id,mint.created_at_time),/owner/);
  await assert.rejects(act('recover_maturity_merge',n,withdrawal.id,withdrawal.created_at_time),/owner/);
  await pic.stopCanister({canisterId:c.token,sender});
  await assert.rejects(restore(),/unavailable|issuer|mint/);
  await pic.startCanister({canisterId:c.token,sender});
  const method=ctx.baseline.wire.recover_maturity_merge;
  const replies=await submitBatch(pic,[0,1].map(()=>({
    canisterId:c.governance,sender:a,method:method.methodName,
    payload:method.encodeRequest([n,mint.id,mint.created_at_time])})));
  const both=replies.map(bytes=>method.decodeResponse(bytes));
  const ok=both.filter(r=>r.ok);
  assert.equal(ok.length,1);
  assert.equal(both.filter(r=>r.err && /changed/.test(r.err)).length,1);
  assert.equal(ok[0].ok.status,'Scanning');
  assert.equal(ok[0].ok.next_end,first.next_end-128n);
  assert.equal((await release()).next_end,ok[0].ok.next_end);
  assert.deepEqual(await quota(),full);
  assert.equal((await restore()).status,'Restored');
  await paid(env,merge,'Declined');
  assert.equal((await maturity(a)).free,before.free);
  assert.equal((await maturity(a)).latest.some.request,queued.request);
  assert.equal((await quota()).reserved,1n);
  assert.equal((await neuron(a)).stake,stake);
  assert.equal(await vault(),stake);
  assert.equal(await supply(),outstanding);
  await assert.rejects(restore(),/review/);
  assert.equal((await release()).status,'Released');
  await paid(env,exit,'Declined');
  assert.equal((await quota()).reserved,0n);
  assert.equal((await quota()).written,full.written+2n);
  const principal=(await neuron(b)).stake;
  await paid(env,await as(b,'disburse'));
  assert.equal(await balance(c.token,b),principal-c.token_fee);
  assert.equal((await neuron(b)).stake,0n);
  assert.equal(await supply(),outstanding-c.token_fee);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('Verified simultaneous merge and withdrawal, one restoration, no extra mint, one new exit.');
  return {held:0,restored:1,paid:1};
}
