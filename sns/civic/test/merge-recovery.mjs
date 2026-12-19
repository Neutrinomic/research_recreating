// Test the outcome when CIV never received a merge and remains unavailable
// past the replay window. Only run in an isolated PocketIC instance.
import assert from 'node:assert/strict';
import {args,earnAndQueue,paid} from './merge.mjs';
import {at} from './sns-rewards.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {transferBatch,submitBatch} from './launch.mjs';
import {DAY} from './harness.mjs';
export {args};

export async function seed(ctx) {
  const {env,issued,queued}=await earnAndQueue(ctx,true);
  const {buyers:[a,b],config:c,pic,sender,id,read,as,maturity,balance,supply}=env;
  const n=id(a), act=(...args)=>as(a,...args);
  const state=async()=> (await act('maturity_merge',n)).some;
  const neuron=async()=> (await read('get_neuron',n)).some;
  const stake=(await neuron()).stake;
  const sub=(await read('neuron_account',n)).some;
  const vault=()=> balance(c.token,c.governance,sub);
  assert.equal(await vault(),stake);
  const before=await maturity(a);
  await pic.stopCanister({canisterId:c.token,sender});
  const execution=await act('merge_maturity',n,100,before.revision,stake);
  const held=await paid(env,execution,'Blocked');
  const op=held.operation_id, row=await state();
  assert.equal(row.operation_id,op);
  assert.equal(row.amount,before.free);
  assert.equal(row.block,null);
  const created=(await read('payment',op)).some.created_at_time;
  const recover=(who=a,time=created)=>as(who,'recover_maturity_merge',n,op,time);
  await assert.rejects(recover(),/window/);
  await at(pic,row.reserved_at+360n);
  await assert.rejects(read('resume_payment',execution),/held/);
  await pic.startCanister({canisterId:c.token,sender});
  await at(pic,row.reserved_at+DAY);
  assert.equal(await vault(),stake);
  assert.equal(await supply(),issued);
  await assert.rejects(read('resume_payment',execution),/retry expired/);
  const payment=(await read('payment',op)).some;
  assert.equal(payment.attempts,2);
  assert.equal(payment.block,null);
  assert.equal(payment.failed,false);
  await assert.rejects(act('start_dissolving'),/merge/);
  await at(pic,queued.due);
  assert.equal((await maturity(a)).latest.some.request,queued.request);
  assert.equal(await balance(c.token,a),queued.amount);
  assert.equal(await supply(),issued+queued.amount);
  await assert.rejects(read('reconcile_payment',op,(await maturity(a)).latest.some.block),/does not match/);
  assert.deepEqual(await state(),row);
  assert.equal((await maturity(a)).free,0n);
  assert.equal(await vault(),stake);
  assert.equal((await neuron()).stake,stake);
  assert.ok(await read('voting_power',n)>0n);
  await as(b,'start_dissolving');
  await assert.rejects(act('start_dissolving'),/merge/);
  await assert.rejects(recover(b),/owner/);
  await assert.rejects(recover(a,created+1n),/review/);
  await assert.rejects(act('recover_maturity_merge',id(b),op,created),/review/);
  await assert.rejects(act('recover_maturity_merge',n,(await maturity(a)).latest.some.operation_id,created),/review/);
  // Cross a real archive and exceed a single 128-block scan. Failure
  // between pages must keep both reservations and the original timestamp.
  for(let j=0;j<4;j++) {
    await transferBatch(pic,Array.from({length:36},(_,i)=>[c.token,a,b,[],1n+BigInt(i+j*36),c.token_fee]));
    await pic.tick(10);
  }
  const history=()=>read('history_capacity',3);
  const beforeScan=await history();
  let check=await recover();
  assert.equal(check.status,'Scanning');
  assert.ok(check.next_end>0n);
  assert.equal(check.block,null);
  const part=await history();
  assert.equal(part.some.reserved,beforeScan.some.reserved);
  assert.equal(part.some.written,beforeScan.some.written+1n);
  await pic.stopCanister({canisterId:c.token,sender});
  await assert.rejects(recover(),/unavailable/);
  assert.deepEqual(await history(),part);
  assert.deepEqual(await state(),row);
  await pic.startCanister({canisterId:c.token,sender});
  assert.equal(await vault(),stake);
  const outstanding=await supply();
  const method=ctx.baseline.wire.recover_maturity_merge;
  for(let page=0;page<16 && check.status==='Scanning';page++){
    const replies=await submitBatch(pic,[0,1].map(()=>({
      canisterId:c.governance,sender:a,method:method.methodName,payload:method.encodeRequest([n,op,created]),
    })));
    const results=replies.map(bytes=>method.decodeResponse(bytes));
    const wins=results.filter(r=>r.ok);
    assert.equal(wins.length,1);
    assert.equal(results.filter(r=>r.err && /review|changed/.test(r.err)).length,1);
    assert.ok(wins[0].ok.next_end<check.next_end);
    check=wins[0].ok;
  }
  assert.equal(check.status,'Restored');
  await paid(env,execution,'Declined');
  assert.equal((await state()).failed,true);
  assert.equal((await state()).block,null);
  assert.equal((await maturity(a)).free,row.amount);
  assert.equal((await maturity(a)).latest.some.request,queued.request);
  assert.equal(await supply(),outstanding);
  assert.equal(await vault(),stake);
  const closed=(await read('payment',op)).some;
  assert.equal(closed.failed,true);
  assert.equal(closed.attempts,2);
  assert.equal(closed.created_at_time,created);
  await assert.rejects(recover(),/review/);
  await assert.rejects(act('merge_maturity',n,100,before.revision,stake),/stale/);
  // A new decision is now possible. The withdrawn stake, free award and
  // the old delayed payout stay distinguishable throughout.
  await act('start_dissolving');
  const end=(await neuron()).unlock;
  assert.ok(end>queued.due);
  const fresh=await act('merge_maturity',n,50,(await maturity(a)).revision,stake);
  await paid(env,fresh);
  assert.equal((await neuron()).unlock,end);
  assert.equal((await neuron()).stake,stake+row.amount/2n);
  assert.equal(await vault(),stake+row.amount/2n);
  assert.equal(await supply(),outstanding+row.amount/2n);
  await assert.rejects(recover(),/review/);
  await at(pic,end);
  await paid(env,await act('disburse_neuron',n,null,0n,null));
  assert.equal((await neuron()).stake,0n);
  assert.equal(await vault(),0n);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  return {operation:op,execution,restored:row.amount,exit:true};
}
