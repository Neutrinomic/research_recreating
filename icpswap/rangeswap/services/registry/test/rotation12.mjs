// Exercise all reviewed routes into build 12 against the registry and
// management canister. Preserve the LP and the original activation throughout.
import assert from 'node:assert/strict';
import {loadPool} from './rehearse.mjs';
import {client,digest,bytes} from './wallet.mjs';
import {complete,exact,pause,populate,stage,prepare as earlier,verify as retained} from './rotation11.mjs';
export {args} from './wallet.mjs';

const previousRegistry='17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a';
const paths={
  fresh:[process.env.RANGESWAP_C12,'14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a'],
  direct:[process.env.RANGESWAP_U1112,'e8152a649ca122a5501923fff552b51d773d3de4432feface2b7ac38c0775f25'],
  single:[process.env.RANGESWAP_U101112,'bb9fa5634cac3ddccada8f21fd3749586ffd273d061099d45f45c51827741270'],
  linked:[process.env.RANGESWAP_U91112,'4707dffed11b9b0306ca7915ffc849f0212a1267fc883318698b5bfabdfa873e'],
};
async function image(path) {
  const [dir,sha]=paths[path];
  assert.ok(dir,'Missing verified build 12 directory for '+path);
  const peer=await loadPool(dir);
  assert.equal(digest(peer.wasm),sha);
  assert.equal(peer.wire.configure,undefined);
  return peer;
}

async function origin(ctx,path) {
  if(path==='direct') {
    const firstImage=await exact('candidate11');
    return {...await populate(ctx,firstImage,1),firstImage,next:firstImage};
  }
  assert.ok(path==='single' || path==='linked');
  const state=await earlier(ctx,path,false);
  const {f,method,revision,next}=state;
  assert.equal(await f.govern(...method,revision),0);
  assert.deepEqual([...(await f.govern('pool_profile',f.creation)).some.hash],next.hash);
  assert.deepEqual([...(await f.govern('pool_by_creation',f.creation)).some.hash],next.hash);
  return state;
}

export async function prepare(ctx,path,keep,drift=false) {
  if(keep) assert.equal(ctx.baseline.wasmSha256,previousRegistry);
  const next=await image(path);
  const state=await origin(ctx,path);
  const {f,next:previous}=state;
  const {id,gov,govern,creation}=f;
  const pin=(await govern('pool_by_creation',creation)).some;
  if(drift) {
    // Restore the exact controller set *before* upgrading. A status-only
    // implementation would now mistake the gap for a continuous chain.
    for(const controllers of [[gov,ctx.canisterId,ctx.sender],[gov,ctx.canisterId]]) {
      await ctx.pic.updateCanisterSettings({canisterId:id,sender:gov,controllers});
    }
  }
  const {method,revision}=await stage(ctx,state,previous,next);
  assert.equal(await govern('retire',creation),false);
  if(keep || drift) {
    assert.equal(await govern(...method,revision),4);
    assert.deepEqual((await govern('pool_by_creation',creation)).some,pin);
    assert.equal((await govern('metadata')).changes,revision);
  }
  if(keep) await pause(client(ctx.pic,ctx.canisterId,ctx.baseline.wire,ctx.sender));
  return {...state,path,method,pin,revision,previous,next,pool:bytes(id)};
}

export async function verify(ctx) {
  const {state,pic,current,canisterId}=ctx;
  const {path,method,revision,f,pin,next}=state;
  const govern=client(pic,canisterId,current.wire,f.gov);
  assert.equal((await govern('metadata')).changes,revision);
  // A fresh binary or either other KEEP artifact must remain ineligible
  // even when approved by governance. Re-pin the exact target afterwards.
  let stamp=revision;
  for(const [route,[,sha]] of Object.entries(paths)) {
    if(route===path) continue;
    const hash=[...Buffer.from(sha,'hex')];
    assert.equal(await govern('approve_hash',hash),0);
    assert.equal(await govern(...method.slice(0,4),hash,++stamp),4);
    assert.deepEqual((await govern('pool_by_creation',f.creation)).some,pin);
    assert.equal((await govern('metadata')).changes,stamp);
  }
  assert.equal(await govern('approve_hash',next.hash),0);
  return retained({...ctx,state:{...state,revision:stamp+1}});
}

export async function fresh(ctx) {
  const next=await image('fresh');
  const state=await populate(ctx,next,1);
  return complete(ctx.pic,{...state,path:'fresh12'},next,next);
}
export async function installed(ctx,path) {
  const state=await prepare(ctx,path,false);
  return verify({...ctx,state,current:ctx.baseline});
}
export async function drift(ctx) {
  const {previous,next}=await prepare(ctx,'linked',false,true);
  console.log('Refused restored controllers before the third KEEP.',digest(previous.wasm),digest(next.wasm));
}
