// The printed rows are compared with the same cases run against the original SNS library.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {launch} from './sns-rewards.mjs';
import {paid} from './merge.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {DAY,UNIT} from './harness.mjs';
export {args} from './harness.mjs';

const YEAR=365n*DAY+DAY/4n;
const MAX=0xffff_ffff;
const person=i=>Principal.selfAuthenticating(new TextEncoder().encode('relative-test-'+i));

export async function seed(ctx) {
  assert.ok(ctx.baseline.wire.increase_dissolve_delay && !ctx.baseline.wire.seed_neurons);
  const env=await launch(ctx,{count:4});
  const {config:c,pic,buyers:[donor,proposer,childOwner],as,read,transfer,id,advance,balance}=env;
  const now=async()=>BigInt(Math.floor(await pic.getTime()/1000));
  const history=async()=>(await read('history_capacity',1)).some;
  const seat=async id=>(await read('get_neuron',id)).some;
  const power=id=>read('voting_power',id);
  const request=(who,n,delta,relock=false)=>as(who,'increase_dissolve_delay',n.id,delta,n.delay,n.unlock,n.since,relock);
  const record=async(index,kind,id)=>{
    const row=(await read('history_page',1,index,1)).blocks[0];
    const payload=Buffer.from(row.block.disclosure.value.payload);
    assert.equal(payload[5],kind);
    assert.equal(payload.readBigUInt64BE(6),id);
    assert.equal(payload.readInt32BE(14),0);
  };
  await as(donor,'start_dissolving');
  await advance(YEAR+DAY);
  await paid(env,await as(donor,'disburse'));
  const deposit=async(who,amount)=>transfer(c.token,donor,c.governance,await read('staking_account',who),amount);
  const claim=async(who,amount,delay)=>{
    await deposit(who,amount);
    return as(who,'claim',delay);
  };
  const cases=[
    ['fixed',YEAR,10,false], ['countdown',3n*YEAR,10,true],
    ['expired',YEAR-1n,Number(YEAR),true], ['boundary',YEAR,1,true],
    ['maximum',8n*YEAR,1,false], ['saturate',YEAR,MAX,false],
    ['count_cap',2n*YEAR,MAX,true], ['zero',YEAR,0,false],
  ];
  const rows=[];
  const born=await now();
  for(const [name,delay,extra,running] of cases){
    const who=person(name);
    const number=await claim(who,10n*UNIT,delay);
    if(running) await as(who,'start_dissolving');
    rows.push({who,name,number,extra,original:await seat(number)});
  }
  await advance(YEAR);
  const time=await now();
  assert.equal(time,born+YEAR);
  for(const {who,name,number,extra,original:n} of rows){
    const relock=n.unlock>0n && n.unlock<=time;
    const before=await history();
    await assert.rejects(request(donor,n,extra,relock),/owner/);
    if(extra) await assert.rejects(request(who,n,extra,!relock),/relock/);
    if(name==='boundary') {
      // A review made during the countdown is still stale even though
      // the raw lock fields have not changed at the deadline.
      await assert.rejects(request(who,n,extra,false),/relock/);
    }
    assert.deepEqual(await history(),before);
    assert.deepEqual(await seat(number),n);
    if(extra===0) {
      await assert.rejects(request(who,n,0),/increase/);
      assert.deepEqual(await history(),before);
    } else {
      await request(who,n,extra,relock);
      await record(before.written,14,number);
      if(name!=='maximum') await assert.rejects(request(who,n,extra,relock),/review/);
      assert.equal((await history()).written,before.written+1n);
    }
    const after=await seat(number);
    const delay=after.unlock?after.unlock-time:after.delay;
    const current=n.unlock>0n?(n.unlock>time?n.unlock-time:0n):n.delay;
    const desired=current+BigInt(extra);
    assert.equal(delay,desired>8n*YEAR?8n*YEAR:desired);
    assert.equal(after.since,n.unlock>time?0n:relock?time:n.since);
    assert.equal(after.stake,n.stake);
    assert.equal(Boolean(after.unlock),n.unlock>time);
    const age=after.unlock?0n:time-after.since;
    console.log('delay '+name+' '+Boolean(extra)+' '+(after.unlock?'countdown':'fixed')+' '+delay+' '+age);
  }
  const earnings=[[0n,10n,20n],[4n,10n,20n],[7n,10n,20n],[8n,10n,20n],
     [10n,10n,20n],[8n,10n,33n],[10n,19n,23n]];
  for(const [years,old,total] of earnings){
    const who=person('age-'+years+'-'+total);
    const number=await claim(who,old*UNIT,YEAR);
    const start=await seat(number);
    if(years>0n) await advance(years*YEAR);
    const at=await now();
    const increment=(total-old)*UNIT;
    await deposit(who,increment);
    const pos=(await history()).written;
    await as(who,'top_up_neuron',number,old*UNIT,increment);
    await record(pos,15,number);
    await assert.rejects(as(who,'top_up_neuron',number,old*UNIT,increment),/changed/);
    const after=await seat(number);
    const age=at-after.since;
    const weight=await power(number);
    assert.equal(at-start.since,years*YEAR);
    assert.equal(age,years*YEAR*old/total);
    const base=total*UNIT*9n/8n;
    assert.equal(weight,base+base*(age>4n*YEAR?4n*YEAR:age)/(16n*YEAR));
    assert.equal(after.stake,total*UNIT);
    assert.equal(await balance(c.token,c.governance,await read('staking_account',who)),after.stake);
    console.log('age '+years*YEAR+' '+old+' '+total+' '+age+' '+weight);
  }
  const parent=id(childOwner);
  await paid(env,await as(childOwner,'split_neuron',parent,20n*UNIT,177n));
  const child=(await read('split_status',childOwner,177n)).some.child;
  const initial=await seat(child);
  const priorPower=await power(child);
  const parentBefore=await seat(parent);
  const poll=await as(proposer,'propose','Keep previous voting power',{tag:'Motion',value:null});
  await request(childOwner,initial,Number(YEAR));
  await assert.rejects(request(childOwner,initial,Number(YEAR)),/review/);
  assert.deepEqual(await seat(parent),parentBefore);
  assert.ok(await power(child)>priorPower);
  const vote=await read('proposal',poll);
  if(vote.some.status==='Building') await read('continue_roll',poll,0n);
  const ballots=await read('ballots',poll,0n,128);
  assert.equal(ballots.find(b=>b.id===child).power,priorPower);
  await advance(12n*DAY);
  for(let turn=0;turn<40 && (await history()).reserved;turn++) await pic.tick(5);
  assert.ok(['Adopted','Rejected'].includes((await read('proposal',poll)).some.status));
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  return {delays:8,credits:7,child,priorPower};
}
