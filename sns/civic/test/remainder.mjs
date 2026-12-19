// A partial exit leaves a real balance in the vault. Relocking can
// restore motion eligibility without weakening critical voting.
import assert from 'node:assert/strict';
import {launch} from './sns-rewards.mjs';
import {paid} from './merge.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {DAY,UNIT} from './harness.mjs';
export {args} from './harness.mjs';
const YEAR=365n*DAY+DAY/4n;
const motion={tag:'Motion',value:null};
const fee={tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}};
export async function seed(ctx) {
  const env=await launch(ctx,{count:8,cap:24n*UNIT,min_bid:3n*UNIT,pool:8n*(20n*UNIT+10000n)});
  const {config:c,pic,buyers,as,read,id,advance,proposal,transfer,balance}=env;
  const [a,b,tiny,d,e,short,proposer,peer]=buyers;
  const neuron=async who=>(await read('get_neuron',id(who))).some;
  const cell=async(p,x)=>(await read('ballots',p,id(x)-1n,1))[0];
  const next=who=>read('motion_voting_power',id(who));
  const protectedPower=who=>read('voting_power',id(who));
  const left=[5n*UNIT,UNIT,10001n,10n*UNIT,UNIT-1n,5n*UNIT];
  const partial=buyers.slice(0,left.length);
  for(const who of partial) await as(who,'start_dissolving');
  await advance(YEAR+DAY);
  for(const [i,who] of partial.entries()){
    const out=20n*UNIT-left[i];
    await paid(env,await as(who,'disburse_neuron',id(who),{some:out},0n,null));
    const n=await neuron(who);
    assert.equal(n.stake,left[i]);
    assert.equal(await balance(c.token,who),out-c.token_fee);
    assert.equal(await next(who),0n);
    await as(who,'increase_dissolve_delay',id(who),Number(who===short?YEAR/2n-1n:YEAR),n.delay,n.unlock,n.since,true);
    assert.equal(await next(who),who===short?0n:left[i]+left[i]/8n);
    assert.equal(await protectedPower(who),who===d?left[i]+left[i]/8n:0n);
  }
  const cap=async()=>[await read('stats'),await read('ballot_capacity'),await read('history_capacity',1)];
  const before=await cap();
  for(const who of [tiny,b,e,short]) await assert.rejects(as(who,'propose','Below the reserve',motion),/ineligible/);
  await assert.rejects(as(a,'propose_neuron',id(a),'No new critical rights',fee),/ineligible/);
  await assert.rejects(as(a,'follow',id(peer)),/power/);
  assert.deepEqual(await cap(),before);

  async function publish(who,action,selected=false){
    const p=selected?await as(who,'propose_neuron',id(who),'Small holder',action):
      await as(who,'propose','Review motion powers',action);
    const original=await proposal(p);
    assert.equal(original.status,'Building');
    assert.equal((await read('proposals',p-1n,1))[0].status,'Building');
    await read('continue_roll',p,0n);
    return p;
  }
  const first=await publish(proposer,motion);
  const critical=await publish(peer,fee);
  for(const [i,who] of partial.entries()){
    if(who===short){
      assert.equal(await cell(first,who),undefined);
      continue;
    }
    const power=left[i]+left[i]/8n;
    assert.equal((await cell(first,who)).power,power);
    // Keep the motion open while each seat exercises its independent vote.
    await as(who,'vote',first,who!==d);
    await assert.rejects(as(who,'vote',first,who===d),/already voted/);
    if(who!==d) {
      assert.equal(await cell(critical,who),undefined);
      await assert.rejects(as(who,'vote',critical,true),/ineligible/);
    }
    console.log('remainder '+left[i]+' power '+power+' vote true propose '+(who===a||who===d));
  }
  assert.equal((await proposal(critical)).supporters,1n);
  const standard=await publish(d,motion);
  assert.equal((await cell(standard,d)).power,1125000000n);
  const own=await publish(a,motion,true);
  assert.equal((await cell(own,a)).power,562500000n);
  assert.equal((await neuron(a)).held,UNIT);
  assert.equal(await next(a),450000000n);
  assert.equal((await cell(first,a)).power,562500000n);
  await transfer(c.token,b,c.governance,await read('staking_account',b),9n*UNIT);
  await as(b,'top_up',UNIT,9n*UNIT);
  assert.equal((await cell(own,b)).power,112500000n);
  assert.equal(await cell(critical,b),undefined);
  assert.ok(await protectedPower(b)>0n);
  await as(peer,'vote',own,false);
  await advance(12n*DAY);
  await pic.tick(40);
  for(const p of [first,own,standard,critical])await read('finalize',p);
  assert.equal((await proposal(own)).status,'Rejected');
  assert.equal((await neuron(a)).fees,UNIT);
  assert.equal((await neuron(a)).held,0n);
  assert.ok(await next(a)>0n);
  await as(a,'start_dissolving');
  await as(tiny,'start_dissolving');
  await advance(YEAR+DAY);
  const old=await balance(c.token,a);
  const leave=g=>as(a,'disburse_neuron_with_receipt',id(a),null,g,null);
  const debt=await leave(1n);
  assert.equal(debt.stage,'Fees');
  await paid(env,debt.execution);
  assert.equal((await read('payment',debt.operation_id)).some.gross,UNIT);
  assert.equal(await balance(c.token,a),old);
  await assert.rejects(leave(1n),/stale/);
  const out=await leave(debt.generation);
  assert.equal(out.stage,'Disburse');
  await paid(env,out.execution);
  assert.equal((await read('payment',out.operation_id)).some.gross,4n*UNIT);
  assert.equal(await balance(c.token,a),old+4n*UNIT-c.token_fee);
  assert.equal((await neuron(a)).stake,0n);
  assert.equal(await next(a),0n);
  const dust=await balance(c.token,tiny);
  await paid(env,await as(tiny,'disburse_neuron',id(tiny),null,1n,null));
  assert.equal(await balance(c.token,tiny),dust+1n);
  assert.equal((await neuron(tiny)).stake,0n);
  assert.equal(await next(tiny),0n);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  return {first,own,critical};
}
