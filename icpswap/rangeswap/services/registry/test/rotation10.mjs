// Populate guarded9 with a real, active candidate9 pool. Rehearse the pool
// KEEP while the registry still lacks the new pin. Then upgrade the registry.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {active,loadPool} from './rehearse.mjs';
import {bytes,client,digest} from './wallet.mjs';
export {args} from './wallet.mjs';

const previous='b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b';
const successor='c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588';
const fresh='562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1';
const guarded='37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e';
const operator=Principal.selfAuthenticating(new TextEncoder().encode('retained/pool/operator'));
const hash=s=>[...Buffer.from(s,'hex')];

async function exact(path,expected) {
  assert.ok(path,'Set the verified pool artifact directory');
  const image=await loadPool(path);
  assert.equal(digest(image.wasm),expected);
  return image;
}

async function pause(client) {
  const snapshot=await client('set_dispatch_paused',true);
  assert.equal(snapshot.paused,true);
  assert.equal(snapshot.pending_timer_callbacks,0);
  assert.equal(snapshot.pending_call_callbacks,0n);
}

async function batch(f,id,op,value,subject=Principal.anonymous()) {
  const {govern,creation}=f;
  const stamp=(await govern('metadata')).changes;
  const version=(await govern('pool_profile',creation)).some.version;
  const args=[id,stamp,op,value,bytes(subject),[creation],[version]];
  assert.equal(await govern('execute_batch',...args),0);
  const observed=(await govern('batch_observation',id,0)).some;
  assert.ok(observed.floor>0n);
  assert.equal(observed.observed.some,observed.floor);
  assert.deepEqual([...(await govern('batch_status',id)).some.states],[3]);
  assert.equal(await govern('reconcile_control',id,0,observed.floor),false);
  return observed;
}

async function denyReverse({govern,creation,id},installed) {
  assert.equal(await govern('approve_hash',hash(previous)),0);
  const stamp=(await govern('metadata')).changes;
  // No change can be recorded in the reverse direction. Native tests also
  // supply a fabricated prior approval to exercise the live-only guard.
  assert.equal(await govern('record_pool_upgrade',creation,bytes(id),hash(installed),hash(previous),stamp),4);
  assert.deepEqual([...(await govern('pool_by_creation',creation)).some.hash],hash(installed));
  assert.equal((await govern('metadata')).changes,stamp);
}

export async function freshPeer(ctx) {
  const image=await exact(process.env.RANGESWAP_POOL_FRESH_DIR,fresh);
  const f=await active(ctx,image);
  await ctx.pic.tick(12);
  await batch(f,1n,1,3,operator);
  await batch(f,2n,3,0);
  const user=client(ctx.pic,f.id,image.wire,operator);
  assert.equal((await user('pool_terms')).role,3);
  assert.equal((await user('pool_terms')).orders,false);
  await batch(f,3n,2,2);
  assert.equal(await user('set_operator_mode',1),false);
  assert.equal((await user('metadata')).mode,2);
  await batch(f,4n,2,1);
  await denyReverse(f,fresh);
  await f.retire();
  console.log('Fresh enrollment and linked access, order and mode receipts verified.',fresh);
}

export async function prepare(ctx) {
  const {pic,canisterId,baseline}=ctx;
  const old=await exact(process.env.RANGESWAP_POOL_DIR,previous);
  const next=await exact(process.env.RANGESWAP_POOL_SUCCESSOR_DIR,successor);
  const f=await active(ctx,old);
  const {creation,id,gov,govern,found}=f;
  const owner=client(pic,canisterId,baseline.wire,Principal.fromUint8Array(found.creator));
  const terms=await owner('wallet');
  assert.equal(terms.available,5n);
  await pic.tick(12);
  const access=await batch(f,1n,1,3,operator);
  const freeze=await batch(f,2n,2,2);
  const admin=client(pic,id,old.wire,gov);
  assert.equal((await admin('metadata')).mode,2);
  assert.equal(await govern('approve_hash',next.hash),0);
  const revision=(await govern('metadata')).changes;
  const request=['record_pool_upgrade',creation,bytes(id),old.hash,next.hash];
  assert.equal(await owner(...request,revision),3);
  assert.equal(await govern(...request,revision),4);
  await pic.tick(12);
  await pause(admin);
  await pic.upgradeCanister({canisterId:id,sender:gov,wasm:next.wasm,arg:next.arg,
    upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]}});
  for (const {wire} of [old,next]) {
    const delegate=client(pic,id,wire,operator);
    assert.equal((await delegate('pool_terms')).role,3);
    assert.equal(await delegate('set_operator_mode',1),false);
    assert.equal((await delegate('metadata')).mode,2);
  }
  assert.equal(await govern('pool_profile',creation),null);
  assert.equal(await govern('retire',creation),false);
  return {f,terms,access,freeze,revision,request,next};
}

export async function drift(ctx) {
  const {pic,canisterId,sender}=ctx;
  const {f,request,revision}=await prepare(ctx);
  const {id,gov,govern,found,creation}=f;
  const change=controllers=>pic.updateCanisterSettings({canisterId:id,sender:gov,controllers});
  await change([gov,canisterId,sender]);
  assert.equal(await govern(...request,revision),4);
  await change([gov,canisterId]);
  assert.equal(await govern(...request,revision),4);
  assert.deepEqual((await govern('pool_by_creation',creation)).some,found);
  assert.equal((await govern('metadata')).changes,revision);
  assert.equal(await govern('retire',creation),false);
  console.log('Drift refused before and after restoring the expected controllers.',previous,successor);
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,guarded);
  const state=await prepare(ctx);
  const {f,revision,request}=state;
  assert.equal(await f.govern(...request,revision),4,'prior registry cannot rotate to a new image');
  assert.deepEqual((await f.govern('pool_by_creation',f.creation)).some,f.found);
  await pause(client(ctx.pic,ctx.canisterId,ctx.baseline.wire,ctx.sender));
  return state;
}

export async function verify({pic,canisterId,baseline,current,state}) {
  const {f,terms,access,freeze,revision,request,next}=state;
  const {gov,found,id,creation}=f;
  const govern=client(pic,canisterId,current.wire,gov);
  const creator=Principal.fromUint8Array(found.creator);
  const pin=async()=>(await govern('pool_by_creation',creation)).some;
  for (const image of [baseline,current]) {
    const ctl=client(pic,canisterId,image.wire,gov);
    const owner=client(pic,canisterId,image.wire,creator);
    assert.equal((await ctl('metadata')).changes,revision);
    assert.deepEqual((await ctl('batch_observation',1n,0)).some,access);
    assert.deepEqual((await ctl('batch_observation',2n,0)).some,freeze);
    assert.deepEqual((await ctl('pool_by_creation',creation)).some,found);
    assert.deepEqual(await owner('wallet'),terms);
    assert.equal(await owner(...request,revision),3);
  }
  assert.equal(await govern(...request,revision-1),2);
  const wrong=hash(previous);wrong[0]^=1;
  assert.equal(await govern(...request.slice(0,3),wrong,next.hash,revision),4);
  assert.deepEqual(await pin(),found);
  assert.equal(await govern('approve_hash',hash(fresh)),0);
  assert.equal(await govern(...request.slice(0,4),hash(fresh),revision+1),4);
  assert.equal(await govern(...request,revision+1),4);
  assert.deepEqual(await pin(),found);
  assert.equal(await govern('approve_hash',next.hash),0);
  const stamp=revision+2;
  const submit=(name,args)=>{
    const m=current.wire[name];
    return pic.client.submitCall({canisterId,sender:gov,method:m.methodName,payload:m.encodeRequest(args)});
  };
  const decode=async(name,t)=>current.wire[name].decodeResponse(new Uint8Array((await pic.client.awaitCall(t)).body));
  const pending=await submit(request[0],[...request.slice(1),stamp]);
  const replacement=await submit('approve_hash',[next.hash]);
  assert.equal(await decode('approve_hash',replacement),0);
  assert.equal(await decode(request[0],pending),2);
  assert.deepEqual(await pin(),found);
  assert.equal(await govern(...request,stamp+1),0);
  assert.equal(await f.govern(...request,stamp+1),2);
  assert.equal(await govern(...request,stamp+2),2);
  assert.equal((await govern('metadata')).changes,stamp+2);
  const changed=await pin();
  assert.deepEqual({...changed,hash:found.hash},{...found});
  assert.deepEqual([...changed.hash],next.hash);
  assert.deepEqual((await f.govern('pool_by_creation',creation)).some,changed);
  const updated={...f,govern};
  await batch(updated,3n,2,1);
  await batch(updated,4n,3,0);
  await batch(updated,5n,1,0,operator);
  const delegate=client(pic,id,next.wire,operator);
  assert.equal((await delegate('metadata')).mode,1);
  assert.equal((await delegate('pool_terms')).orders,false);
  assert.equal((await delegate('pool_terms')).role,0);
  await denyReverse(updated,successor);
  await f.retire();
  console.log('Retained creator receipts, freeze and history. One pin update and three new observations.',guarded,current.wasmSha256,previous,successor);
  return 'Populated registry and pool upgraded. Old clients retain authority boundaries, history and creator wallet.';
}
