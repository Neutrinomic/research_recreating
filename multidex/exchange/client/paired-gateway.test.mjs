// Isolate gateway dispatch from the installed economic and browser scenarios.
import assert from 'node:assert/strict';
import test from 'node:test';
import {pairedGateway} from '../test/desk.mjs';
import {alice,bo} from '../test/ledgers.mjs';

const quote={type:'partialQuote',user:'Alice',source:2,target:3,requested:'123456789012345678',
  floor:'300000000000',cap:'1000000000',absolute:'17',full:'23',deadline:'9000012345678900012'};
const order={...quote,type:'partial',key:'9007199254740993',buyKey:'9007199254740995'};
const status={type:'partialStatus',user:'Alice',key:order.key};
const terms=[2,3,123456789012345678n,300000000000n,1000000000n,17n,23n,9000012345678900012n];
const sell=BigInt(order.key),buy=BigInt(order.buyKey);
const noReceipt=code=>({code,receipt:null});
const row=(sell_key,buy_key,source,target,requested,floor,cap,absolute,full,deadline_ns)=>({
  code:0,sell_key,buy_key,source,target,requested,floor,cap,absolute,full,deadline_ns,
  created_ns:deadline_ns-1n,status:5,reason:1,
});

function fixture(){
  const records=new Map(),calls=[],receipts=new Map();
  const state={records,calls,receipts};
  const api=async(who,method,...args)=>{
    calls.push([who,method,...args]);
    if(method==='partial_quote')return row(0n,0n,...args);
    if(method==='partial_status')return receipts.get(who)?.get(args[0])??{code:8};
    assert.equal(method,'partial_swap');
    const [source,target,key,peer,...rest]=args;
    if(state.refusal)return state.refusal;
    if(!receipts.has(who))receipts.set(who,new Map());
    receipts.get(who).set(key,row(key,peer,source,target,...rest));
    if(state.lost)throw Error('Reply lost after commit');
    return 0;
  };
  state.run=pairedGateway(api,records,()=>false);
  state.restart=()=>pairedGateway(api,new Map(),()=>false);
  return state;
}

test('a preview omits both keys and binds all caller and atomic-unit arguments',async()=>{
  const {run,calls,records}=fixture();
  const result=await run(quote);
  assert.deepEqual(result.receipt,row(0n,0n,...terms));
  assert.deepEqual(calls,[[alice,'partial_quote',...terms]]);
  assert.equal(records.size,0);
  for(const item of [{...quote,user:'Unregistered'},{...quote,key:'0'},{...quote,buyKey:'0'},
    {...quote,source:0},{...quote,target:2},{...quote,requested:1},{...quote,floor:'1e2'},
    {...quote,cap:String(1n<<128n)},{...quote,deadline:String(1n<<64n)},
    {...order,key:'0'},{...order,buyKey:'001'},{...order,buyKey:order.key},
    {...order,buyKey:String(1n<<64n)},{...status,target:3}])await assert.rejects(run(item));
  assert.equal(calls.length,1);
});

test('both keys stay pinned across a lost reply and lookup never resends',async()=>{
  const f=fixture();
  f.lost=true;
  await assert.rejects(f.run(order),/Reply lost/);
  assert.deepEqual(f.calls,[[alice,'partial_swap',2,3,sell,buy,...terms.slice(2)]]);
  const entry=f.records.get('Alice/'+order.key);
  assert.equal(entry,f.records.get('Alice/'+order.buyKey));
  assert.equal(entry.stage,'unknown');
  for(const change of [{source:1},{target:4},{requested:'8'},{floor:'1'},{cap:'2'},{absolute:'99'},
    {full:'100'},{deadline:'888'},{key:'17'},{buyKey:'19'},{key:order.buyKey,buyKey:order.key}])
    assert.deepEqual(await f.run({...order,...change}),noReceipt(10));
  assert.equal(f.calls.length,1);
  assert.deepEqual(await f.run({...status,key:order.buyKey}),noReceipt(8));
  assert.deepEqual(await f.run({...status,user:'Bo'}),noReceipt(8));
  const expected={code:0,receipt:row(sell,buy,...terms)};
  assert.deepEqual(await f.run(status),expected);
  assert.equal(entry.stage,'returned');
  assert.deepEqual(await f.run(order),expected);
  assert.deepEqual(await f.restart()(status),expected);
  assert.ok(f.calls.slice(1).every(([,method])=>method==='partial_status'));
  f.lost=false;
  await f.run({...order,user:'Bo'});
  assert.equal(f.calls.at(-1)[0],bo);
});

test('inconclusive and mismatched evidence cannot acknowledge an uncertain swap',async()=>{
  const f=fixture();
  f.refusal=16;
  assert.deepEqual(await f.run(order),noReceipt(16));
  assert.deepEqual(await f.run(status),noReceipt(8));
  const original=row(sell,buy,...terms);
  for(const change of [{buy_key:buy+1n},{sell_key:sell+1n},{requested:3n},{floor:2n},{cap:0n},
    {absolute:0n},{full:1n},{source:4},{target:4},{deadline_ns:1n},{created_ns:original.deadline_ns},
    {status:1},{status:2,reason:1}]){
    f.receipts.set(alice,new Map([[sell,{...original,...change}]]));
    assert.deepEqual(await f.run(status),noReceipt(16));
    assert.equal(f.records.get('Alice/'+order.key).stage,'unknown');
  }
  assert.equal(f.calls.filter(([,method])=>method==='partial_swap').length,1);
});

test('one accepted write is followed by one owner lookup even if the lookup fails',async()=>{
  const calls=[],records=new Map();
  const run=pairedGateway(async(who,method,...args)=>{
    assert.equal(who,alice);
    calls.push(method);
    if(method==='partial_swap')return 0;
    assert.deepEqual(args,[sell]);
    if(calls.length===2)throw Error('Missing receipt reply');
    return {...row(sell,buy,...terms),status:2,reason:0};
  },records,()=>false);
  await assert.rejects(run(order),/Missing receipt reply/);
  assert.equal(records.size,2);
  assert.equal((await run(order)).receipt.status,2);
  assert.deepEqual(calls,['partial_swap','partial_status','partial_status']);
});

test('a definitive refusal releases both keys without inventing a receipt',async()=>{
  const f=fixture();
  f.refusal=12;
  assert.deepEqual(await f.run(order),noReceipt(12));
  assert.equal(f.records.size,0);
  assert.deepEqual(await f.run(status),noReceipt(12));
  assert.deepEqual(await f.run({...status,user:'Bo'}),noReceipt(8));
  assert.deepEqual(await f.restart()(status),noReceipt(8));
  f.refusal=0;
  const changed={...order,deadline:String(terms.at(-1)+1n)};
  assert.equal((await f.run(changed)).receipt.deadline_ns,BigInt(changed.deadline));
  assert.equal(f.records.size,2);
});

test('either existing economic key or the reserved exit capacity blocks new admission',async()=>{
  for(const key of [order.key,order.buyKey]){
    const {records,run,calls}=fixture();
    records.set('Alice/'+key,{item:{type:'withdraw'}});
    assert.deepEqual(await run(order),noReceipt(10));
    assert.equal(calls.length,0);
    assert.equal(records.size,1);
  }
  const f=fixture();
  for(let i=0;i<447;i++)f.records.set('Bo/'+i,{});
  assert.deepEqual(await f.run(order),noReceipt(7));
  assert.equal(f.records.size,447);
  assert.equal(f.calls.length,0);
});
