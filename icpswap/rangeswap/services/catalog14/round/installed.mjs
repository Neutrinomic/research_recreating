// Real registry pages and operator inputs. The transport exposes queries only.
// A complete roster of locally created fixtures is the reviewed input here.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {named} from '../../../test/rehearse.mjs';
import {bytes,digest} from '../../registry/test/wallet.mjs';
import {createCatalogRoster} from '../roster/reader.mjs';
import {createCatalogSync} from '../sync/operator.mjs';
import {guest,hex} from '../managed/fixture.mjs';
import {seed as provision,verify as resume} from '../managed/keep.mjs';
export {args} from '../managed/keep.mjs';

const grant=bytes(named('catalog-refresh'));
const same=(a,b)=>hex(a)===hex(b);
const generations=rows=>rows.map(r=>r.creation);

function reader(ctx,f,catalogWire) {
  const {pic}=ctx;
  const registry=bytes(f.registryId), catalog=bytes(ctx.canisterId);
  const known=new Set(f.entries.map(e=>hex(e.id)));
  const pages=[],calls=[];
  async function query(id,method,arg) {
    const source=same(id,registry)?'registry':same(id,catalog)?'catalog':'pool';
    const wire=source==='catalog'?catalogWire:source==='registry'?f.registryWire:f.poolWire;
    if (source==='pool') assert.ok(known.has(hex(id)));
    assert.equal(wire[method]?.mode,'query');
    calls.push([source,method]);
    const raw=await pic.queryCall({sender:guest,canisterId:Principal.fromUint8Array(id),method,arg});
    if (method==='pools') pages.push(wire.pools.decodeResponse(raw).length);
    return raw;
  }
  const opts={registry,catalog,catalogWire,query};
  const scan=async approved=>{
    const roster=createCatalogRoster({...opts,approved,registryWire:f.registryWire});
    const result=await roster.scan();
    assert.equal(result.examined,128);
    assert.equal(result.records,(await f.watch('growth_capacity')).records);
    return result;
  };
  return {opts,scan,pages,calls};
}

export async function seed(ctx) {
  const state=await provision(ctx);
  const {f}=state;
  const {scan,pages,calls}=reader(ctx,f,ctx.baseline.wire);
  const initial=await scan(f.entries);
  assert.deepEqual(pages,[32,32,32,32,0,0,0]);
  assert.equal(calls.length,137);
  assert.deepEqual(generations(initial.entries),generations(f.entries.slice(0,64)));
  assert.deepEqual(generations(initial.review),generations(f.entries.slice(64)));
  assert.deepEqual(initial.unapproved,[]);
  assert.deepEqual(initial.recovery,[]);
  return {...state,rosterBefore:initial.records};
}

export async function verify(ctx) {
  await resume(ctx);
  const {current,state:{f,rosterBefore}}=ctx;
  assert.equal(digest(current.wasm),'4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161');
  const {opts,scan,pages,calls}=reader(ctx,f,current.wire);
  const result=await scan(f.entries);
  assert.deepEqual(pages,[32,32,32,31,0,1]);
  assert.equal(calls.length,136);
  assert.ok(result.records>rosterBefore);
  assert.equal(result.entries.at(-1).phase,5);
  assert.deepEqual(generations(result.entries),generations(f.entries));
  for (const list of [result.review,result.recovery,result.unapproved]) assert.deepEqual(list,[]);
  // No update transport is supplied. Include the retired principal and
  // cross the end of the roster to exercise a full rotation.
  const worker=createCatalogSync({...opts,operator:grant,adminRevision:1n,entries:result.entries,
    poolWire:f.poolWire,start:127});
  const seen=new Set(), actions={idle:0,planned:0};
  const queries=calls.length;
  for(let turn=0;turn<128;turn++) {
    const visit=await worker.step();
    assert.equal(visit.index,(127+turn)%128);
    assert.equal(visit.next,turn);
    assert.deepEqual(visit.pool,result.entries[visit.index].id);
    seen.add(hex(visit.pool));
    for (const action of [visit.refresh,visit.ingest]) {
      assert.ok(Object.hasOwn(actions,action),action);
      actions[action]++;
    }
  }
  assert.equal(worker.next,127);
  assert.equal(seen.size,128);
  worker.stop();
  assert.equal(await worker.step(),null);
  const previewQueries=calls.length-queries;
  assert.equal(previewQueries,8*128+2*actions.planned);
  // A fresh revision with one altered pin must exclude only that source.
  const approved=f.entries.map(e=>({...e,hash:[...e.hash]}));
  approved[64].hash[0]^=1;
  const changed=await scan(approved);
  assert.deepEqual(generations(changed.unapproved),[f.entries[64].creation]);
  assert.equal(changed.entries.length,127);
  assert.ok(!changed.entries.some(e=>same(e.id,f.entries[64].id)));
  assert.equal(changed.records,result.records);
  console.log('CATALOG14_ROUND',JSON.stringify({before:String(rosterBefore),after:String(result.records),
    reviewed:128,missingBefore:64,missingAfter:0,excluded:1,visited:seen.size,previewQueries,actions}));
  return 'Verified all registry pages, 128 approved identities, one operator preview per generation and isolation of a mismatched pin.';
}
