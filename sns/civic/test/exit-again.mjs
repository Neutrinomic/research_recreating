// Fixed issuance. Several members independently recover principal, partial
// payments and an unstaked deposit. The owner chooses each new instruction.
import assert from 'node:assert/strict';
import {launch} from './sns-rewards.mjs';
import {paid} from './merge.mjs';
import {neuronTools} from '../examples/neurons.mjs';
import {DAY,UNIT} from './harness.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {config:c,pic,sender,buyers:[a,b,d,f],id,as,read,advance,balance,supply,transfer,outsider}=env;
  const row=async n=>(await read('get_neuron',n)).some;
  const sub=async n=>(await read('neuron_account',n)).some;
  const vault=async n=>balance(c.token,c.governance,await sub(n));
  const stop=()=>pic.stopCanister({canisterId:c.token,sender});
  const start=()=>pic.startCanister({canisterId:c.token,sender});
  const tools=who=>neuronTools({env,gov:(...args)=>as(who,...args),wire:ctx.baseline.wire,actor:()=>who,
    members:env.buyers,member:async owner=>(await read('member',owner))?.some,fmt:String,paid:run=>paid(env,run)});
  const status=async n=>(await read('neuron_exit',n)).some;
  const aID=id(a);
  await paid(env,await as(a,'split_neuron',aID,20n*UNIT,44n));
  const child=(await read('split_status',a,44n)).some.child;
  await as(a,'start_dissolving_neuron',child);
  for(const buyer of [a,b,d]) await as(buyer,'start_dissolving');
  await advance(366n*DAY);
  // A real debit with the same vault, account, amount and creation second
  // has another operation memo. It cannot settle the next instruction.
  const part={some:5n*UNIT};
  const first=await as(a,'disburse_neuron',aID,part,0n,null);
  await paid(env,first);
  const old=await status(aID);
  const seats=[aID,child,id(b),id(d)];
  const stakes=await Promise.all(seats.map(vault));
  const issued=await supply();
  await stop();
  const jobs=[
    await as(a,'disburse_neuron',aID,part,1n,null),
    await as(a,'disburse_neuron',child,part,0n,null),
    await as(b,'disburse'),
    await as(d,'disburse_neuron',id(d),null,0n,{some:{owner:f,subaccount:null}}),
  ];
  const clients=[a,a,b,d].map(tools);
  const ops=[];
  for(const [i,job] of jobs.entries()) {
    const s=await paid(env,job,'Blocked');
    ops.push(s.operation_id);
    assert.equal((await row(seats[i])).withdrawing,true);
  }
  await start();
  const journal=async op=>(await read('payment',op)).some;
  const p=await journal(ops[0]);
  assert.equal(p.created_at_time/1_000_000_000n,(await journal(old.operation_id)).created_at_time/1_000_000_000n);
  await assert.rejects(read('reconcile_payment',p.id,old.block.some),/does not match|credited/);
  const expiry=p.created_at_time+23n*3600n*1_000_000_000n;
  await pic.setTime(Number((expiry-1n)/1_000_000n)-1);
  await assert.rejects(as(a,'recover_withdrawal',p.id,p.created_at_time),/window/);
  await advance(2n);
  const recover=(i,seat)=>clients[i].action('recover_exit',[String(ops[i])],seat);
  await assert.rejects(recover(1,undefined),/matching/);
  await assert.rejects(recover(0,await row(child)),/matching/);
  await assert.rejects(as(b,'recover_withdrawal',p.id,p.created_at_time),/owner/);
  for(const i of [1,3,2,0]) {
    const seat=seats[i];
    await recover(i,i===1?await row(child):undefined);
    await paid(env,jobs[i],'Declined');
    assert.equal((await status(seat)).failed,true);
    assert.equal((await row(seat)).withdrawing,false);
    assert.equal((await row(seat)).stake,stakes[i]);
    assert.equal(await vault(seat),stakes[i]);
    await assert.rejects(recover(i,i===1?await row(child):undefined),/matching/);
  }
  assert.equal(await supply(),issued);
  assert.equal(await balance(c.token,f),0n);
  const childRequest=await as(a,'disburse_neuron',child,null,1n,null);
  await paid(env,childRequest);
  assert.equal(await vault(child),0n);
  assert.equal(await balance(c.token,a),5n*UNIT+stakes[1]-2n*c.token_fee);
  await paid(env,await as(b,'disburse'));
  assert.equal(await vault(id(b)),0n);
  await paid(env,await as(d,'disburse_neuron',id(d),part,1n,null));
  assert.equal(await balance(c.token,d),5n*UNIT-c.token_fee);
  assert.equal(await balance(c.token,f),0n);
  await paid(env,await as(a,'disburse_neuron',aID,part,2n,null));
  assert.equal(await vault(aID),stakes[0]-5n*UNIT);
  assert.equal(await supply(),issued-4n*c.token_fee);

  // Before any primary exists, only the staking account owner may recover.
  const out=await read('staking_account',outsider);
  await transfer(c.token,b,c.governance,out,2n*UNIT);
  const extra=await as(outsider,'refund_unstaked');
  await stop();
  const blocked=await paid(env,extra,'Blocked');
  await start();
  await advance(DAY);
  await assert.rejects(tools(a).action('recover_exit',[String(blocked.operation_id)]),/matching/);
  await tools(outsider).action('recover_exit',[String(blocked.operation_id)]);
  await paid(env,extra,'Declined');
  assert.equal(await balance(c.token,c.governance,out),2n*UNIT);
  await paid(env,await as(outsider,'refund_unstaked'));
  assert.equal(await balance(c.token,outsider),2n*UNIT-c.token_fee);
  assert.equal(await balance(c.token,c.governance,out),0n);
  for(const chain of [1,3]) assert.equal((await read('history_capacity',chain)).some.reserved,0n);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('Four independent withdrawals and an unclaimed deposit released. Fresh terms paid once.');
  return {jobs,extra};
}
