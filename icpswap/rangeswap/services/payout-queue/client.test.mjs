import assert from 'node:assert/strict';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {ActivityChanged} from '../owner-activity/client.mjs';
import {withdrawalQueue} from './client.mjs';

const [owner,pool,registry,a,b]=[1,2,3,4,5].map(x=>Principal.fromUint8Array(Uint8Array.of(x,1)));
const bytes = id=>id.toUint8Array();
const wire = {owner_activity:{mode:'query',methodName:'owner_activity'}};
const feed = {owner,pool,registry,creation:19n,ledgers:[a,b],wire};
const leg = (state=0,gross=0n,fee=0n)=>({state,gross,fee,
  block:state===4 ? {some:0n}:null,execution:[2,3,4,8].includes(state)?{some:0n}:null});
function item(transaction,route=5,zero_for_one=true,output=leg(7,40n,2n),id=1n) {
  const status={id,route,zero_for_one,decision:route===6?7:6,minimum:0n,partial:false,
    subaccount:[],expires:100n,requested:output.gross,fee:0n,gross:0n,used:0n,tick:0,
    settled:false,funding:leg(),output,refund:leg()};
  return {transaction,operation:{status,created:1n,op:route===6?4:0,
    position:route===6?9n:0n,order:0n,order_state:0,automatic:false,other:null,limit:null}};
}
const page = (rows=[],reserved0=0n,reserved1=0n,extra={})=>({some:{
  owner:bytes(owner),pool:bytes(pool),ledger0:bytes(a),ledger1:bytes(b),registry:bytes(registry),
  creation:19n,records:99n,balances:{available0:9n,available1:14n,reserved0,reserved1,high:55n},
  mode:0,can_exit:true,paused:false,retired:false,pending_funding:0,examined:rows.length,next:[],
  rows,...extra}});
function mock(...answers) {
  const calls=[];
  const queue=withdrawalQueue({...feed,query:async (method,through,limit,pending)=>{
    assert.deepEqual([method,limit,pending],['owner_activity',32,true]);
    calls.push(through);
    assert.ok(answers.length,'unexpected query');
    return answers.shift();
  }});
  return {calls,...queue};
}
const blank = ()=>page([],40n,0n,{examined:32,next:[1n,0n,0n]});
const last = extra=>page([item(1)],40n,0n,extra);

test('one empty page reports a complete empty queue',async()=>{
  const q=mock(page());
  const r=await q.read();
  assert.deepEqual([r.items,r.token0TotalAmount,r.token1TotalAmount,r.pages,r.examined],
    [[],0n,0n,1,0]);
  assert.deepEqual(q.calls,[[]]);
});
test('three copies of the same request ID are distinguishable in the owner view',async()=>{
  const rows=[item(19,7,false,leg(3,100n,5n)),item(13,7,true,leg(1,80n,3n)),item(2)];
  const r=await mock(page(rows,120n,100n)).read();
  assert.deepEqual(r.items.map(i=>[i.txIndex,i.lane,i.request.id,i.token,i.amount,i.state]),[
    [19,2,1n,b.toText(),100n,'unknown'],[13,1,1n,a.toText(),80n,'reserved'],
    [2,0,1n,a.toText(),40n,'feeHold']]);
  assert.deepEqual(r.items.map(i=>i.guidance.method),['reconcile_renewal_at','resume_renewal','resume']);
  assert.deepEqual([r.token0TotalAmount,r.token1TotalAmount],[120n,100n]);
  assert.deepEqual(r.assets.map(x=>[x.available,x.agreedFees,x.netIfPaid]),[[9n,5n,115n],[14n,5n,95n]]);
});
test('LP withdrawal with two legs splits the fee and preserves the subaccount',async()=>{
  const lp=item(9,6,true,leg(2,70n,4n));
  const destination=Array(32).fill(13);
  Object.assign(lp.operation.status,{refund:leg(8,55n,3n),subaccount:destination});
  const r=await mock(page([lp],70n,55n)).read();
  assert.deepEqual(r.items.map(i=>[i.txIndex,i.leg,i.token,i.netIfPaid,i.nextActor]),
    [[9,1,a.toText(),66n,'pool'],[9,2,b.toText(),52n,'support']]);
  for(const entry of r.items) {
    assert.equal(entry.caller,owner.toText());
    assert.deepEqual(entry.from,{owner:pool.toText(),subaccount:[]});
    assert.deepEqual(entry.to,{owner:owner.toText(),subaccount:destination});
    assert.equal(entry.position,9n);
    assert.equal(entry.memo,null);
  }
  destination.fill(7);
  assert.equal(r.items[0].to.subaccount[0],13);
});
for(const [state,gross] of [[4,15n],[5,15n],[6,2n],[0,0n]]) {
  test('omit inactive counterpart state '+state,async()=>{
    const lp=item(4,6);
    lp.operation.status.refund=leg(state,gross,state?2n:0n);
    const r=await mock(page([lp],40n)).read();
    assert.deepEqual(r.items.map(i=>i.leg),[1]);
    assert.equal(r.token1TotalAmount,0n);
  });
}

test('unresolved incoming funding is separate',async()=>{
  const dep=item(16,4,true,leg());
  Object.assign(dep.operation.status,{decision:1,requested:85n,funding:leg(3,88n,3n)});
  const r=await mock(page([dep],0n,0n,{pending_funding:1})).read();
  assert.deepEqual([r.pendingFunding,r.items,r.token0TotalAmount],[1,[],0n]);
});
test('a later page can contain the only payout',async()=>{
  const q=mock(blank(),last());
  const r=await q.read({maxPages:2});
  assert.deepEqual(q.calls,[[],[1n,0n,0n]]);
  assert.deepEqual([r.pages,r.examined,r.items.length,r.token0TotalAmount],[2,33,1,40n]);
});
test('budget exhaustion publishes nothing and a fresh review starts at the head',async()=>{
  const q=mock(blank(),last());
  await assert.rejects(q.read({maxPages:1}),/page budget/i);
  assert.equal((await q.read()).items.length,1);
  assert.deepEqual(q.calls,[[],[]]);
});
test('invalid budgets fail before querying',async()=>{
  const q=mock();
  for(const maxPages of [0,null,0.5,-1,Infinity,Number.MAX_SAFE_INTEGER,'32']){
    await assert.rejects(q.read({maxPages}),/page budget/i);
  }
  assert.equal(q.calls.length,0);
});
test('disconnect prevents dispatch of further reads',async()=>{
  const q=mock(last());
  q.invalidate();
  await assert.rejects(q.read(),/disconnected/i);
  assert.equal(q.calls.length,0);
});
test('disconnect discards a pending result',async()=>{
  let end;
  const q=mock(new Promise(resolve=>{end=resolve;}));
  const pending=q.read();
  q.invalidate();
  end(last());
  await assert.rejects(pending,/disconnected/i);
});
test('pre-canceled read issues no query',async()=>{
  const q=mock();
  await assert.rejects(q.read({signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(q.calls.length,0);
});
test('cancel even if the outstanding transport has not replied',async()=>{
  const q=mock(new Promise(()=>{}));
  const controller=new AbortController();
  const reading=q.read({signal:controller.signal});
  controller.abort();
  await assert.rejects(reading,{name:'AbortError'});
  assert.equal(q.calls.length,1);
});
for(const [field,value] of [['mode',1],['can_exit',false],['records',105n],['retired',true],['paused',true]]) {
  test('discard pages after change to '+field,async()=>{
    await assert.rejects(mock(blank(),last({[field]:value})).read(),ActivityChanged);
  });
}
for(const [field,value] of [['owner',bytes(a)],['registry',bytes(a)],['pool',bytes(a)],
    ['ledger0',bytes(b)],['ledger1',bytes(a)],['creation',29n]]) {
  test('reject unrelated '+field,async()=>{
    await assert.rejects(mock(blank(),last({[field]:value})).read(),/mismatch/);
  });
}
test('missing history, same-lane reuse and duplicate slots fail',async()=>{
  for(const response of [page([],40n),page([item(8)],0n),
      page([item(9),item(1)],80n),page([item(1),item(1,7,true,leg(2,40n,2n))],80n),
      page([item(9)],40n,0n,{examined:0}),null]) {
    await assert.rejects(mock(response).read());
  }
});
test('permission loss removes actionable fee guidance',async()=>{
  const r=await mock(last({mode:2,can_exit:false})).read();
  assert.equal(r.items[0].nextActor,'operator');
  assert.equal(r.items[0].guidance.method,undefined);
  assert.equal(r.items[0].guidance.alternative,undefined);
});
test('exact u64 totals survive conversion without rounding',async()=>{
  const max=(1n<<64n)-1n;
  const q=mock(page([item(3,5,true,leg(1,max,17n))],max));
  const r=await q.read();
  assert.deepEqual([r.token0TotalAmount,r.assets[0].netIfPaid],[max,max-17n]);
});

test('even a matching total needs the empty tail and the same revision',async()=>{
  const front=page([item(34,5,true,leg(7,40n,2n),2n)],40n,0n,{examined:32,next:[1n,0n,0n]});
  const end=page([],40n,0n,{examined:1});
  const r=await mock(front,end).read();
  assert.deepEqual([r.items.length,r.pages,r.examined,r.token0TotalAmount],[1,2,33,40n]);
  end.some.records++;
  await assert.rejects(mock(front,end).read(),ActivityChanged);
});
test('failed transport on a later page never completes an earlier partial result',async()=>{
  let n=0;
  const q=withdrawalQueue({...feed,query:async()=>{
    if(n++===0) return blank();
    throw new Error('Ledger history temporarily unavailable');
  }});
  await assert.rejects(q.read(),/temporarily unavailable/);
  assert.equal(n,2);
});
test('invalidate immediately ends all waiting reviews, even with no response',async()=>{
  const q=mock(new Promise(()=>{}),new Promise(()=>{}));
  const reads=[q.read(),q.read()];
  q.invalidate();
  for(const p of reads) await assert.rejects(p,/disconnected/);
  assert.equal(q.calls.length,2);
});
