import test from 'node:test';
import assert from 'node:assert/strict';
import {alice,bo,identity} from './ledgers.mjs';
import {orderRecoveryGateway,route} from './desk.mjs';

const exchange=identity(42).toText(), key=18_446_744_073_709_551_615n;
const order={type:'order',user:'Alice',key:String(key),token:1,amount:'100000000',
  price:'1000000000',side:0,kind:0,deadline:'0'};
const read={type:'orderRecovery',user:'Alice',principal:alice.toText(),exchange,order};
const confirm={...read,type:'closeUnusedOrder',confirm:true};
const terms=[1,key,0,100_000_000n,1_000_000_000n,0,0n];
const absent={code:0,state:0,asset:1,key,side:0,amount:terms[3],price:terms[4],
  kind:0,deadline_ns:0n,revision:256n,order:null};
const sealed={...absent,state:1,revision:257n};
const ticket={id:257n,key,side:0,kind:0,status:1,amount:terms[3],price:terms[4],filled:0n,
  remaining:terms[3],held:10_010_000n,gross:0n,fee:0n,route_peer:0n,created_ns:42n,deadline_ns:0n};
const accepted={...absent,state:2,revision:257n,order:{some:ticket}};
const market=1, origin='http://127.0.0.1:4174';

function harness({enabled=true,records=new Map()}={}){
  const calls=[];
  let visible=absent, submit=()=>sealed;
  const api=async(who,method,...args)=>{
    calls.push({who:who.toText(),method,args});
    if(method==='order_recovery')return visible;
    assert.equal(method,'close_unused_order');
    return submit();
  };
  const run=orderRecoveryGateway({enabled,api,records,exchange});
  const desk={session:'local',orderRecovery:enabled,run};
  const post=item=>route(desk,origin,{method:'POST',url:'/api',
    headers:{origin,'content-type':'application/json','x-desk-session':'local'},body:JSON.stringify(item)});
  return {run,post,desk,calls,records,setVisible:r=>{visible=r;},onClose:f=>{submit=f;}};
}

test('order recovery requires an exact owner review and single confirmation even at gateway capacity',async()=>{
  const records=new Map(Array.from({length:512},(_,n)=>['Bo/'+n,{}]));
  const h=harness({records});
  assert.equal((await h.post(confirm)).status,400);
  assert.deepEqual(await h.run(read),{principal:read.principal,exchange,market,receipt:absent});
  assert.equal((await h.post({...confirm,confirm:false})).status,400);
  assert.equal((await h.post({...confirm,order:{...order,amount:'99999999'}})).status,400);
  assert.equal((await h.post(confirm)).status,400);
  assert.equal(h.calls.length,1);
  const review=await h.post(read);
  assert.equal(review.status,200);
  assert.equal(JSON.parse(review.body).receipt.key,order.key);
  const result=await h.post(confirm);
  assert.equal(result.status,200);
  assert.deepEqual(JSON.parse(result.body).receipt,{...sealed,key:order.key,amount:order.amount,
    price:order.price,deadline_ns:'0',revision:'257'});
  assert.equal((await h.post(confirm)).status,400);
  assert.deepEqual(h.calls,['order_recovery','order_recovery','close_unused_order'].map(method=>
    ({who:alice.toText(),method,args:terms})));
  assert.equal(records.size,512);
});

test('a lost closure reply leaves the placement unknown until a fresh owner read proves the seal',async()=>{
  const entry={user:'Alice',item:order,stage:'unknown'};
  const h=harness({records:new Map([['Alice/'+key,entry]])});
  h.onClose(()=>{h.setVisible(sealed);throw Error('delivery uncertain');});
  await h.run(read);
  await assert.rejects(h.run(confirm),/delivery uncertain/);
  assert.equal((await h.post(confirm)).status,400);
  assert.deepEqual((await h.run(read)).receipt,sealed);
  assert.equal((await h.post(confirm)).status,400);
  assert.deepEqual(entry,{user:'Alice',item:order,stage:'unknown'});
  assert.deepEqual(h.calls.map(x=>x.method),['order_recovery','close_unused_order','order_recovery']);
});

test('a winning bid returns the original ticket without cancellation or replay',async()=>{
  const h=harness();
  await h.run(read);
  h.onClose(()=>accepted);
  assert.deepEqual((await h.run(confirm)).receipt,{...accepted,order:ticket});
  h.setVisible(accepted);
  assert.deepEqual((await h.run(read)).receipt.order,ticket);
  assert.equal((await h.post(confirm)).status,400);
  assert.deepEqual(h.calls.map(x=>x.method),['order_recovery','close_unused_order','order_recovery']);
  assert.equal(h.records.size,0);
});

test('a same-key review in a second account cannot authorize the other account',async()=>{
  const h=harness();
  const other={...read,user:'Bo',principal:bo.toText(),order:{...order,user:'Bo'}};
  const closeOther={...other,type:'closeUnusedOrder',confirm:true};
  await h.run(read);
  assert.equal((await h.post(closeOther)).status,400);
  await h.run(other);
  assert.equal((await h.run(confirm)).principal,alice.toText());
  assert.equal((await h.run(closeOther)).principal,bo.toText());
  assert.deepEqual(h.calls.map(x=>x.who),[alice,bo,alice,bo].map(p=>p.toText()));
});

test('order recovery binds session, owner and original key terms before any canister call',async()=>{
  const id='Alice/'+key, h=harness({records:new Map([[id,{user:'Alice',item:order}]])});
  for(const item of [{...read,principal:bo.toText()},{...read,user:'Bo',principal:bo.toText()},
    {...read,exchange:bo.toText()},{...read,confirm:true},{...read,order:{...order,type:'cancel'}},
    {...read,order:{...order,key:'01'}},{...read,order:{...order,key:String(key+1n)}},
    {...read,order:{...order,amount:1}},{...read,order:{...order,price:'0'}},
    ...Object.entries({token:2,side:1,kind:1,price:'999999999',amount:'99999999',deadline:'10'})
      .map(([k,v])=>({...read,order:{...order,[k]:v}}))])
    assert.equal((await h.post(item)).status,400);
  h.records.set(id,{user:'Alice',item:{...order,type:'stage'}});
  assert.equal((await h.post(read)).status,400);
  assert.equal((await route(h.desk,origin,{method:'POST',url:'/api',headers:{origin,'x-desk-session':'other'},
    body:JSON.stringify(read)})).status,409);
  assert.deepEqual(h.calls,[]);
});

test('old desk images expose no closure capability and send no unsupported methods',async()=>{
  for(const enabled of [false,true]){
    const h=harness({enabled});
    const info=await route(h.desk,origin,{method:'GET',url:'/session',headers:{}});
    assert.deepEqual(JSON.parse(info.body),enabled?{session:'local',orderRecovery:true}:{session:'local'});
    if(!enabled){
      for(const item of [read,confirm])assert.equal((await h.post(item)).status,400);
      assert.deepEqual(h.calls,[]);
    }
  }
});

test('conflicts, missing decisions and malformed tickets grant no authority to close or clear',async()=>{
  const h=harness();
  const conflict={...absent,code:10};
  h.setVisible(conflict);
  assert.deepEqual((await h.run(read)).receipt,conflict);
  assert.equal((await h.post(confirm)).status,400);
  for(const bad of [{...sealed,price:terms[4]+1n},{...sealed,key:order.key},{...sealed,code:7},
    {...sealed,order:{some:ticket}},{...accepted,order:null},{...accepted,order:ticket},
    {...accepted,order:{some:{...ticket,amount:1n}}}]){
    h.setVisible(absent);
    await h.run(read);
    h.setVisible(bad);
    await assert.rejects(h.run(read));
    assert.equal((await h.post(confirm)).status,400);
  }
  h.setVisible(absent);
  await h.run(read);
  h.onClose(()=>absent);
  await assert.rejects(h.run(confirm));
  assert.equal((await h.post(confirm)).status,400);
});
