// Factory role. Synthetic maximum-size Wasm images hold one inert custom
// section. They exercise transport and retained bytes and are never run.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {readImage} from '../read.mjs';
import {hashOf,initialize,peers,sha,stage,tag,upload,PART} from './fixtures.mjs';
export {args} from './fixtures.mjs';

const MAX=8*PART;
const uleb=x=>x<128?[x]:[(x&127)|128,...uleb(x>>>7)];
function fixture(n){
  const blob=new Uint8Array(MAX).fill(n);
  const bytes=uleb(MAX-13);
  assert.equal(bytes.length,4);
  blob.set([0,97,115,109,1,0,0,0,0,...bytes,1,65]);
  return blob;
}

async function measure({pic,sender,canisterId},versions){
  const request=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply=await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),arg:request});
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,memory_metrics:metrics,
    module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply);
  const point={versions,heap:String(s.memory_metrics.wasm_memory_size),
    stable:String(s.memory_metrics.stable_memory_size),cycles:String(s.cycles),
    module:Buffer.from(s.module_hash[0]).toString('hex')};
  console.log('SHELF',JSON.stringify(point));
}

export async function seed(ctx) {
  const {registry:reg,install}=await peers();
  const id=await install(ctx,reg.wasm,reg.arg);
  const {a,b,read,reviewer,registry}=await initialize(ctx,id,1);
  const first=fixture(1);
  assert.equal(await a('upload_wasm_chunk',1n,hashOf(first),MAX+1,0,first.slice(0,PART)),1);
  assert.equal(await a('upload_wasm_chunk',1n,hashOf(first),MAX,0,first.slice(0,PART+1)),1);
  for(let i=0;i<8;i++) assert.equal(await upload(a,1n,first,i,hashOf(reg.wasm)),0);
  assert.equal(await a('combine_wasm_chunks',1n),5);
  assert.equal(await read('get_staging_wasm',1n,0),null);
  assert.equal(await reviewer('clear_chunks',1n,MAX,false),0);
  const summary=[];
  await measure(ctx,0);
  for(let n=1;n<=16;n++){
    const image=fixture(n),owner=n%2?a:b;
    const version=BigInt(n),session=version+1n;
    const pins=tag(registry,1,session,version,image);
    const start=performance.now();
    await stage(owner,session,image);
    const sealed=performance.now();
    const inspected=await readImage(read,{...pins,kind:'staging'});
    assert.equal(inspected.parts.length,8);
    assert.equal(await read('get_staging_wasm',session,8),null);
    const verified=performance.now();
    assert.equal(await reviewer('activate_wasm',session,hashOf(image),registry,1,version),0);
    const committed=performance.now();
    assert.equal((await readImage(read,pins)).sha256,sha(image));
    const fetched=performance.now();
    summary.push({version:n,uploadSealMs:sealed-start,reviewMs:verified-sealed,
      publishMs:committed-verified,readMs:fetched-committed});
    assert.equal(await read('get_active_wasm',version,8),null);
    assert.equal(await read('get_active_wasm',version-1n,0),null);
    if([1,8,16].includes(n)) await measure(ctx,n);
  }
  const state=(await read('release_state')).some;
  assert.equal(state.version,16n);
  assert.equal(state.limit,16);
  assert.equal(state.cleared,1n);
  assert.equal(state.staged,null);
  assert.equal(await upload(a,18n,first,0),6);
  assert.equal(await reviewer('clear_chunks',17n,MAX,true),2);
  assert.deepEqual((await read('release_state')).some,state);
  for(let n=1;n<=16;n++){
    const pins=tag(registry,1,BigInt(n+1),BigInt(n),fixture(n),'retained');
    assert.equal((await readImage(read,pins)).sha256,pins.sha256);
  }
  assert.equal(await read('get_release_wasm',17n,0),null);
  assert.equal(await read('release_manifest',0n),null);
  const percentiles={};
  for(const name of ['uploadSealMs','reviewMs','publishMs','readMs']){
    const xs=summary.map(row=>row[name]).sort((l,r)=>l-r);
    percentiles[name]={p50:xs[7],p95:xs[15]};
  }
  console.log('VERIFIED',JSON.stringify({images:16,retained:16*MAX,percentiles}));
}
