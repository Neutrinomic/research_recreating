import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serialize,deserialize} from 'node:v8';
import {createCatalogReader, CatalogReadError, compareCatalogKeys} from './reader.mjs';

const key=(...values)=>Uint8Array.from(values);
const who=key(7,1),other=key(8,1),target=key(80,1);
const hex=p=>Buffer.from(p).toString('hex');
const orderedKeys=[key(249),key(255),...Array.from({length:126},(_,i)=>key(0,i))];
const PAGE='owner_pools_page',ALL='get_user_pools';
const bindings=()=>Object.fromEntries([PAGE,ALL].map(methodName=>[methodName,
  {methodName,mode:'query',encodeRequest:serialize,decodeResponse:deserialize}]));
const some=value=>({some:value});
const failure=code=>error=>error instanceof CatalogReadError && error.code===code && !!error.message;

function fixture({directory=orderedKeys,visible=()=>true,mutate,catalog=target,...options}={}) {
  const calls=[];
  const query=async (id,method,raw)=>{
    assert.deepEqual(id,target);
    const [owner,after,limit]=deserialize(raw);
    assert.deepEqual(owner,who);
    const call={method,owner,after,limit};
    calls.push(call);
    let response;
    if (method===PAGE) {
      const cursor=after?.some;
      const start=cursor?directory.findIndex(k=>hex(k)===hex(cursor))+1:0;
      if(cursor) assert.ok(start>0);
      const slice=directory.slice(start,start+limit);
      response=some({owner,pools:slice.filter(visible),examined:slice.length,
        next:start+limit<directory.length?some(slice.at(-1)):null});
    } else {
      assert.equal(method,ALL);
      response=directory.filter(visible);
    }
    return serialize(mutate?await mutate(response,call,calls):response);
  };
  return {calls,reader:createCatalogReader({catalog,catalogWire:bindings(),query,...options})};
}

test('Rust ic_principal 0.1.5 and JS agree on all lengths and byte boundaries',()=>{
  const keys=[key(255),key(0,0),key(1),key(1,0),key(0),key(1,1)];
  for(let n=1;n<=29;n++) for(let i=0;i<16;i++) {
    const k=Uint8Array.from({length:n},(_,j)=>(i*31+n*17+j*71)%256);
    if(!(n===1 && k[0]===4)) keys.push(k);
  }
  const cwd=fileURLToPath(new URL('.',import.meta.url));
  const output=execFileSync('rustup',['run','stable','cargo','run','--locked','--offline','--quiet',
      '--manifest-path','order/Cargo.toml'],{cwd,encoding:'utf8',input:keys.map(p=>p.join(',')).join('\n'),
      env:{...process.env,CARGO_TARGET_DIR:cwd+'target/order'}});
  const native=output.trim().split('\n');
  assert.deepEqual([...keys].sort(compareCatalogKeys).map(hex),native);
  assert.ok(compareCatalogKeys(key(255),key(0,0))<0);
  assert.notDeepEqual([...keys].sort(Buffer.compare).map(hex),native);
});

test('every page size traverses all physical entries, including hidden prefixes and tails',async()=>{
  for (let limit=1;limit<=64;limit++) {
    const visible=p=>p.length>1 && p[1]>=62 && p[1]%2===0;
    const {calls,reader}=fixture({visible});
    const result=await reader.ownerPools(who,{limit});
    assert.equal(result.examined,128);
    assert.equal(result.pages,Math.ceil(128/limit));
    assert.deepEqual(result.pools,orderedKeys.filter(visible));
    assert.equal(calls.length,result.pages+1);
    assert.equal(calls.at(-1).method,ALL);
    for(let i=0;i<result.pages;i++)
      assert.deepEqual(calls[i].after,i?some(orderedKeys[i*limit-1]):null);
  }
});

test('empty catalogs and fully hidden directories remain distinct from failed reads',async()=>{
  for(const size of [0,1,63,64,65,127,128]) {
    const {reader,calls}=fixture({directory:orderedKeys.slice(0,size),visible:()=>false});
    const result=await reader.ownerPools(who);
    assert.deepEqual([result.examined,result.pools,result.authoritative],[size,[],false]);
    assert.match(result.guidance,/registry/);
    assert.equal(calls.length,Math.max(1,Math.ceil(size/64))+1);
  }
  for(const [mutate,code] of [[()=>null,'refused'],[()=>{throw Error('offline');},'offline']])
    await assert.rejects(fixture({mutate}).reader.ownerPools(who),failure(code));
});

test('a full visible directory keeps order and returned keys cannot rewrite the observation',async()=>{
  const {reader,calls}=fixture();
  const result=await reader.ownerPools(who);
  assert.deepEqual(result.pools,orderedKeys);
  assert.equal(calls.length,3);
  assert.equal(result.source,'catalog');
  for(const p of [result.owner,result.catalog,...result.pools])p.fill(0);
  assert.deepEqual(result.owner,who);
  assert.deepEqual(result.catalog,target);
  assert.deepEqual(result.pools,orderedKeys);
});

test('detect cross-owner pages and stale final results, including the empty owner list',async()=>{
  const alter=(method,f)=>fixture({mutate:(r,c)=>c.method===method?f(r):r}).reader.ownerPools(who);
  await assert.rejects(alter(PAGE,r=>some({...r.some,owner:other})),failure('session'));
  for(const replace of [r=>r.slice(1),r=>r.slice(0,-1),()=>[],r=>[key(1),...r.slice(1)]])
    await assert.rejects(alter(ALL,replace),failure('changed'));
  await assert.rejects(alter(ALL,r=>r.reverse()),failure('invalid'));
  await assert.rejects(alter(ALL,r=>[...r,r[0]]),failure('invalid'));
  const viewer=fixture({visible:()=>false,mutate:(r,c)=>c.method===ALL?[key(9)]:r});
  await assert.rejects(viewer.reader.ownerPools(who),failure('changed'));
});

test('reject invalid principal bytes, query bindings and limits before transport',async()=>{
  const {reader,calls}=fixture();
  for(const p of [null,[],key(),key(4),new Uint8Array(30),'aaaaa-aa']) {
    await assert.rejects(reader.ownerPools(p),failure('input'));
    assert.throws(()=>compareCatalogKeys(p,who),failure('input'));
  }
  for(const limit of [0,65,1.5,NaN,Infinity,'64',null])
    await assert.rejects(reader.ownerPools(who,{limit}),failure('input'));
  for(const replacement of [null,{mode:'update'},{...bindings()[PAGE],methodName:'follow'}]) {
    const wire=bindings();
    wire[PAGE]=replacement;
    assert.throws(()=>fixture({catalogWire:wire}),failure('setup'));
  }
  assert.equal(calls.length,0);
});

test('reject non-progressing cursors, hidden overrun, invalid counts and malformed terminal replies',async()=>{
  const bad=[
    [1,{examined:0}], [1,{examined:0.5}], [1,{examined:63}], [1,{examined:65}],
    [1,{pools:[key(4)]}], [1,{pools:[key(3),key(3)]}], [1,{pools:[key(5),key(2)]}],
    [1,{next:some(key(1))}],[1,{next:some(key(8,8))}],[1,{next:{}}],[1,{next:undefined}],
    [1,{pools:[key(0,70)]}], [2,{next:some(key(0,126))}],[2,{examined:0,pools:[]}],
    [2,{pools:[orderedKeys[63]]}],[2,{pools:[orderedKeys[0]]}],
  ];
  for(const [n,change] of bad) {
    const {reader}=fixture({mutate:(r,c,calls)=>calls.length===n?some({...r.some,...change}):r});
    await assert.rejects(reader.ownerPools(who),failure('invalid'));
  }
  const loop=fixture({visible:()=>false,mutate:(r,c,calls)=>calls.length===2?
    some({...r.some,next:c.after}):r});
  await assert.rejects(loop.reader.ownerPools(who,{limit:2}),failure('invalid'));
  assert.equal(loop.calls.length,2);
});

test('a session or account switch, even during the last read, discards every result',async()=>{
  for(const method of [PAGE,ALL]) {
    let account=who;
    const {reader}=fixture({currentOwner:()=>account,mutate:(r,c)=>{
      if(c.method===method) account=other;
      return r;
    }});
    await assert.rejects(reader.ownerPools(who),failure('session'));
  }
  const account=who.slice(),catalog=target.slice();
  for(const input of [account,catalog]) {
    const {reader}=fixture({catalog,mutate:r=>{input[0]++;return r;}});
    await assert.rejects(reader.ownerPools(account),failure('session'));
    input[0]--;
  }
});

test('hung responses are bounded and cancellation cannot publish partial lists',async()=>{
  const hang=()=>new Promise(()=>{});
  await assert.rejects(fixture({query:hang,timeoutMs:20}).reader.ownerPools(who),failure('timeout'));
  const {reader}=fixture({query:hang});
  const pending=reader.ownerPools(who);
  reader.invalidate();
  await assert.rejects(pending,failure('session'));
  const controller=new AbortController();
  const cancelled=reader.ownerPools(who,{signal:controller.signal});
  controller.abort();
  await assert.rejects(cancelled,failure('cancelled'));
});

test('reject undecodable replies and misconfigured session checks without leaking partial results',async()=>{
  for (const invalid of [false,null,1,'owner'])
    assert.throws(()=>fixture({currentOwner:invalid}),failure('setup'));
  const {reader,calls}=fixture();
  await assert.rejects(reader.ownerPools(who,{signal:{}}),failure('input'));
  assert.equal(calls.length,0);
  const broken=fixture({query:async()=>new Uint8Array()});
  await assert.rejects(broken.reader.ownerPools(who),failure('invalid'));
  const timed=fixture({mutate:(r,c)=>c.method===ALL?new Promise(()=>{}):r,timeoutMs:25});
  await assert.rejects(timed.reader.ownerPools(who),failure('timeout'));
  assert.deepEqual(timed.calls.map(c=>c.method),[PAGE,PAGE,ALL]);
});

test('one listing query returns visible keys without inferring scanned counts or ownership',async()=>{
  for (const n of [0,1,63,64,65,127,128]) {
    const keys=orderedKeys.slice(128-n);
    const {calls,reader}=fixture({visible:p=>keys.includes(p)});
    const view=await reader.listing(who);
    assert.deepEqual(calls,[{method:ALL,owner:who,after:undefined,limit:undefined}]);
    assert.deepEqual(view.pools,keys);
    assert.equal('examined' in view,false);
    assert.equal('pages' in view,false);
    assert.equal(view.authoritative,false);
    assert.match(view.guidance,/registry/);
    for(const id of [view.owner,view.catalog,...view.pools])id.fill(0);
    assert.deepEqual([view.owner,view.catalog,view.pools],[who,target,keys]);
  }
});

test('one listing query rejects duplicates, malformed keys and oversized or unordered replies',async()=>{
  for(const payload of [null,{},[key(4)],[key()],[new Uint8Array(30)],[[1]], [key(1),key(1)],
    [key(0,0),key(255)], [...orderedKeys,key(1,1)]]) {
    const {reader,calls}=fixture({mutate:()=>payload});
    await assert.rejects(reader.listing(who),failure('invalid'));
    assert.equal(calls.length,1);
  }
  await assert.rejects(fixture({query:()=>key()}).reader.listing(who),failure('invalid'));
});

test('one listing query pins its request, method, selected owner and deployment',async()=>{
  const wire=bindings();
  wire[ALL]={...wire[ALL],mode:'update'};
  assert.throws(()=>fixture({catalogWire:wire}),failure('setup'));
  const {reader,calls}=fixture({currentOwner:()=>other});
  await assert.rejects(reader.listing(who),failure('session'));
  await assert.rejects(reader.listing(key(4)),failure('input'));
  assert.equal(calls.length,0);
  for(const changed of ['owner','catalog','account']) {
    const selected=who.slice(),id=target.slice();
    let account=who;
    const run=fixture({catalog:id,currentOwner:()=>account,mutate:r=>{
      if(changed==='owner') selected[0]++;
      if(changed==='catalog') id[0]++;
      if(changed==='account') account=other;
      return r;
    }});
    await assert.rejects(run.reader.listing(selected),failure('session'));
    assert.equal(run.calls.length,1);
  }
});

test('late single replies are discarded on cancellation or session invalidation',async()=>{
  for(const mode of ['abort','invalidate']) {
    const gate=Promise.withResolvers();
    const {reader,calls}=fixture({mutate:()=>gate.promise});
    const control=new AbortController();
    const pending=reader.listing(who,{signal:control.signal});
    if(mode==='abort') control.abort();
    else reader.invalidate();
    await assert.rejects(pending,failure(mode==='abort'?'cancelled':'session'));
    gate.resolve(orderedKeys);
    assert.equal(calls.length,1);
    assert.deepEqual((await reader.listing(who)).pools,orderedKeys);
  }
  const {reader,calls}=fixture();
  await assert.rejects(reader.listing(who,{signal:AbortSignal.abort()}),failure('cancelled'));
  assert.equal(calls.length,0);
});

test('a failed or timed out listing never falls back to paging or publishes an empty list',async()=>{
  for(const code of ['offline','timeout']) {
    const {reader,calls}=fixture({timeoutMs:20,mutate:()=>{
      if(code==='offline') throw Error('rejected');
      return new Promise(()=>{});
    }});
    await assert.rejects(reader.listing(who),failure(code));
    assert.deepEqual(calls.map(c=>c.method),[ALL]);
  }
});
