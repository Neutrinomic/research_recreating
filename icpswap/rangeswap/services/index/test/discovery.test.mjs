import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDiscovery} from '../discovery.mjs';

const id = n => Uint8Array.of(n,1);
const key = {a:id(2),b:id(3),tier:3000};
const owner = id(4);
const entry = {id:id(5),creation:1n,phase:3,hash:new Uint8Array(32),creator:id(8),
  ledger0:key.a,ledger1:key.b,tier:key.tier,spacing:60};
const bindings = (...names) => Object.fromEntries(names.map(methodName=>[methodName,
  {mode:'query',methodName,encodeRequest:x=>x,decodeResponse:x=>x}]));
function fixture(override={}) {
  const calls = [];
  const handlers = {
    '1:get_pool':()=>({some:entry}),
    '1:pool_by_creation':()=>({some:entry}),
    '1:pools':()=>[entry],
    '5:metadata':()=>({ledger0:key.a,ledger1:key.b,records:10n}),
    '5:pool_terms':()=>({registry:id(1),creator:entry.creator,creation:1n,fee_ppm:3000,spacing:60,retired:false}),
    '5:positions':()=>[1n],
    '5:position':()=>({id:1n,owner,lower:-60,upper:60,liquidity:[1n,0n]}),
    '9:get_pool':()=>({some:{registry:id(1),pool:id(7),creation:23n}}),
    ...override
  };
  const options = {registry:id(1),registryWire:bindings('get_pool','pool_by_creation','pools'),
    poolWire:bindings('metadata','pool_terms','positions','position'),
    catalog:id(9),catalogWire:bindings('get_pool','metadata'),hintTimeoutMs:10,
    async query(peer,name,args) {
      const call=peer[0]+':'+name;
      calls.push(call);
      return structuredClone(await handlers[call](...args));
    }};
  return {d:createDiscovery(options),options,calls};
}
test('a stale route cannot choose a peer or fabricate ownership',async()=>{
  const {d,calls} = fixture();
  const result = await d.holdings(key,owner);
  assert.deepEqual(result.entry.id,id(5));
  assert.equal(result.cacheStatus,'stale');
  assert.equal(result.positions[0].id,1n);
  assert.ok(calls.every(call=>!call.startsWith('7:')));
});
test('a hanging catalog is optional and a missing registry is never bypassed',async()=>{
  const hanging = fixture({'9:get_pool':()=>new Promise(()=>{})});
  assert.equal((await hanging.d.lookup(key)).cacheStatus,'unavailable');
  const absent = fixture({'1:get_pool':()=>null});
  assert.equal(await absent.d.holdings(key,owner),null);
  assert.deepEqual(absent.calls,['1:get_pool']);
  const offline = fixture({'1:get_pool':()=>{throw Error('offline')}});
  await assert.rejects(offline.d.lookup(key),/offline/);
});
test('a mismatched source, registry phase or creation cannot answer an ownership request',async()=>{
  for (const overrides of [
    {'5:pool_terms':()=>({creation:1n,registry:id(7)})},
    {'5:metadata':()=>({ledger0:key.b,ledger1:key.a,records:1n})},
    {'1:get_pool':()=>({some:{...entry,phase:5}})},
    {'1:get_pool':()=>({some:{...entry,tier:500,spacing:10}})}
  ]) await assert.rejects(fixture(overrides).d.holdings(key,owner),/Restart/);
  await assert.rejects(fixture().d.holdings({creation:9n},owner),/Restart/);
});
test('a changed revision or generation demands a new scan',async()=>{
  let rev=0n, generation=0n;
  const changed=fixture({'5:metadata':()=>({ledger0:key.a,ledger1:key.b,records:++rev})});
  await assert.rejects(changed.d.holdings(key,owner),/Restart/);
  const replaced=fixture({'1:get_pool':()=>({some:{...entry,creation:++generation}})});
  await assert.rejects(replaced.d.holdings(key,owner),/Restart/);
});
test('ownership and pagination reject duplicates, disorder, oversize and malformed detail',async()=>{
  for (const ids of [[0n],[2n,1n],[1n,1n],[1n,2n,3n]]) {
    await assert.rejects(fixture({'5:positions':()=>ids}).d.holdings(key,owner,{limit:1}),/Restart/);
  }
  await assert.rejects(fixture({'5:position':()=>({id:1n,owner:id(7)})}).d.ownerPools(owner),/Restart/);
});
test('no update binding or anonymous all-owner request can be sent',async()=>{
  const {d,options,calls}=fixture();
  options.registryWire.get_pool.mode='update';
  await assert.rejects(d.lookup(key),/query binding/);
  await assert.rejects(d.holdings(key,Uint8Array.of(4)),/principal/);
  await assert.rejects(d.holdings(key,new Uint8Array()),/principal/);
  await assert.rejects(d.lookup({creation:1n,...key}),/selector/);
  assert.deepEqual(calls,[]);
});
test('an empty ownership page still advances by the last examined registry creation',async()=>{
  const two={...entry,id:id(6),creation:2n};
  const f=fixture({'1:pools':()=>[entry,two],'5:positions':()=>[]});
  const first=await f.d.ownerPools(owner,{limit:1});
  assert.equal(first.next.after,1n);
  assert.deepEqual(first.rows,[]);
  await assert.rejects(f.d.ownerPools(id(7),{cursor:first.next}),/owner/);
  await assert.rejects(f.d.ownerPools(owner,{cursor:first.next,phase:'retired'}),/phase/);
});
