import test from 'node:test';
import assert from 'node:assert/strict';
import {serialize,deserialize} from 'node:v8';
import {createCatalogSync} from './operator.mjs';

const key=n=>Uint8Array.of(n,1);
const same=(a,b)=>a?.length===b?.length && a.every((v,i)=>v===b[i]);
const codec=(methodName,mode='query')=>({mode,methodName,encodeRequest:serialize,decodeResponse:deserialize});
const poolWire={metadata:codec('metadata'),pool_terms:codec('pool_terms'),activity_status:codec('activity_status')};
const catalogWire={metadata:codec('metadata'),service_info:codec('service_info'),get_admins:codec('get_admins'),
  fill_capacity:codec('fill_capacity'),refresh:codec('refresh','update'),ingest:codec('ingest','update')};
const entry=n=>({id:key(n),ledger0:key(20),ledger1:key(21),tier:3000,creation:BigInt(n+100)});
const summary=({index,next,refresh,ingest})=>[index,next,refresh,ingest];

function fixture({entries=[entry(7)],mutation,after,dispatch=true,...options}={}) {
  const grant={catalog:key(80),admin_revision:5n};
  const source={ledger0:key(20),ledger1:key(21),records:2n};
  const terms={registry:key(90),fee_ppm:3000,retired:false,spacing:60,creator:key(44)};
  const snapshot={cursor:0n,published:null,high_water:1n,records:1n,dirty:true,retired:false};
  const cap={count:0n,observed_count:0n,pool_limit:1000000n,remaining:1000000n};
  const feed={consumer:false,count:9n,last:{some:{}}};
  const updates=[],queries=[];
  let visits=0;
  async function query(target,method,payload) {
    const args=deserialize(payload);
    const local=same(target,key(80));
    const pool=local?args[0]:target;
    const poolTerms={...terms,creation:BigInt((pool?.[0]??0)+100)};
    queries.push({target,method,args});
    let data;
    if(local && method==='metadata') data={some:{...poolTerms,pool,token0:{id:key(20)},token1:{id:key(21)},...snapshot}};
    else if(local && method==='get_admins') data=[key(40)];
    else if(local && method==='service_info') data=grant;
    else if(local && method==='fill_capacity') data={some:cap};
    else if(!local && method==='metadata') data=source;
    else if(!local && method==='pool_terms') data=poolTerms;
    else if(!local && method==='activity_status') data=feed;
    else throw Error('unexpected query');
    return serialize(mutation?await mutation({method,target,pool,local,data,updates}):data);
  }
  async function update(target,method,payload) {
    const [pool,limit]=deserialize(payload);
    updates.push({target,method,pool,limit});
    if (after) return serialize(await after({method,grant,updates,terms,snapshot,cap,feed}));
    if (method==='refresh') {
      ++visits;
      Object.assign(snapshot,{cursor:visits===1?8n:0n,records:2n,high_water:2n,
        dirty:visits===1,published:visits===1?null:{some:2n},retired:terms.retired});
    } else {
      cap.count=cap.count===0n?8n:9n;
      cap.observed_count=9n;
    }
    return serialize(true);
  }
  const opts={catalog:key(80),registry:key(90),operator:key(40),adminRevision:5n,
    entries,catalogWire,poolWire,query,update,dispatch,...options};
  return {worker:createCatalogSync(opts),queries,updates,opts,grant,source,terms,snapshot,cap,feed};
}

test('preview is the default even when the host supplies an update capability',async()=>{
  const {opts,updates}=fixture();
  delete opts.dispatch;
  const w=createCatalogSync(opts);
  assert.deepEqual(summary(await w.step()),[0,0,'planned','planned']);
  assert.deepEqual(updates,[]);
});
test('two partial results complete on later visits, then clean observations avoid writes',async()=>{
  const {worker:w,updates,terms}=fixture();
  terms.retired=true;
  assert.deepEqual(summary(await w.step()),[0,0,'advanced','advanced']);
  assert.deepEqual(summary(await w.step()),[0,0,'published','caught-up']);
  assert.deepEqual(summary(await w.step()),[0,0,'idle','idle']);
  assert.deepEqual(updates,['refresh','ingest','refresh','ingest'].map(method=>({
    target:key(80),method,pool:key(7),limit:8})));
});
test('missing IDs, failed peers and empty rosters do not obstruct later visits',async()=>{
  const {worker:w,updates}=fixture({entries:[7,2,9].map(entry),mutation:({pool,method,data})=>{
    if (method==='metadata' && pool[0]===7) return null;
    if (method==='pool_terms' && pool[0]===2) throw Error();
    return data;
  }});
  assert.deepEqual(summary(await w.step()),[0,1,'missing','missing']);
  assert.deepEqual(summary(await w.step()),[1,2,'unavailable','unavailable']);
  assert.deepEqual(summary(await w.step()),[2,0,'advanced','advanced']);
  assert.deepEqual(updates.map(x=>x.pool),[key(9),key(9)]);
  const empty=fixture({entries:[]});
  assert.equal(await empty.worker.step(),null);
  assert.equal(empty.queries.length,0);
});
test('mutating caller buffers cannot redirect dispatch and restart accepts an explicit cursor',async()=>{
  const {opts,worker,updates}=fixture({entries:[7,2,9].map(entry),start:1});
  opts.entries[1].id.fill(3);
  opts.catalog.fill(4);
  opts.registry.fill(4);
  opts.operator.fill(4);
  const result=await worker.step();
  result.pool.fill(1);
  assert.deepEqual(summary(result),[1,2,'advanced','advanced']);
  assert.deepEqual(updates.map(u=>[u.target,u.pool]),[[key(80),key(2)],[key(80),key(2)]]);
});
test('every pinned field is rechecked separately before the second action',async()=>{
  for (const [field,bad] of Object.entries({pool:key(6),registry:key(5),creation:0n,fee_ppm:500,
      token0:{id:key(9)},token1:{id:key(10)},spacing:1,creator:key(6)})) {
    const {worker,updates}=fixture({mutation:({local,data,method,updates})=>{
      if(local && method==='metadata' && updates.length) data.some[field]=bad;
      return data;
    }});
    assert.deepEqual(summary(await worker.step()),[0,0,'uncertain','identity'],field);
    assert.deepEqual(updates.map(u=>u.method),['refresh'],field);
  }
  for(const field of ['registry','creation','ledger0','ledger1','fee_ppm','spacing','creator']) {
    const {worker,updates}=fixture({mutation:({local,data})=>{
      if (!local && field in data) data[field]=key(99);
      return data;
    }});
    assert.deepEqual(summary(await worker.step()),[0,0,'identity','identity'],field);
    assert.equal(updates.length,0);
  }
});
test('each action needs the reviewed grant and an approved operator',async()=>{
  const {worker,updates}=fixture({after:({grant})=>{grant.admin_revision+=2n;return false;}});
  assert.deepEqual(summary(await worker.step()),[0,0,'refused','grant']);
  assert.deepEqual(summary(await worker.step()),[0,0,'grant','grant']);
  assert.equal(updates.length,1);
  const absent=fixture({mutation:({data,method})=>method==='get_admins'?[]:data});
  assert.deepEqual(summary(await absent.worker.step()),[0,0,'grant','grant']);
  assert.equal(absent.updates.length,0);
});
test('a late or lost reply cannot trigger a retry or claim completion',async()=>{
  let finish;
  const {worker,updates}=fixture({timeoutMs:15,after:({method})=>{
    if (method==='refresh') return new Promise(resolve=>{finish=resolve;});
    return false;
  }});
  const pending=worker.step();
  await assert.rejects(worker.step(),/Wait/);
  const r=await pending;
  finish(true);
  assert.deepEqual(summary(r),[0,0,'uncertain','refused']);
  assert.deepEqual(updates.map(u=>u.method),['refresh','ingest']);
});
test('readback is required after a true reply',async()=>{
  const {worker,updates}=fixture({after:()=>true});
  assert.deepEqual(summary(await worker.step()),[0,0,'uncertain','uncertain']);
  assert.equal(updates.length,2);
});
test('stop during a write preserves uncertainty and suppresses later work',async()=>{
  const {worker,updates}=fixture({after:()=>{worker.stop();return true;}});
  assert.deepEqual(summary(await worker.step()),[0,0,'uncertain','stopped']);
  assert.equal(await worker.step(),null);
  assert.equal(updates.length,1);
});
test('feed capacity and regressions suppress writes while an independent scan can advance',async()=>{
  for (const [cap,feed,status] of [[{remaining:0n},{},'full'],[{}, {count:1000001n},'full'],
      [{observed_count:10n},{},'unavailable'],[{}, {consumer:true},'unavailable']]) {
    const f=fixture();
    Object.assign(f.cap,cap);
    Object.assign(f.feed,feed);
    assert.deepEqual(summary(await f.worker.step()),[0,0,'advanced',status]);
    assert.deepEqual(f.updates.map(u=>u.method),['refresh']);
  }
});
test('invalid rosters and method substitutions fail at construction',()=>{
  const {opts}=fixture();
  for (const override of [{catalog:key(1).slice(0,0)},{operator:Uint8Array.of(4)},{dispatch:1},
      {timeoutMs:0},{adminRevision:0n},{entries:[entry(1),entry(1)]},{entries:Array(129).fill(entry(1))},
      {entries:[entry(1),{...entry(2),creation:101n}]},{start:1},
      {catalogWire:{...catalogWire,refresh:codec('acknowledge','update')}},
      {poolWire:{...poolWire,activity_status:codec('activity_status','update')}}])
    assert.throws(()=>createCatalogSync({...opts,...override}),TypeError);
});
