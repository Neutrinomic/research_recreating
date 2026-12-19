// Receiver movements are initiated by the deployed local scheduler. No
// impersonated submission, controller advance or fabricated confirmation.
import {Assert} from 'node:assert';
import {bytes} from '../registry/test/wallet.mjs';
import {claimRound} from './target/client/fixture.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const height=async t=>(await t.admin.icrc3_get_blocks([])).log_length;
const pair=(row,key)=>[row[key+'0'],row[key+'1']];

export async function payroll(m) {
  const {tokens,id,fees,pic,report,receiver}=m;
  const owner=m.as(receiver), paid=[0n,0n], gross=[0n,0n], blocks=[0n,0n];
  let vault,tip,inventory;
  const next=()=>BigInt(gross.filter(v=>v>0n).length);
  async function baseline() {
    vault=await Promise.all(tokens.map(t=>t.balance(id)));
    tip=await Promise.all(tokens.map(height));
    inventory=pair(await owner('metadata'),'inventory');
  }
  await baseline();
  async function check(label) {
    const b=await owner('balances');
    const due=[0,1].map(i=>m.rounds.reduce((x,r)=>x+r['amount'+i],0n)-gross[i]);
    assert.deepEqual(b,{high:next(),available0:due[0],available1:due[1],reserved0:0n,reserved1:0n});
    assert.deepEqual(pair(await owner('metadata'),'inventory'),inventory);
    assert.deepEqual(pair(await owner('pool_terms'),'protocol'),[0n,0n]);
    const custody=[];
    for(const [i,t] of tokens.entries()) {
      const row=[await t.balance(id),await t.balance(receiver),await height(t)];
      assert.deepEqual(row,[vault[i]-gross[i],paid[i],tip[i]+blocks[i]],'vault, wallet and ledger tip');
      custody.push(row);
    }
    const s=await fees('status'), logs=await fees('logs',0n,32);
    assert.equal(s.completed,BigInt(logs.length));
    assert.equal(s.lease,0n);
    report.checkpoints.push({label,available:due,high:b.high,custody,inventory,completed:s.completed,
      active:s.active.id,phase:s.phase,cursor:s.cursor});
    return {s,logs,due};
  }

  async function peer() {
    const balances=await owner('balances');
    for(const [side,t] of tokens.entries()) {
      const response=await fees('balances',0,side);
      assert.deepEqual(response.some,[paid[side],0n,balances['available'+side],t.fee]);
    }
  }
  async function wake(label,ms=61000) {
    const ids=[receiver,id,m.registry,...tokens.map(t=>t.id)];
    const sample=async()=>Promise.all(ids.map(async canister=>{
      const n=await pic.getCyclesBalance(canister);
      assert.ok(Number.isSafeInteger(n) && n>0);
      return n;
    }));
    const before=await sample();
    await pic.advanceTime(ms);
    await pic.tick(48);
    const after=await sample();
    report.wakes.push({label,ms,cycles:before.map((v,i)=>v-after[i])});
  }
  async function policy(automatic) {
    const {policy}=await fees('status');
    assert.equal(policy.automatic,!automatic);
    assert.equal(await fees('set_policy',{...policy,automatic}),true);
  }
  async function begin(label,force) {
    if(force) {
      assert.equal(await fees('start',true),true);
      assert.equal(await fees('start',true),false);
    }
    const old=(await fees('status')).completed;
    await wake(label+'-sync');
    const {s}=await check(label+'-sync');
    assert.deepEqual([s.phase,s.cursor,s.active.id,s.completed,s.force,s.count],[1,0,0n,old,force,1]);
    const [route]=await fees('routes');
    assert.deepEqual([route.pool,route.token0,route.token1,route.active,route.listed],
      [bytes(id),...tokens.map(t=>bytes(t.id)),true,true]);
    await peer();
  }

  async function submit(label,side,recover) {
    const t=tokens[side], fee=t.fee;
    const {s:before,logs:prior,due}=await check(label+'-ready');
    const amount=due[side], request=next()+1n;
    if(recover) await t.admin.set_fault(2);
    await wake(label+'-withdraw');
    if(recover) await recover({amount,fee,pool_id:request,block:tip[side]});
    if(amount<=fee) {
      const {logs}=await check(label+'-kept');
      assert.deepEqual(logs.slice(0,-1),prior);
      const entry=logs.at(-1);
      assert.deepEqual([entry.id,entry.kind,entry.stage,entry.side,entry.code,entry.paid,entry.amount],
        [before.completed+1n,1,6,side,amount?6:1,0n,amount]);
      assert.equal((await owner('operation',request)).id,0n);
      await peer();
      return false;
    }
    gross[side]+=amount;
    paid[side]+=amount-fee;
    blocks[side]++;
    const {s,logs}=await check(label+'-sent');
    assert.deepEqual(logs,prior);
    const c=s.active;
    assert.deepEqual([s.phase,s.cursor,s.automatic_id,c.id,c.kind,c.stage,c.side,c.amount,c.pool_id,c.paid],
      [1,side+1,before.completed+1n,before.completed+1n,1,5,side,amount,request,0n]);
    const op=await owner('operation',request);
    assert.deepEqual([op.id,op.decision,op.requested,op.zero_for_one,op.expires,op.settled,
      op.output.state,op.output.gross,op.output.fee,op.output.block],
      [request,6,amount,side===0,c.expires,true,4,amount,fee,{some:tip[side]}]);
    await peer();
    return true;
  }

  async function book(label,side) {
    const {s:{active},logs:old}=await check(label+'-pending');
    assert.deepEqual([active.side,active.stage,active.paid],[side,5,0n]);
    await wake(label+'-book');
    const {s,logs}=await check(label+'-booked');
    const c=logs.at(-1);
    assert.deepEqual(logs.slice(0,-1),old);
    assert.deepEqual(c,{...active,stage:6,code:0,paid:paid[side],payout_block:tip[side],completed:c.completed});
    assert.ok(c.completed>=active.started);
    assert.deepEqual([s.completed,s.active.id],[c.id,0n]);
    await peer();
  }
  async function finish(label) {
    await wake(label+'-wait');
    const {s:wait,logs}=await check(label+'-waiting');
    assert.equal(wait.phase,2);
    const until=Number(wait.next_swap/1000000n)-Math.floor(await pic.getTime());
    assert.ok(until>0);
    await wake(label+'-idle',until+2);
    const end=await check(label+'-done');
    assert.equal(end.s.phase,0);
    assert.deepEqual(end.logs,logs);
    await m.cross();
  }
  async function submitFirst(recover) {
    await policy(true);
    await begin('scheduled',false);
    assert.equal(await submit('scheduled-0',0,recover),true);
  }
  return {check,policy,begin,submit,book,finish,submitFirst,baseline};
}

export async function collect(m,t,{booking,bare,dust}) {
  const {check,policy,begin,submit,book,finish}=t;
  async function cycle(name,force,firstPaid=false) {
    if(!firstPaid) await begin(name,force);
    for(const side of [0,1]) {
      const label=name+'-'+side;
      if(firstPaid && !side || await submit(label,side)) await book(label,side);
    }
    await finish(name);
  }
  if(!booking) await policy(true);
  await cycle('scheduled',false,booking);
  if(dust) {
    const [kept,empty]=await m.fees('logs',0n,32);
    assert.deepEqual([kept.code,kept.amount,empty.code],[6,m.tokens[0].fee,1]);
    await policy(false);
    const row=await claimRound(m,{wire:m.images.destination.wire});
    assert.deepEqual([row.amount0,row.amount1],[11n,10n]);
    await t.baseline();
    await check('combined');
    await policy(true);
    await cycle('combined',true);
  }
  const done=await check('paid');
  assert.deepEqual(done.due,[0n,0n]);
  await cycle('repeat',true);
  const {logs}=await check('unchanged');
  assert.deepEqual(logs.slice(-2).map(c=>[c.forced,c.side,c.code,c.paid]),
    [[true,0,1,0n],[true,1,1,0n]]);
  assert.equal(logs.filter(c=>c.code===0).length,bare?0:2);
  assert.deepEqual(logs.slice(0,-2),done.logs);
  await policy(false);
}
