// Installer role. Only real, read-back bytes from the active release are
// passed to the existing registry's local provisioning path.
import assert from 'node:assert/strict';
import {readImage,activateReviewed,clearReviewed} from '../read.mjs';
import {actor,alice,approver,bytes,guest,hashOf,initialize,peers,poolPin,registryPin,sha,stage,tag,upload,PART} from './fixtures.mjs';
export {args} from './fixtures.mjs';

export async function seed(ctx) {
  const {registry:reg,pool,install,wallet,provision}=await peers();
  const id=await install(ctx,reg.wasm,reg.arg);
  const remote={...ctx,canisterId:id,baseline:reg};
  const users=await wallet(remote);
  const {controller,a,b,reviewer,read,registry}=await initialize(ctx,id,2);
  const image=pool.wasm;
  const digest=hashOf(image);
  assert.equal(sha(image),poolPin);
  assert.equal(await upload(read,1n,image,0),3);
  assert.equal(await upload(reviewer,1n,image,0),3);
  assert.equal(await upload(a,1n,image,1),2);
  assert.equal(await upload(a,1n,image,0),0);
  assert.equal(await upload(a,1n,image,0),2);
  assert.equal(await upload(b,1n,image,1),3);
  assert.equal(await b('clear_chunks',1n,PART,false),3);
  assert.equal(await a('combine_wasm_chunks',1n),4);
  assert.equal(await read('get_staging_wasm',1n,0),null);
  assert.equal(await upload(a,1n,image,1),0);
  assert.equal(await a('clear_chunks',1n,PART,false),2);
  const partial={...tag(registry,2,1n,1n,image),received:2*PART,sealed:false};
  await assert.rejects(clearReviewed(reviewer,{...partial,received:PART}),/Staging changed/);
  assert.deepEqual(await clearReviewed(reviewer,partial),{state:'recorded'});
  assert.equal(await upload(a,1n,image,0),2);
  await stage(b,2n,image);
  assert.equal(await reviewer('clear_chunks',2n,image.length,false),2);
  assert.equal(await b('clear_chunks',2n,image.length,true),0);
  assert.equal(await read('get_staging_wasm',2n,0),null);
  assert.equal(await reviewer('activate_wasm',2n,digest,registry,2,1n),2);
  await stage(a,3n,image);
  const pins=tag(registry,2,3n,1n,image);
  const pre=await readImage(read,{...pins,kind:'staging'});
  assert.equal(Buffer.compare(pre.bytes,image),0);
  assert.equal(await reviewer('clear_chunks',2n,image.length,true),2);
  assert.equal(await reviewer('activate_wasm',2n,digest,registry,2,1n),2);
  assert.equal(await reviewer('activate_wasm',3n,digest,registry,1,1n),2);
  assert.equal(await reviewer('activate_wasm',3n,digest,bytes(alice),2,1n),2);
  assert.equal(await reviewer('activate_wasm',3n,hashOf(reg.wasm),registry,2,1n),5);
  assert.equal(await a('activate_wasm',3n,digest,registry,2,1n),3);
  assert.equal(await controller('activate_wasm',3n,digest,registry,2,1n),3);
  // Drop the reply. An exact resend has no second activation effect.
  let lost=0;
  const drop=async(...request)=>{
    const value=await reviewer(...request);
    if(request[0]!=='activate_wasm') return value;
    lost++;
    throw new Error('dropped acknowledgement');
  };
  assert.equal((await activateReviewed(drop,pins)).state,'uncertain');
  assert.equal(lost,1);
  assert.equal(await reviewer('activate_wasm',3n,digest,registry,2,1n),2);
  assert.equal(await read('get_staging_wasm',3n,0),null);
  const active=await readImage(read,pins);
  assert.equal(Buffer.compare(active.bytes,image),0);
  assert.deepEqual(active.parts,pre.parts);
  let interrupted=false;
  async function govern(name,...params){
    const code=await users.govern(name,...params);
    if(name==='upload_part' && code===0 && params[1]===0){
      const job=await users.govern('provision_status',1n);
      // A new staging session is disposable. The approved release and
      // the remote chunk store have entirely separate lifetimes.
      assert.equal(await upload(b,4n,image,0),0);
      assert.equal(await reviewer('clear_chunks',4n,PART,false),0);
      assert.deepEqual(await users.govern('provision_status',1n),job);
      assert.equal((await readImage(read,pins)).sha256,poolPin);
      interrupted=true;
    }
    return code;
  }
  const provisioned=await provision(remote,{...users,govern},{...pool,wasm:active.bytes},{deferPin:true});
  assert.equal(interrupted,true);
  assert.equal(provisioned.held.phase,4);
  assert.equal(await reviewer('clear_chunks',3n,image.length,true),2);
  await stage(b,5n,image);
  const state=(await read('release_state')).some;
  assert.equal(state.cleared,4n);
  assert.equal(state.version,1n);
  assert.equal(state.staged.some.session,5n);
  assert.deepEqual((await users.govern('provision_status',1n)).some,provisioned.held);
  assert.equal((await controller('set_dispatch_paused',true)).paused,true);
  assert.equal(await reviewer('clear_chunks',5n,image.length,true),7);
  console.log('PINNED',JSON.stringify({registry:registryPin,pool:poolPin,bytes:image.length,parts:active.parts.length,uncertain:provisioned.held.phase}));
  return {users,id,registry,pins,image,pool,provisioned,state};
}

export async function verify(ctx) {
  const {users,registry,pins,image,pool,provisioned,state}=ctx.state;
  const {govern,gov,b,x,y,expires}=users;
  for (const artifact of [ctx.baseline,ctx.current]) {
    const read=actor(ctx,guest,artifact);
    assert.deepEqual((await read('release_state')).some,state);
    const committed=await readImage(read,pins);
    assert.equal(Buffer.compare(committed.bytes,image),0);
    const sealed=await readImage(read,{...pins,kind:'staging',session:5n});
    assert.equal(Buffer.compare(sealed.bytes,image),0);
  }
  const reviewer=actor(ctx,approver,ctx.current);
  const view={...pins,session:5n,received:image.length,sealed:true};
  assert.deepEqual(await clearReviewed(reviewer,view),{state:'recorded'});
  assert.equal(await reviewer('activate_wasm',5n,hashOf(image),registry,2,2n),2);
  assert.deepEqual((await govern('provision_status',1n)).some,provisioned.held);
  assert.equal(await govern('install_pool',1n),2);
  assert.equal(await govern('recover_provision',1n),0);
  assert.equal(await govern('recover_provision',1n),2);
  const done=(await govern('provision_status',1n)).some;
  assert.equal(done.phase,5);
  assert.deepEqual(done.hash,provisioned.held.hash);
  assert.deepEqual(done.target,provisioned.held.target);
  const right=await b('issue',2n,x,y,3000,3n,expires);
  assert.equal(right.state,4);
  assert.equal((await b('create_pool',3n,right.ticket,[0n,1n<<32n,0n],expires)).state,2);
  const {client}=await peers();
  const meta=await client(ctx.pic,provisioned.id,pool.wire,gov)('metadata');
  assert.deepEqual([meta.inventory0,meta.inventory1,meta.tick],[0n,0n,0]);
  const read=actor(ctx,guest,ctx.baseline);
  assert.equal((await readImage(read,pins)).sha256,poolPin);
  console.log('RECOVERED',JSON.stringify({status:done.phase,release:1,registryId:ctx.state.id.toText(),target:provisioned.id.toText()}));
  return 'Both clients read all active and staged bytes after KEEP. Clearing staging preserved the uncertain registry job. Confirmed and activated the original pool once.';
}
