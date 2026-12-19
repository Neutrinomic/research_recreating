import test from 'node:test';
import assert from 'node:assert/strict';
import {pending,claim,acknowledge,cancellations,claimCancel,acknowledgeCancel} from './consent.mjs';

class Records extends Map {
  getItem(key){return this.get(key)??null;}
  setItem(key,value){this.set(key,String(value));}
  removeItem(key){this.delete(key);}
}
const fixture=()=>{
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:new Records()});
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:new Records()});
};
const slot='local.Alice';
const pull={type:'deposit',key:'31',user:'Alice',amount:'20',token:0};
const order={type:'order',key:'32',user:'Alice',amount:'5',token:1};
const current=()=>true;

test('a concurrent review cannot replace the winning instruction in either order',async()=>{
  for(const [a,b] of [[pull,order],[order,pull]]){
    fixture();
    const flags=await Promise.all([claim(slot,a,current),claim(slot,b,current)]);
    assert.equal(flags.filter(Boolean).length,1);
    const winner=flags[0]?a:b;
    assert.deepEqual(pending(slot,'Alice'),winner);
    assert.deepEqual(pending(slot,'Bo'),{unreadable:true});
    const bob={...pull,user:'Bo'};
    assert.equal(await claim('local.Bo',bob,current),true);
    await acknowledge(slot,'Alice',winner.key);
    assert.equal(pending(slot,'Alice'),null);
    assert.deepEqual(pending('local.Bo','Bo'),bob);
  }
});
test('a late acknowledgment cannot clear a later key or another installation',async()=>{
  fixture();
  await claim(slot,pull,current);
  await acknowledge(slot,'Alice',pull.key);
  await claim(slot,order,current);
  await claim('other.Alice',pull,current);
  await acknowledge(slot,'Alice',pull.key);
  assert.deepEqual(pending(slot,'Alice'),order);
  assert.deepEqual(pending('other.Alice','Alice'),pull);
});
test('an expired review, unreadable slot or failed save grants no authority',async()=>{
  fixture();
  assert.equal(await claim(slot,order,()=>false),false);
  assert.equal(localStorage.size,0);
  localStorage.setItem(slot,'incomplete');
  assert.equal(await claim(slot,order,current),false);
  assert.equal(localStorage.getItem(slot),'incomplete');
  localStorage.clear();
  localStorage.setItem=()=>{throw Error('quota');};
  await assert.rejects(claim(slot,pull,current),/quota/);
  assert.equal(pending(slot,'Alice'),null);
});

test('a late staged placement or cancellation cannot clear a fresh cancellation on the same key',async()=>{
  fixture();
  const first={...order,type:'stageCancel',policy:'limit',generation:'first'};
  const later={...first,generation:'second'};
  assert.ok(await claim(slot,first,current));
  await acknowledge(slot,'Alice',order.key);
  assert.deepEqual(pending(slot,'Alice'),first);
  await acknowledge(slot,'Alice',order.key,first.generation);
  assert.ok(await claim(slot,later,current));
  await acknowledge(slot,'Alice',order.key,first.generation);
  assert.deepEqual(pending(slot,'Alice'),later);
  await acknowledge(slot,'Alice',order.key,later.generation);
  assert.equal(pending(slot,'Alice'),null);
});

const cancel={type:'cancel',key:'31',user:'Alice',token:4,generation:'g1'};
test('cancellation and funding with the same numeric key recover independently',async()=>{
  fixture();
  assert.ok(await claim(slot,pull,current));
  assert.ok(await claimCancel(slot,cancel,current));
  const other={...cancel,key:'32',generation:'g2'};
  assert.ok(await claimCancel(slot,other,current));
  assert.deepEqual(pending(slot,'Alice'),pull);
  assert.deepEqual(cancellations(slot,'Alice'),[cancel,other]);
  await acknowledgeCancel(slot,other);
  assert.deepEqual(pending(slot,'Alice'),pull);
  await acknowledge(slot,'Alice',pull.key);
  assert.deepEqual(pending(slot,'Alice'),cancel);
  assert.equal(await claim(slot,order,current),false);
  await acknowledgeCancel(slot,cancel);
  assert.equal(pending(slot,'Alice'),null);
});
test('a concurrent or stale cancellation review cannot displace a newer one',async()=>{
  fixture();
  const next={...cancel,generation:'g2'};
  const won=await Promise.all([cancel,next].map(item=>claimCancel(slot,item,current)));
  assert.equal(won.filter(Boolean).length,1);
  const marker=pending(slot,'Alice');
  const later={...cancel,generation:'g3'};
  assert.equal(await claimCancel(slot,later,current,'stale'),false);
  assert.equal(await claimCancel(slot,later,()=>false,marker.generation),false);
  assert.ok(await claimCancel(slot,later,current,marker.generation));
  await acknowledgeCancel(slot,marker);
  assert.deepEqual(pending(slot,'Alice'),later);
  await acknowledgeCancel(slot,later);
  assert.equal(await claimCancel(slot,next,current,marker.generation),false);
  assert.equal(pending(slot,'Alice'),null);
});
test('cancel records are scoped to installation and owner and fail closed on unreadable storage',async()=>{
  fixture();
  assert.ok(await claimCancel(slot,cancel,current));
  assert.ok(await claimCancel('other.Alice',cancel,current));
  assert.deepEqual(pending(slot,'Bo'),{unreadable:true});
  await acknowledgeCancel('other.Alice',cancel);
  assert.deepEqual(pending(slot,'Alice'),cancel);
  for(const record of ['[{}]','']){
    localStorage.setItem(slot+'.cancellations',record);
    assert.deepEqual(pending(slot,'Alice'),{unreadable:true});
    assert.equal(await claim(slot,order,current),false);
    await assert.rejects(claimCancel(slot,cancel,current));
  }
});

const released={...cancel,type:'cancelReleased',token:1,asset:1,side:0,policy:'limit',
  orderId:'18446744073709551615',principal:'alice-id',exchange:'local-desk',
  amount:'200000000',price:'10100000000',epoch:'1',deadline:'1900000015000000000',
  remaining:'100000000',held:'101101000'};

test('a released order ID, the same number as a separate key and an unresolved payment recover independently',async()=>{
  fixture();
  const payment={...pull,type:'withdraw'};
  const ordinary={...cancel,key:released.orderId,generation:'g2'};
  assert.ok(await claim(slot,payment,current));
  assert.ok(await claimCancel(slot,released,current));
  assert.ok(await claimCancel(slot,ordinary,current));
  assert.deepEqual(cancellations(slot,'Alice'),[released,ordinary]);
  assert.deepEqual(pending(slot,'Alice'),payment);
  await acknowledgeCancel(slot,ordinary);
  assert.deepEqual(cancellations(slot,'Alice'),[released]);
  assert.deepEqual(pending(slot,'Alice'),payment);
  await acknowledge(slot,'Alice',payment.key);
  assert.deepEqual(pending(slot,'Alice'),released);
  assert.equal(await claim(slot,order,current),false);
  await acknowledgeCancel(slot,released);
  assert.equal(pending(slot,'Alice'),null);
});

test('an ID cancellation retry keeps its target and rejects stale reviews after another fill',async()=>{
  fixture();
  assert.ok(await claimCancel(slot,released,current));
  const next={...released,remaining:'50000000',held:'50550500',generation:'g2'};
  for(const changed of [cancel,{...released,orderId:'1'},{...released,principal:'bo-id'},
    {...released,exchange:'other'},{...released,price:'1'},{...released,side:1}]){
    assert.equal(await claimCancel(slot,{...changed,generation:'g2'},current,'g1'),false);
    await acknowledgeCancel(slot,changed);
    assert.deepEqual(pending(slot,'Alice'),released);
  }
  assert.equal(await claimCancel(slot,{...next,key:'33'},current),false);
  const races=await Promise.all([next,{...next,generation:'g3'}].map(item=>
    claimCancel(slot,{...item,previous:'g1'},current,'g1')));
  assert.equal(races.filter(Boolean).length,1);
  const winner=races[0]?next:{...next,generation:'g3'};
  await acknowledgeCancel(slot,released);
  assert.deepEqual(pending(slot,'Alice'),winner);
  assert.equal(await claimCancel(slot,{...released,generation:'g4'},current,winner.generation),false);
  await acknowledgeCancel(slot,winner);
  assert.ok(await claimCancel(slot,cancel,current));
  assert.equal(await claimCancel(slot,next,current,cancel.generation),false);
  assert.deepEqual(pending(slot,'Alice'),cancel);
});

test('malformed released terms fail closed on both admission and recovery',async()=>{
  const tooBig64=String(1n<<64n),tooBig128=String(1n<<128n);
  for(const change of [{orderId:3},{orderId:'03'},{orderId:'0'},{orderId:tooBig64},
    {key:tooBig64},{amount:tooBig128},{price:'-1'},{held:'0'},{remaining:'200000001'},
    {deadline:tooBig64},{epoch:'0'},{side:'0'},{asset:2},{policy:'fok'},{principal:''},
    {exchange:' '},{type:'cancel'}]){
    fixture();
    const bad={...released,...change};
    assert.equal(await claimCancel(slot,bad,current),false);
    assert.equal(localStorage.size,0);
    localStorage.setItem(slot+'.cancellations',JSON.stringify([bad]));
    assert.deepEqual(pending(slot,'Alice'),{unreadable:true});
    assert.equal(await claim(slot,order,current),false);
  }
});

test('stall cancellation markers retain both price limits across reload and retry',async()=>{
  fixture();
  const marker={...released,stall:true,effective:'9996000000',held:'100059960'};
  assert.ok(await claimCancel(slot,marker,current));
  sessionStorage.clear();
  assert.deepEqual(pending(slot,'Alice'),marker);
  for(const changed of [{effective:'9996000001'},{effective:undefined},{effective:'10100000001'},
    {stall:undefined,effective:undefined},{stall:'true'},{stall:false}]){
    const trial={...marker,...changed};
    assert.equal(await claimCancel(slot,{...trial,generation:'g2'},current,'g1'),false);
    await acknowledgeCancel(slot,trial);
    assert.deepEqual(pending(slot,'Alice'),marker);
  }
  const smaller={...marker,generation:'g2',held:'50029980',remaining:'50000000'};
  assert.ok(await claimCancel(slot,smaller,current,'g1'));
  await acknowledgeCancel(slot,marker);
  assert.deepEqual(pending(slot,'Alice'),smaller);
  await acknowledgeCancel(slot,smaller);
  assert.equal(pending(slot,'Alice'),null);
});
