// Local PocketIC only. Populate each accepted history by performing every
// earlier KEEP, including the registry confirmation for each intermediate.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {bytes,client,digest} from '../../registry/test/wallet.mjs';
import {complete,pause,populate,stage} from '../../registry/test/rotation11.mjs';
import {prepare as earlier} from '../../registry/test/rotation13.mjs';
import {capture,continuity,lp} from './continuity14.mjs';
export {args} from '../../registry/test/wallet.mjs';

const V4='c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4';
const C13='b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711';
const C14='ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
// A fresh 14 and the direct successor of fresh 13 have the same digest.
// Wrong-target tests compare identities, never file or route names.
const paths={
  fresh:['C14',C14],
  direct:['U1314',C14],
  single:['U121314','c14d693ccbe87c0797d2c3ad088abbe9eb74c98bfe2cffa672931895c2f92057','direct'],
  linked:['U11121314','b1c560111f42e7dc969fef937640bdb7aba945a088d5d293cf158a44c468c6c3','single'],
  series:['U1011121314','021d5b73938fcc65ddd3ceb9eeda343c688b5c37231ca521e7fe88835998bb80','linked'],
  chain:['U911121314','04e93e79e5a9cca701a4c437ef952bad31bed44671625dc69d5ff4e106a4ffdf','series'],
};
const INVALID=1,CONFLICT=2,UNAUTHORIZED=3,DISABLED=4,MISSING=8;

async function exact([env,sha]) {
  const name='RANGESWAP_'+env;
  assert.ok(process.env[name],'Set '+name+' to the verified pool build directory');
  const pool=await loadPool(process.env[name]);
  assert.equal(digest(pool.wasm),sha,name);
  assert.equal(pool.wire.configure,undefined);
  assert.equal(pool.wire.owner_activity?.mode,sha===C13?undefined:'query');
  return pool;
}

async function origin(ctx,path) {
  if(path==='direct') {
    const next=await exact(['C13',C13]);
    return {...await populate(ctx,next,1),firstImage:next,next};
  }
  const state=await earlier(ctx,paths[path][2],false);
  const {f,method,revision,next}=state;
  assert.equal(await f.govern(...method,revision),0);
  assert.deepEqual([...(await f.govern('pool_profile',f.creation)).some.hash],next.hash);
  return state;
}

async function entry(govern,f,hash,phase=3) {
  const row=(await govern('pool_by_creation',f.creation)).some;
  assert.deepEqual({...row},{...f.found,hash,phase});
  assert.deepEqual((await govern('get_pool',row.ledger1,row.ledger0,row.tier)).some,row);
  assert.deepEqual(await govern('pools',phase,0n,32),[row]);
  return row;
}

async function unchanged(govern,state,revision) {
  assert.deepEqual(await entry(govern,state.f,state.previous.hash),state.pin);
  assert.equal((await govern('metadata')).changes,revision);
}

export async function prepare(ctx,path,keep,drift=false) {
  if(keep) assert.equal(ctx.baseline.wasmSha256,V4);
  const next=await exact(paths[path]);
  const state=await origin(ctx,path);
  const {f,next:previous}=state;
  const {id,gov,govern,creation}=f;
  assert.equal(previous.wire.owner_activity,undefined);
  const pin=await entry(govern,f,previous.hash);
  const saved=await capture(ctx,state,previous);
  if(drift) {
    // Restore the exact pair before deploying. Only management history can
    // distinguish this controller change from an uninterrupted chain.
    for(const controllers of [[gov,ctx.canisterId,ctx.sender],[gov,ctx.canisterId]]){
      await ctx.pic.updateCanisterSettings({canisterId:id,sender:gov,controllers});
    }
  }
  const {method,revision}=await stage(ctx,state,previous,next);
  const out={...state,path,previous,next,pin,saved,method,revision};
  assert.equal(await govern('retire',creation),false);
  if(keep || drift) {
    assert.equal(await govern(...method,revision),DISABLED);
    await unchanged(govern,out,revision);
  }
  if(keep) await pause(client(ctx.pic,ctx.canisterId,ctx.baseline.wire,ctx.sender));
  return out;
}

async function exercise(ctx,state,govern) {
  const {next,previous,f,count,path}=state;
  const profile=(await govern('pool_profile',f.creation)).some;
  assert.deepEqual([profile.pool,profile.creation,profile.hash],[bytes(f.id),f.creation,next.hash]);
  await continuity(ctx,state,govern,false);
  await complete(ctx.pic,{...state,f:{...f,govern}},next,previous);
  await continuity(ctx,state,govern,true);
  await entry(govern,f,next.hash,5);
  assert.equal(await govern('pool_profile',f.creation),null);
  const proof={path,registry:ctx.current.wasmSha256,from:digest(previous.wasm),to:digest(next.wasm),
    creation:String(f.creation),pool:f.id.toText(),observations:5,retained:count+2,final:count+4};
  console.log('REGISTRY14_CONTINUITY',JSON.stringify(proof));
  return 'Verified registered creation, five history observations, old and new owner receipts and one retired position exit.';
}

export async function verify(ctx) {
  const {state,pic,current,canisterId}=ctx;
  const {f,method,previous,next,revision,firstImage}=state;
  const {creation,id,gov}=f;
  const govern=client(pic,canisterId,current.wire,gov);
  const [record]=method;
  await unchanged(govern,state,revision);
  await unchanged(f.govern,state,revision);
  assert.equal(await govern('pool_profile',creation),null);
  for(const caller of [lp(state),Principal.fromUint8Array(f.found.creator),Principal.anonymous()]){
    const guest=client(pic,canisterId,current.wire,caller);
    assert.equal(await guest(...method,revision),UNAUTHORIZED);
  }
  assert.equal(await govern(...method,revision-1),CONFLICT);
  assert.equal(await govern(record,0n,bytes(id),previous.hash,next.hash,revision),INVALID);
  assert.equal(await govern(record,creation+100n,bytes(id),previous.hash,next.hash,revision),MISSING);
  assert.equal(await govern(record,creation,bytes(f.bank.id),previous.hash,next.hash,revision),CONFLICT);
  assert.equal(await govern(record,creation,bytes(id),previous.hash.slice(1),next.hash,revision),INVALID);
  assert.equal(await govern(record,creation,bytes(id),next.hash,next.hash,revision),INVALID);
  if(firstImage!==previous) {
    assert.equal(await govern(record,creation,bytes(id),firstImage.hash,next.hash,revision),DISABLED);
  }
  await unchanged(govern,state,revision);

  let stamp=revision;
  const targets=new Set(Object.values(paths).map(([,sha])=>sha));
  assert.equal(targets.size,5);
  targets.delete(digest(next.wasm));
  for(const sha of targets) {
    const wrong=[...Buffer.from(sha,'hex')];
    assert.equal(await govern('approve_hash',wrong),0);
    // Old approval, stale revision, and approved but wrong image.
    assert.equal(await govern(...method,stamp),CONFLICT);
    assert.equal(await govern(...method,++stamp),DISABLED);
    assert.equal(await govern(...method.slice(0,4),wrong,stamp),DISABLED);
    await unchanged(govern,state,stamp);
  }
  assert.equal(await govern('approve_hash',next.hash),0);
  assert.equal(await govern(...method,revision),CONFLICT);
  assert.equal(await govern(...method,++stamp),0);
  assert.equal(await f.govern(...method,stamp),CONFLICT);
  assert.equal(await govern(...method,stamp+1),CONFLICT);
  assert.equal((await govern('metadata')).changes,stamp+1);
  await entry(govern,f,next.hash);
  await entry(f.govern,f,next.hash);
  return exercise(ctx,state,govern);
}

export async function installed(ctx,path) {
  const state=await prepare(ctx,path,false);
  return verify({...ctx,state,current:ctx.baseline});
}

export async function fresh(ctx) {
  const next=await exact(paths.fresh);
  const state={...await populate(ctx,next,1),path:'fresh',previous:next,next};
  state.saved=await capture(ctx,state,next);
  return exercise({...ctx,current:ctx.baseline},state,state.f.govern);
}

export async function drift(ctx) {
  const state=await prepare(ctx,'chain',false,true);
  assert.equal(await state.f.govern('pool_profile',state.f.creation),null);
  await continuity(ctx,state,state.f.govern,false);
  console.log('Refused restored controllers before the fifth KEEP.',digest(state.previous.wasm),digest(state.next.wasm));
}

// A real missing registry step. Both pool upgrades succeed but the second
// image cannot serve as authentication for a skipped intermediate pin.
export async function skipped(ctx) {
  const prior=await earlier(ctx,'direct',false);
  const {f,previous:initial,next:middle}=prior;
  const {id,gov,govern,creation}=f;
  const next=await exact(paths.single);
  const saved=await capture(ctx,prior,middle);
  await entry(govern,f,initial.hash);
  assert.equal(await govern('approve_hash',next.hash),0);
  const revision=(await govern('metadata')).changes;
  await ctx.pic.tick(15);
  await pause(client(ctx.pic,id,middle.wire,gov));
  await ctx.pic.upgradeCanister({canisterId:id,sender:gov,wasm:next.wasm,arg:next.arg,
    upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]}});
  const record=from=>govern('record_pool_upgrade',creation,bytes(id),from,next.hash,revision);
  assert.equal(await record(initial.hash),DISABLED);
  assert.equal(await record(middle.hash),CONFLICT);
  await unchanged(govern,prior,revision);
  assert.equal(await govern('approve_hash',middle.hash),0);
  assert.equal(await govern(...prior.method,revision+1),DISABLED);
  assert.equal(await govern('pool_profile',creation),null);
  assert.equal(await govern('retire',creation),false);
  await unchanged(govern,prior,revision+1);
  await continuity(ctx,{...prior,next,previous:middle,saved},govern,false);
  console.log('Skipped registration left the original creation and digest intact.',
    digest(initial.wasm),digest(middle.wasm),digest(next.wasm));
}
