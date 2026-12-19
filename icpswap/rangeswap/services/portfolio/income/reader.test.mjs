// Encode and decode both ends with the actual V5 and C14 bindings. The
// independently supplied responses below are fixtures, not a local IC.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as registryWire from '../../../target/reg14-strict/final/build/registry.wire.ts';
import * as poolWire from '../../../target/candidate14/rangeswap.wire.ts';
import {createIncomeReader,IncomeError} from './reader.mjs';

const id = n => Uint8Array.of(n,1);
const owner = id(7), creation = 21n, registry = id(9), pool = id(8);
const pair = {ledger0:id(11),ledger1:id(12)};
const hash = [...Buffer.from('ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369','hex')];
const growth = [0n,0n,0n,0n];
const position = n => ({
  id:n,lower:-60,upper:60,liquidity:[1_000_000n,0n],principal0:2995n,principal1:2995n,
  income0:n%5n,income1:n%7n,last0:growth,last1:growth,
});
function fixture(count=34,edit=()=>{},phase=3) {
  const calls = [], retired = phase === 5;
  const ids = (after,limit) => {
    const start = Number((after+1n)/2n);
    return Array.from({length:Math.min(count-start,limit)},(_,i)=>BigInt(2*(start+i)+1));
  };
  function result(name,args) {
    switch (name) {
      case 'growth_capacity': return {
        pool_limit:128,records:99n,row_limit:800,ordinary_limit:400,owner_limit:500,
        rights_limit:400,exit_limit:400,owners:2,rights:0,ordinary_remaining:399,exit_attempts:8,
      };
      case 'pool_by_creation':
        assert.deepEqual(args,[creation]);
        return {some:{...pair,creation,phase,id:pool,hash,creator:id(5),tier:3000,spacing:60}};
      case 'metadata':return {...pair,records:80n,fee0:2n,fee1:3n,mode:1,tick:0,sqrt:[0n,1n<<32n,0n],
        growth0:growth,growth1:growth,inventory0:100_000_000n,inventory1:100_000_000n};
      case 'pool_terms':return {registry,creator:id(5),creation,retired,fee_ppm:3000,spacing:60,
        active:[1n,0n],orders:true,receiver:id(3),epoch:1n,role:0,can_deposit:false,can_exit:true,
        protocol0:0n,protocol1:0n,next_request:4n,remaining:9999n};
      case 'position_page':
        assert.equal(args[0],true);
        assert.equal(args[2],32);
        return {total:count,rows:ids(args[1],args[2]).map(position)};
      case 'positions':
        assert.deepEqual(args[0],owner);
        return ids(args[1],args[2]);
      case 'batch_income': {
        const rows=args[0].map(n=>({id:n,amount0:n%5n,amount1:n%7n}));
        return {code:0,total0:rows.reduce((a,r)=>a+r.amount0,0n),
          total1:rows.reduce((a,r)=>a+r.amount1,0n),rows};
      }
      case 'owner_activity':
        assert.deepEqual(args,[[0n,0n,0n],1,true]);
        return {some:{...pair,owner,pool,registry,creation,records:80n,retired,
          mode:1,can_exit:true,paused:false,pending_funding:0,examined:0,next:[],rows:[],
          balances:{available0:42n,available1:9n,reserved0:3n,reserved1:2n,high:0n}}};
      default: assert.fail(name);
    }
  }
  const opts = {registry:new Uint8Array(registry),registryWire,poolWire,async query(peer,name,request) {
    const directory = ['growth_capacity','pool_by_creation'].includes(name);
    assert.deepEqual(peer,directory?registry:pool);
    const m = (directory?registryWire:poolWire)[name];
    assert.equal(m.mode,'query');
    const args = m.decodeRequest(request);
    calls.push(name);
    const v = structuredClone(result(name,args));
    await edit(name,v,calls,args);
    return m.encodeResponse(v);
  }};
  return {reader:createIncomeReader(opts),calls,opts};
}

test('sparse multi-page owner, hidden retired pool and separate fees by asset',async()=>{
  for (const [phase,expected] of [[3,'active'],[4,'retiring'],[5,'retired']]) {
    const {reader,calls,opts} = fixture(34,undefined,phase);
    const who = new Uint8Array(owner), progress = [];
    const scan = reader.scan(who,creation,{onProgress:x=>progress.push(x)});
    who.fill(0);
    opts.registry.fill(0);
    const v = await scan;
    assert.deepEqual(v.owner,owner);
    assert.deepEqual(v.registry,registry);
    assert.deepEqual(v.ledgers,[pair.ledger0,pair.ledger1]);
    assert.deepEqual(v.balances,{available:[42n,9n],reserved:[3n,2n],pendingFunding:0});
    assert.deepEqual(v.rows.map(r=>r.id),Array.from({length:34},(_,i)=>BigInt(2*i+1)));
    assert.deepEqual([v.phase,v.records,v.revision,v.canExit,v.paused],[expected,99n,80n,true,false]);
    assert.deepEqual(progress,[{examined:32,total:34},{examined:34,total:34}]);
    assert.equal(calls.length,14);
    assert.deepEqual(v.principal,[101830n,101830n]);
    assert.deepEqual(v.income,[66n,99n]);
    assert.equal(calls.at(-1),'growth_capacity');
  }
});
test('sealed caller and terminal lookahead at 0, 1, 32, 63, 64 and 10,000 positions',async()=>{
  for (const n of [0,1,32,63,64,10000]) {
    const {reader,calls} = fixture(n);
    const v = await reader.scan(owner,creation);
    assert.equal(v.rows.length,n);
    assert.equal(calls.filter(x=>x==='positions').length,1+Math.floor(n/32));
    assert.equal(calls.filter(x=>x==='batch_income').length,Math.ceil(n/32));
    assert.deepEqual(calls.slice(-2),['owner_activity','growth_capacity']);
  }
});

for (const [label,name,edit] of [
  ['registry changed','growth_capacity',v=>v.records++],
  ['missing generation','pool_by_creation',v=>v.some.creation++],
  ['different registry phase','pool_by_creation',v=>v.some.phase=5],
  ['pool changed on open','metadata',v=>v.records++],
  ['wrong ledger','metadata',v=>v.ledger1=id(15)],
  ['sparse page omitted ID','position_page',v=>v.rows.pop()],
  ['extra page element','position_page',v=>v.rows.push(position(69n))],
  ['changed total','position_page',v=>v.total++],
  ['wrong principal','position_page',v=>v.rows[0].principal0++],
  ['explicit owner mismatch','positions',v=>v[0]++],
  ['missing batch entry','batch_income',v=>v.rows.pop()],
  ['inaccurate total','batch_income',v=>v.total1++],
  ['calculation refused','batch_income',v=>v.code=1],
  ['ID order differs','batch_income',v=>v.rows.reverse()],
  ['income switched but totals agree','batch_income',v=>{
    [v.rows[1].amount0,v.rows[0].amount0]=[v.rows[0].amount0,v.rows[1].amount0];
  }],
  ['page interrupted','position_page',()=>{throw Error('interrupted');}],
]) test('discard the full scan on second read with '+label,async()=>{
  let n=0;
  const {reader} = fixture(34,(key,v)=>{if (key===name && ++n===2) edit(v);});
  await assert.rejects(reader.scan(owner,creation),IncomeError);
  assert.equal(n,2);
});
for (const [key,value] of Object.entries({
  owner:id(10),pool:id(17),registry:id(4),creation:39n,ledger0:id(3),ledger1:id(2),
  mode:2,retired:true,examined:1,next:[0n,0n,1n],records:81n,
})) test('empty owner requires a matching final '+key,async()=>{
  const {reader} = fixture(0,(name,v)=>{if(name==='owner_activity') v.some[key]=value;});
  await assert.rejects(reader.scan(owner,creation),{code:key==='owner'?'identity':'changed'});
});
test('wrong module never receives a pool query',async()=>{
  const {reader,calls} = fixture(0,(name,v)=>{if(name==='pool_by_creation') v.some.hash[31]^=1;});
  await assert.rejects(reader.scan(owner,creation),{code:'generation'});
  assert.deepEqual(calls,['growth_capacity','pool_by_creation']);
});
test('wrong account and generation do not start a scan',async()=>{
  const {reader,calls} = fixture();
  for (const raw of [null,Uint8Array.of(4),new Uint8Array(),new Uint8Array(30)]) {
    await assert.rejects(reader.scan(raw,creation),{code:'identity'});
  }
  for (const number of [0n,1n<<64n,3]) await assert.rejects(reader.scan(owner,number),{code:'generation'});
  assert.deepEqual(calls,[]);
});
test('update bindings are refused before invocation',async()=>{
  const {opts,calls} = fixture();
  const wire={...poolWire,position_page:{...poolWire.position_page,mode:'update'}};
  await assert.rejects(createIncomeReader({...opts,poolWire:wire}).scan(owner,creation),{code:'interface'});
  assert.ok(!calls.includes('position_page'));
});
test('detect a truncated exact multiple even when both 32-row pages agree',async()=>{
  const {reader} = fixture(65,(name,v)=>{if(name==='position_page')v.total=64;});
  await assert.rejects(reader.scan(owner,creation),{code:'changed'});
});
test('identical duplicate across two sources cannot replay a page boundary',async()=>{
  const {reader} = fixture(34,(name,v,calls,args)=>{
    if(args[1]!==63n) return;
    if(name==='position_page') v.rows[0]=position(63n);
    if(name==='positions') v[0]=63n;
  });
  await assert.rejects(reader.scan(owner,creation),{code:'changed'});
});
test('stop on logout after progress with no partial result',async()=>{
  const {reader,calls} = fixture(34);
  await assert.rejects(reader.scan(owner,creation,{onProgress:()=>reader.cancel()}),{code:'cancelled'});
  assert.equal(calls.at(-1),'batch_income');
});
test('replacement cancels a hung final read and a late response cannot publish',async()=>{
  const waiting = Promise.withResolvers(), resumed = Promise.withResolvers();
  let n=0;
  const {reader} = fixture(0,async name=>{
    if(name==='growth_capacity' && ++n===2) { waiting.resolve(); await resumed.promise; }
  });
  const first = reader.scan(owner,creation);
  await waiting.promise;
  const other = reader.scan(owner,creation);
  await assert.rejects(first,{code:'cancelled'});
  resumed.resolve();
  assert.deepEqual((await other).rows,[]);
});
test('a policy pause preserves amounts for review without suggesting exit permission',async()=>{
  const {reader} = fixture(1,(name,v)=>{
    if(name==='metadata') v.mode=2;
    if(name==='owner_activity') Object.assign(v.some,{mode:2,paused:true,can_exit:false});
  });
  const v=await reader.scan(owner,creation);
  assert.deepEqual([v.canExit,v.paused,v.income],[false,true,[1n,1n]]);
});
