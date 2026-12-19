// A partial withdrawal, child exit and unpaid fee share one interruption.
// Only governance is restored after the first two ledger debits.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {launch,snapshot} from './sns-rewards.mjs';
import {paid} from './merge.mjs';
import {transferBatch,submitBatch} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {DAY,UNIT} from './harness.mjs';
export {args} from './harness.mjs';

async function archived(pic,token,start) {
  const type=IDL.Record({start:IDL.Nat,length:IDL.Nat});
  const reply=await pic.queryCall({
    canisterId:token,method:'icrc3_get_blocks',
    arg:IDL.encode([IDL.Vec(type)],[[{start,length:1n}]]),
  });
  const list=IDL.Vec(IDL.Reserved);
  const [page]=IDL.decode([IDL.Record({blocks:list,archived_blocks:list})],reply);
  assert.equal(page.blocks.length,0);
  assert.equal(page.archived_blocks.length,1);
}

export async function seed(ctx) {
  assert.ok(!ctx.baseline.wire.seed_neurons);
  const env=await launch(ctx,{count:4,archive:true});
  const {config:c,buyers:[a,b,d,f],id,pic,sender,read,as,advance,balance,supply}=env;
  const act=(...args)=>as(a,...args);
  const seat=id(a), other=id(b);
  const row=async n=>(await read('get_neuron',n)).some;
  const vault=async n=>balance(c.token,c.governance,(await read('neuron_account',n)).some);
  const journal=async op=>(await read('payment',op)).some;
  const exit=async n=>(await read('neuron_exit',n)).some;
  const quota=async()=>Promise.all([1,3].map(async k=>(await read('history_capacity',k)).some.reserved));
  const stop=canisterId=>pic.stopCanister({canisterId,sender});
  const start=canisterId=>pic.startCanister({canisterId,sender});
  const poll=await env.publish(b);
  for(const buyer of [a,d,f]) {
    if((await env.proposal(poll)).status==='Open') await as(buyer,'vote',poll,false);
  }
  assert.equal((await env.proposal(poll)).status,'Rejected');
  assert.equal((await row(other)).fees,UNIT);
  await paid(env,await act('split_neuron',seat,20n*UNIT,44n));
  const child=(await read('split_status',a,44n)).some.child;
  const childStake=(await row(child)).stake;
  const old=(await row(seat)).stake;
  const target=Uint8Array.from({length:32},(_,i)=>i+1);
  const to={some:{owner:d,subaccount:{some:target}}};
  await act('start_dissolving_neuron',child);
  await act('start_dissolving');
  await as(b,'start_dissolving');
  await advance(366n*DAY);
  const otherStake=await vault(other);
  const opening=await supply();
  const treasury=await balance(c.token,c.governance);
  await stop(c.token);
  const x=await act('disburse_neuron',seat,{some:5n*UNIT},0n,to);
  const y=await act('disburse_neuron',child,null,0n,null);
  const z=await as(b,'disburse_neuron',other,null,0n,null);
  const pending=async run=>journal((await paid(env,run,'Blocked')).operation_id);
  const partial=await pending(x), full=await pending(y), fee=await pending(z);
  const recover=(who,p)=>as(who,'recover_withdrawal',p.id,p.created_at_time);
  assert.equal((await exit(other)).stage,'Fees');
  await assert.rejects(recover(b,fee),/window/);
  await advance(360n);
  await assert.rejects(read('resume_payment',z),/held/);
  assert.equal((await journal(fee.id)).attempts,2);
  assert.deepEqual(await quota(),[5n,5n]);
  await stop(c.governance);
  const bytes=await snapshot(env,'take_canister_snapshot');
  const [{id:point}]=IDL.decode([IDL.Record({id:IDL.Vec(IDL.Nat8)})],bytes);
  await start(c.token);
  await start(c.governance);
  const blocks=[];
  for(const run of [x,y]) {
    await read('resume_payment',run);
    blocks.push((await paid(env,run)).block.some);
  }
  await stop(c.governance);
  await snapshot(env,'load_canister_snapshot',point);
  await snapshot(env,'delete_canister_snapshot',point);
  await start(c.governance);
  await advance(DAY);
  await assert.rejects(read('resume_payment',z),/retry expired/);
  await assert.rejects(recover(a,fee),/owner/);
  await assert.rejects(recover(b,{...fee,created_at_time:fee.created_at_time+1n}),/review/);
  await assert.rejects(as(b,'recover_maturity_merge',other,fee.id,fee.created_at_time),/review/);
  assert.equal(await balance(c.token,d,target),5n*UNIT-c.token_fee);
  assert.equal(await balance(c.token,a),childStake-c.token_fee);
  assert.equal(await supply(),opening-2n*c.token_fee);
  assert.equal((await row(seat)).stake,old);
  assert.equal((await row(child)).stake,childStake);
  for(let j=0;j<4;j++){
    await transferBatch(pic,Array.from({length:36},(_,i)=>[c.token,a,f,[],1n+BigInt(i+j*36),c.token_fee]));
    await pic.tick(10);
  }
  for(const block of blocks) await archived(pic,c.token,block);
  const state=async()=>[await supply(),await vault(seat),await vault(child),await vault(other),
    await balance(c.token,c.governance),await balance(c.token,d,target),await balance(c.token,a)];
  const before=await state();
  const progress=await recover(b,fee);
  assert.equal(progress.status,'Scanning');
  assert.ok(progress.next_end>0n);
  assert.deepEqual(await quota(),[5n,5n]);
  await stop(c.token);
  await assert.rejects(recover(b,fee),/unavailable/);
  await start(c.token);
  assert.equal((await row(other)).withdrawing,true);
  assert.deepEqual(await quota(),[5n,5n]);
  for(const [run,p,block] of [[x,partial,blocks[0]],[y,full,blocks[1]]]) {
    let found=await recover(a,p);
    assert.equal(found.status,'Scanning');
    for(let i=0;i<16 && found.status==='Scanning';i++) {
      const cursor=found.next_end;
      found=await recover(a,p);
      assert.ok(found.next_end<cursor);
    }
    assert.equal(found.status,'Receipt');
    assert.equal(found.block.some,block);
    assert.equal((await paid(env,run)).block.some,block);
    await assert.rejects(recover(a,p),/review/);
    assert.equal(await read('reconcile_payment',p.id,block),block);
  }
  assert.deepEqual(await state(),before);
  assert.equal((await row(seat)).stake,old-5n*UNIT);
  assert.equal((await row(child)).stake,0n);
  assert.deepEqual(await quota(),[3n,3n]);
  const method=ctx.baseline.wire.recover_withdrawal;
  let outcome=progress;
  for(let j=0;j<16 && outcome.status==='Scanning';j++) {
    const replies=await submitBatch(pic,[0,1].map(()=>({
      canisterId:c.governance,sender:b,method:method.methodName,
      payload:method.encodeRequest([fee.id,fee.created_at_time])})));
    const results=replies.map(bytes=>method.decodeResponse(bytes));
    const wins=results.filter(r=>r.ok);
    assert.equal(wins.length,1);
    assert.equal(results.filter(r=>r.err && /review|changed/.test(r.err)).length,1);
    assert.ok(wins[0].ok.next_end<outcome.next_end);
    outcome=wins[0].ok;
  }
  assert.equal(outcome.status,'Released');
  assert.equal(outcome.block,null);
  await paid(env,z,'Declined');
  assert.equal((await journal(fee.id)).failed,true);
  assert.equal((await exit(other)).failed,true);
  assert.equal((await row(other)).withdrawing,false);
  assert.equal((await row(other)).stake,otherStake);
  assert.equal((await row(other)).fees,UNIT);
  assert.deepEqual(await state(),before);
  assert.deepEqual(await quota(),[0n,0n]);
  await assert.rejects(recover(b,fee),/review/);
  await assert.rejects(as(b,'disburse_neuron',other,null,0n,null),/stale/);
  const fresh=await as(b,'disburse_neuron',other,null,1n,null);
  await paid(env,fresh);
  assert.equal((await exit(other)).stage,'Fees');
  assert.equal(await balance(c.token,c.governance),treasury+UNIT-c.token_fee);
  assert.equal((await row(other)).fees,0n);
  assert.deepEqual(await quota(),[2n,2n]);
  await paid(env,await as(b,'disburse_neuron',other,null,2n,null));
  assert.equal(await balance(c.token,b),otherStake-UNIT-c.token_fee);
  assert.equal(await vault(other),0n);
  assert.equal(await supply(),before[0]-2n*c.token_fee);
  assert.deepEqual(await quota(),[0n,0n]);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('Two archived withdrawals credited once. Unpaid fee retained and paid once before full exit.');
  return {x,y,z,blocks};
}
