import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedOrder,checkedRecovery,recoveryRequest,recoveryResult,winnerTicket} from './recovery.mjs';
import {claim,pending,acknowledge,orderBinding,claimClosure,finishOrder} from './consent.mjs';

const user='Alice',principal='alice-id',exchange='venue-id';
const current={user,principal,exchange,book:{asset:1}};
const order={type:'order',user,key:'18446744073709551615',token:1,amount:'100000000',price:'1000000000',
  kind:0,side:0,deadline:'0'};
const close={type:'closeUnusedOrder',key:order.key,user,principal,exchange,order,generation:'g1'};
const query={type:'orderRecovery',user,principal,exchange,order};
const absent={code:0,state:0,key:order.key,asset:1,amount:order.amount,price:order.price,kind:0,side:0,
  deadline_ns:'0',revision:'256',order:null};
const sealed={...absent,state:1,revision:'257'};
const live={id:'257',route_peer:'0',key:order.key,side:0,kind:0,status:1,amount:order.amount,
  remaining:order.amount,filled:'0',price:order.price,fee:'0',gross:'0',held:'10010000',
  created_ns:'1900000000000000000',deadline_ns:'0'};
const accepted={...absent,state:2,revision:'257',order:live};
const slot='icrc-desk.abc.Alice',ok=()=>true;
class Store extends Map{
  getItem(key){return this.get(key)??null;}
  setItem(key,value){this.set(key,String(value));}
  removeItem(key){this.delete(key);}
}
function start(){
  for(const name of ['localStorage','sessionStorage'])
    Object.defineProperty(globalThis,name,{value:new Store(),configurable:true});
}
test('missing order recovery keeps every original term and distinguishes a refusal from closure',()=>{
  const read=recoveryRequest(order,current);
  const write={...read,type:'closeUnusedOrder',confirm:true};
  const reply=receipt=>({market:1,principal,exchange,receipt});
  assert.deepEqual(read,query);
  assert.deepEqual(recoveryRequest(close,current),query);
  for(const r of [sealed,accepted]){
    assert.deepEqual(recoveryResult(reply(r),read),r);
    assert.deepEqual(recoveryResult(reply(r),write),r);
  }
  assert.equal(recoveryResult(reply(absent),read).state,0);
  assert.throws(()=>recoveryResult(reply(absent),write));
  for(const code of [1,5,7,8,10,251]){
    assert.equal(recoveryResult(reply({...absent,code}),write).code,code);
    assert.throws(()=>recoveryResult(reply({...sealed,code}),write));
  }
  for(const patch of [{market:4},{principal:'bob'},{exchange:'elsewhere'}])
    assert.throws(()=>recoveryResult({...reply(sealed),...patch},read));
  for(const patch of [{asset:2},{side:1},{kind:1},{amount:'1'},{price:'1'},{deadline_ns:'1'},
    {key:'1'},{revision:'0'},{state:3},{order:live},{extra:true},{state:2}]){
    assert.throws(()=>checkedRecovery({...sealed,...patch},order));
  }
});
test('recovery enforces canonical keys and amounts through the full native precision of every market',()=>{
  for(const [token,decimals] of [[1,8],[2,18],[3,8],[4,9]]){
    const amount=String(10n**BigInt(decimals)),item={...order,token,amount};
    const r={...accepted,asset:token,amount,order:{...live,amount,remaining:amount}};
    assert.equal(checkedRecovery(r,item),r);
  }
  const large={...order,token:2,amount:'1000000000000000000000000000',price:'100000000000000000000'};
  assert.equal(checkedOrder(large),large);
  for(const patch of [{type:'swap'},{token:0},{key:'0'},{key:'18446744073709551616'},
    {extra:'other'},{kind:5},{price:'00'},{deadline:'-1'},{amount:'0'},{amount:100},{side:'1'}]){
    assert.throws(()=>checkedOrder({...order,...patch}));
  }
});
test('the winning order may fill or expire during refresh without changing its permanent identity',()=>{
  const filled={...live,status:2,filled:order.amount,remaining:'0',held:'0',gross:'10000000',fee:'5000'};
  const partial={...live,filled:'50000000',remaining:'50000000',held:'5005000',gross:'5000000',fee:'2500'};
  const expired={...partial,status:4};
  const closed={...expired,held:'0'};
  assert.equal(winnerTicket(live,partial,order),partial);
  assert.equal(winnerTicket(partial,filled,order),filled);
  assert.equal(winnerTicket(expired,closed,order),closed);
  for(const [old,next] of [[partial,live],[filled,partial],[expired,partial],[closed,expired],[live,null]])
    assert.throws(()=>winnerTicket(old,next,order));
  for(const patch of [{route_peer:'1'},{key:'4'},{id:'4'},{created_ns:'1'},{held:'1'},{filled:'1'},
    {fee:'10001'},{amount:'1'},{price:'4'},{status:5},{gross:'10000001'}])
    assert.throws(()=>winnerTicket(live,{...filled,...patch},order));
});
test('impossible sell proceeds, forbidden partial FOKs and an empty live bid cannot resolve a missing reply',()=>{
  const sale={...order,side:1};
  const t={...live,side:1,status:2,filled:order.amount,remaining:'0',gross:'10000000',fee:'10000',held:'0'};
  const r={...accepted,side:1,order:t};
  assert.equal(checkedRecovery(r,sale),r);
  assert.throws(()=>checkedRecovery({...r,order:{...t,gross:'100',fee:'0'}},sale));
  assert.throws(()=>checkedRecovery({...accepted,kind:2,order:{...live,kind:2}},{...order,kind:2}));
  assert.throws(()=>checkedRecovery({...accepted,order:{...live,held:'0'}},order));
  for(const kind of [2,3]){
    const killed={...accepted,kind,order:{...live,kind,status:5,held:'0'}};
    assert.equal(checkedRecovery(killed,{...order,kind}),killed);
  }
});
test('immediate owner receipts cap fee rounding at 127 counterparty fills',()=>{
  for(const kind of [1,2])for(const side of [0,1]){
    const item={...order,kind,side,price:'12687300'};
    const ticket={...live,kind,side,status:2,filled:order.amount,remaining:'0',held:'0',
      price:item.price,gross:'126873',fee:'0'};
    const row={...accepted,kind,side,price:item.price,order:ticket};
    assert.equal(checkedRecovery(row,item),row);
    const higher={...item,price:'12687400'};
    assert.throws(()=>checkedRecovery({...row,price:higher.price,
      order:{...ticket,price:higher.price,gross:'126874'}},higher));
  }
});
test('two closing reviews admit one write and a late acknowledgement cannot clear a newer generation',async()=>{
  start();
  assert.ok(await claim(slot,order,ok,current));
  assert.deepEqual(pending(slot,user),order);
  const options=[close,{...close,generation:'g2'}];
  const outcomes=await Promise.allSettled(options.map(c=>claimClosure(slot,order,c,current,ok)));
  assert.equal(outcomes.filter(o=>o.value===true).length,1);
  const marker=pending(slot,user);
  assert.deepEqual(orderBinding(slot,marker,current),query);
  await assert.rejects(finishOrder(slot,order,current));
  await acknowledge(slot,user,order.key);
  assert.deepEqual(pending(slot,user),marker);
  assert.equal(await claim(slot,{...order,key:'3'},ok,current),false);
  const next={...close,generation:'g3'};
  assert.ok(await claimClosure(slot,marker,next,current,ok));
  await assert.rejects(finishOrder(slot,marker,current));
  assert.deepEqual(pending(slot,user),next);
  await finishOrder(slot,next,current);
  assert.equal(pending(slot,user),null);
  assert.equal(localStorage.size,0);
  assert.ok(await claim(slot,{type:'withdraw',user,key:'123'},ok));
});
test('changed recovery terms or identities never replace the pending order, including across restart',async()=>{
  start();
  assert.ok(await claim(slot,order,ok,current));
  for(const change of [{principal:'bo-id'},{exchange:'other'},{book:{asset:4}},{user:'Bo'}])
    await assert.rejects(claimClosure(slot,order,close,{...current,...change},ok));
  assert.equal(await claimClosure(slot,order,close,current,()=>false),false);
  assert.equal(await claimClosure(slot,order,{...close,order:{...order,price:'1000000010'}},current,ok),false);
  assert.deepEqual(pending(slot,user),order);
  assert.ok(await claimClosure(slot,order,close,current,ok));
  sessionStorage.clear();
  assert.deepEqual(orderBinding(slot,pending(slot,user),current),query);
  for(const patch of [{principal:'bo'},{exchange:'other'},{order:{...order,kind:1}},{key:'2'}]){
    const changed={...close,...patch};
    localStorage.setItem(slot,JSON.stringify(changed));
    assert.throws(()=>orderBinding(slot,changed,current));
    await assert.rejects(finishOrder(slot,close,current));
  }
});
test('legacy orders retain their terms and storage errors cannot consume a recovery review',async()=>{
  start();
  localStorage.setItem(slot,JSON.stringify(order));
  assert.deepEqual(orderBinding(slot,order,current),query);
  localStorage.setItem=()=>{throw Error('Storage unavailable');};
  await assert.rejects(claimClosure(slot,order,close,current,ok),/Storage/);
  assert.deepEqual(pending(slot,user),order);
  delete localStorage.setItem;
  assert.ok(await claimClosure(slot,order,close,current,ok));
  assert.deepEqual(orderBinding(slot,close,current),query);
  await finishOrder(slot,close,current);
  assert.equal(pending(slot,user),null);
});
