// Exercise the real governance, issuer, journals and payment workflow.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {DAY, UNIT} from './harness.mjs';
import {key} from './launch.mjs';
import {launch, parameters, at, settle, snapshot, logPage, checkMints} from './sns-rewards.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const motion={tag:'Motion',value:null};

export async function paid(env,execution,status='Confirmed') {
  for(let i=0;i<100;i++) {
    const row=(await env.read('payment_status',execution)).some;
    if(row.status===status) return row;
    assert.equal(row.status,'Pending');
    await env.pic.tick(4);
  }
  assert.fail('payment did not reach '+status);
}

export async function earnAndQueue(ctx,archive=false) {
  const env=await launch(ctx,{count:4,rewards:parameters,archive});
  const {buyers:[a,b,d],publish,as,pic,proposal,maturity,id,supply}=env;
  const poll=await publish(a);
  for(const who of [b,d]) await as(who,'vote',poll,true);
  const decision=await proposal(poll);
  assert.equal(decision.status,'Adopted');
  await at(pic,decision.deadline);
  const event=await settle(env,4n);
  const issued=await supply();
  const earned=issued*500n*4n*4n/(10_000n*1461n*3n);
  assert.equal(event.total_distributed,3n*earned);
  const row=await maturity(a);
  assert.equal(row.free,earned);
  const request=await as(a,'disburse_maturity',id(a),25,row.revision,null);
  const {pending:[queued],free}=await maturity(a);
  assert.equal(queued.request,request);
  assert.equal(queued.amount,earned/4n);
  assert.equal(free,earned-queued.amount);
  return {env,poll,issued,queued};
}

export async function seed(ctx) {
  const fixed=await launch(ctx,{count:4});
  const user=fixed.buyers[0];
  const stake=(await fixed.read('member',user)).some.stake;
  await assert.rejects(fixed.as(user,'merge_maturity',fixed.id(user),100,0n,stake),/inactive/);
  const {env,issued,queued}=await earnAndQueue(ctx);
  const {buyers:[a,b,d,e],id,pic,config:c,as,read,maturity,sender,supply,balance,outsider}=env;
  const seat=id(a);
  const act=(...args)=>as(a,...args);
  const neuron=async (n=seat)=>(await read('get_neuron',n)).some;
  const report=async (n=seat)=>(await act('maturity_merge',n))?.some;
  const gov=c.governance;
  const vault=sub=>balance(c.token,gov,sub);
  const source=(await read('neuron_account',seat)).some;
  const start=canisterId=>pic.startCanister({canisterId,sender});
  const stop=canisterId=>pic.stopCanister({canisterId,sender});
  const orig=await neuron();
  const {revision,free}=await maturity(a);
  const doMerge=(percent,rev=revision,expected=orig.stake)=>act('merge_maturity',seat,percent,rev,expected);
  assert.equal(await report(),undefined);
  await act('set_motion_key',0n,{some:outsider});
  await assert.rejects(read('merge_maturity',seat,100,revision,orig.stake),/owner/);
  await assert.rejects(doMerge(0),/percentage/);
  await assert.rejects(doMerge(101),/percentage/);
  await assert.rejects(doMerge(100,revision-1n),/stale/);
  await assert.rejects(doMerge(100,revision,orig.stake+1n),/stale/);
  assert.equal((await maturity(a)).free,free);
  const amount=free*33n/100n;
  const first=(await logPage(env)).log_length;
  const power=await read('voting_power',seat);
  const poll=await as(e,'propose','Power before the merge',motion);
  await read('continue_roll',poll,0n);
  await act('vote',poll,true);
  await as(d,'vote',poll,true);
  await stop(c.token);
  const execution=await doMerge(33);
  const blocked=await paid(env,execution,'Blocked');
  const held=await report();
  assert.equal(held.operation_id,blocked.operation_id);
  assert.equal(held.request,revision+1n);
  assert.equal(held.execution,execution);
  assert.equal(held.amount,amount);
  assert.equal(held.new_stake_e8s,null);
  assert.equal(held.block,null);
  assert.equal(held.failed,false);
  assert.equal(await read('maturity_merge',seat),null);
  const during=await maturity(a);
  assert.equal(during.free,free-amount);
  assert.deepEqual(during.pending,[queued]);
  assert.equal(await read('voting_power',seat),power);
  await assert.rejects(doMerge(33,during.revision),/busy/);
  await assert.rejects(act('top_up_neuron',seat,orig.stake,amount),/merge/);
  await assert.rejects(act('split_neuron',seat,50n*UNIT,44n),/merge/);
  await assert.rejects(act('start_dissolving'),/merge/);
  assert.deepEqual(await neuron(),orig);
  // Restore governance alone after one on-ledger mint. A resumed payment
  // must be recoverable from that block even outside the retry window.
  await stop(gov);
  const saved=await snapshot(env,'take_canister_snapshot');
  const [{id:point}]=IDL.decode([IDL.Record({id:IDL.Vec(IDL.Nat8)})],saved);
  await start(c.token);
  await start(gov);
  await at(pic,held.reserved_at+360n);
  await read('resume_payment',execution);
  assert.equal((await paid(env,execution)).block.some,first);
  await stop(gov);
  await snapshot(env,'load_canister_snapshot',point);
  await snapshot(env,'delete_canister_snapshot',point);
  await start(gov);
  assert.equal(await supply(),issued+amount);
  assert.equal(await vault(source),orig.stake+amount);
  assert.deepEqual(await report(),held);
  assert.deepEqual(await neuron(),orig);
  await assert.rejects(act('top_up_neuron',seat,orig.stake,amount),/merge/);
  await at(pic,queued.due);
  assert.equal((await maturity(a)).latest.some.request,queued.request);
  assert.deepEqual(await report(),held);
  await assert.rejects(read('resume_payment',execution),/retry expired/);
  await assert.rejects(read('reconcile_payment',held.operation_id,first+1n),/does not match/);
  assert.deepEqual(await report(),held);
  const transfer=(await read('payment',held.operation_id)).some;
  const found=await act('recover_maturity_merge',seat,held.operation_id,transfer.created_at_time);
  assert.equal(found.status,'Receipt');
  assert.equal(found.block.some,first);
  for(let i=0;i<2;i++) assert.equal(await read('reconcile_payment',held.operation_id,first),first);
  await paid(env,execution);
  const done=await report();
  assert.equal(done.block.some,first);
  assert.equal(done.new_stake_e8s.some,orig.stake+amount);
  assert.equal(done.previous_stake_e8s,orig.stake);
  const next=await neuron();
  assert.equal(next.stake,orig.stake+amount);
  assert.equal(next.since,held.reserved_at-(held.reserved_at-orig.since)*orig.stake/next.stake);
  assert.equal(next.delay,orig.delay);
  assert.equal(await vault(source),next.stake);
  assert.equal(await supply(),issued+amount+queued.amount);
  await assert.rejects(doMerge(33,revision,next.stake),/stale/);
  await checkMints(env,first,[{amount,to:gov,sub:source,due:held.reserved_at},queued]);
  // The old vote retains its original weight. A new motion uses the
  // confirmed increase.
  assert.equal((await env.proposal(poll)).status,'Adopted');
  const ballot=async p=>(await read('ballots',p,seat-1n,1))[0];
  assert.equal((await ballot(poll)).power,power);
  assert.ok(await read('voting_power',seat)>power);
  const after=await env.publish(b);
  assert.equal((await ballot(after)).power,await read('voting_power',seat));
  await act('vote',after,true);
  await as(d,'vote',after,true);
  // A new child must earn its own reward. No primary vault is credited.
  const split=await act('split_neuron',seat,1000n*UNIT,55n);
  await paid(env,split);
  const child=(await read('split_status',a,55n)).some.child;
  const sub=(await read('neuron_account',child)).some;
  assert.notEqual(key(sub),key(source));
  const other=await as(d,'propose','Child participates independently',motion);
  await read('continue_roll',other,0n);
  await act('vote_neuron',other,child,true);
  await act('vote',other,true);
  await as(b,'vote',other,true);
  const close=(await env.proposal(other)).deadline;
  await at(pic,close);
  const genesis=(await read('reward_status')).genesis;
  await settle(env,(close-genesis)/DAY);
  const childM=(await act('maturity',child)).some;
  assert.ok(childM.free>c.token_fee);
  const parentVault=await vault(source);
  const old=await neuron(child);
  // The builder has captured the voter set but has yet to reach the child.
  const priorPower=await read('voting_power',child);
  const building=await as(e,'propose','Read the old stake during a merge',motion);
  const minted=await act('merge_maturity',child,100,childM.revision,old.stake);
  await paid(env,minted);
  assert.equal((await report(child)).amount,childM.free);
  assert.equal(await vault(sub),old.stake+childM.free);
  assert.equal((await neuron(child)).stake,await vault(sub));
  assert.equal(await vault(source),parentVault);
  await read('continue_roll',building,0n);
  assert.equal((await read('ballots',building,child-1n,1))[0].power,priorPower);
  assert.ok(await read('voting_power',child)>priorPower);
  await act('vote',building,true);
  await as(b,'vote',building,true);
  const end=(await env.proposal(building)).deadline;
  await at(pic,end);
  await settle(env,(end-genesis)/DAY);
  // Splitting inherited the motion key and its reserved revocation record.
  for (const n of [seat,child]) {
    const key=(await read('motion_key',n)).some;
    await act('set_neuron_motion_key',n,key.revision,null);
  }
  // Full exit, followed by merge and a second withdrawal of the earned
  // balance. The generation must advance even though stake reached zero.
  await as(d,'start_dissolving');
  const target=id(d);
  await at(pic,(await neuron(target)).unlock);
  await paid(env,await as(d,'disburse_neuron',target,null,0n,null));
  const remaining=await maturity(d);
  assert.ok(remaining.free>c.token_fee);
  const wallet=await balance(c.token,d);
  assert.equal((await neuron(target)).stake,0n);
  await paid(env,await as(d,'merge_maturity',target,100,remaining.revision,0n));
  assert.equal((await neuron(target)).stake,remaining.free);
  await assert.rejects(as(d,'disburse_neuron',target,null,0n,null),/stale/);
  await paid(env,await as(d,'disburse_neuron',target,null,1n,null));
  assert.equal(await balance(c.token,d),wallet+remaining.free-c.token_fee);
  assert.equal((await neuron(target)).stake,0n);
  assert.equal((await maturity(d)).free,0n);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  return {first,child,execution,amount,withdrawn:remaining.free};
}
