// The local runner installs the registry and two ledger fixtures.
// Only the registry may create, install and pin the new pool here.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {seed as wallet, bytes, client, digest} from './wallet.mjs';
import {loadPool} from './rehearse.mjs';
export {args} from './wallet.mjs';

export async function provision(ctx, f, image, {deferPin=false}={}) {
  const {pic,canisterId}=ctx;
  const {a,govern,staff,gov}=f;
  const {wasm,hash}=image;
  const chunks=[];
  for(let i=0;i<wasm.length;i+=524288) chunks.push(new Uint8Array(wasm.subarray(i,i+524288)));
  assert.ok(chunks.length>1 && chunks.length<=8);
  const manifest=chunks.map(part=>[...Buffer.from(digest(part),'hex')]);
  const release=['approve_release',1n,hash,wasm.length,manifest];
  assert.equal(await govern('approve_hash',hash),0);
  assert.equal(await staff(...release),3);
  assert.equal(await staff('validate_release',...release.slice(1)),3);
  assert.equal(await govern('validate_release',...release.slice(1)),0);
  assert.equal(await govern(...release),0);
  const approved=(await govern('release_status')).some;
  assert.equal(approved.version,1n);
  assert.equal((await govern('service_info')).release_active,true);
  assert.equal(await govern('validate_release',...release.slice(1)),1);
  assert.equal(approved.size,wasm.length);
  assert.deepEqual([...approved.hash],hash);
  assert.deepEqual(approved.hashes.map(h=>[...h]),manifest);
  assert.equal(await govern(...release),1);
  assert.equal(await a('provision',1n,1n,7),3);
  assert.equal(await govern('provision',1n,2n,7),2);
  assert.equal(await govern('provision',1n,1n,7),0);
  const job=async()=> (await govern('provision_status',1n)).some;
  const first=await job();
  assert.equal(first.phase,2);
  assert.ok(first.cycles>0n);
  const id=Principal.fromUint8Array(first.target);
  const status=async()=>{
    const reply=await pic.updateCall({sender:gov,canisterId:Principal.managementCanister(),
      targetSubnetId:await pic.getCanisterSubnetId(id),method:'canister_status',
      arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:id}])});
    const settings=IDL.Record({controllers:IDL.Vec(IDL.Principal)});
    return IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),settings,version:IDL.Nat64})],reply)[0];
  };
  const blank=await status();
  assert.deepEqual(blank.module_hash,[]);
  assert.deepEqual(blank.settings.controllers.map(x=>x.toText()).sort(),[gov.toText(),canisterId.toText()].sort());
  assert.equal(await govern('provision',1n,1n,7),9);
  assert.equal(await govern('provision',2n,1n,7),6);
  assert.equal(await govern('set_token',bytes(id),1n,true),1);
  assert.equal(await govern('approve_release',2n,hash,wasm.length,manifest),6);
  assert.deepEqual(await job(),first);
  assert.equal(await govern('install_pool',1n),2);
  const bad=chunks[0].slice();
  bad[7]^=1;
  assert.equal(await govern('upload_part',1n,0,bad),1);
  assert.equal(await govern('upload_part',1n,1,chunks[1]),2);
  assert.equal(await staff('upload_part',1n,0,chunks[0]),3);
  for(const [i,chunk] of chunks.entries()) {
    assert.equal(await govern('upload_part',1n,i,chunk),0);
    assert.equal((await job()).next,i+1);
    assert.equal(await govern('upload_part',1n,i,chunk),2);
  }
  assert.equal(await govern('approve_hash',hash.map((b,i)=>i===0?b^1:b)),0);
  assert.equal(await govern('install_pool',1n),4);
  assert.deepEqual((await status()).module_hash,[]);
  assert.equal(await govern('approve_hash',hash),0);
  assert.equal(await staff('install_pool',1n),3);
  const control={canisterId:id,sender:gov};
  await pic.updateCanisterSettings({...control,controllers:[gov,canisterId,ctx.sender]});
  assert.equal(await govern('install_pool',1n),4);
  assert.deepEqual((await status()).module_hash,[]);
  await pic.updateCanisterSettings({...control,controllers:[gov,canisterId]});
  if(deferPin) {
    // Management can install code on a stopped canister. The registry pin
    // must fail until it starts. Retain the uncertain job through KEEP.
    await pic.stopCanister(control);
    try {
      assert.equal(await govern('install_pool',1n),10);
      const held=await job();
      const installed=await status();
      assert.equal(held.phase,4);
      assert.deepEqual([...installed.module_hash[0]],hash);
      assert.ok(installed.version>held.before);
      assert.equal((await govern('metadata')).available,0);
      assert.equal(await govern('install_pool',1n),2);
      assert.equal(await staff('recover_provision',1n),3);
      assert.equal(await govern('provision',1n,1n,7),9);
      assert.deepEqual(await job(),held);
      assert.equal((await status()).version,installed.version);
      return {id,held};
    } finally {
      await pic.startCanister(control);
    }
  }
  assert.equal(await govern('install_pool',1n),0);
  const done=await job();
  assert.equal(done.phase,5);
  assert.equal(done.version,1n);
  assert.equal(done.weight,7);
  assert.ok(done.after>done.before);
  const installed=await status();
  assert.deepEqual([...installed.module_hash[0]],hash);
  // Reactor maintenance may advance the version after the install receipt.
  // Stop this disposable pool to exclude timers while checking replays.
  assert.ok(installed.version>=done.after);
  await pic.stopCanister(control);
  const stopped=await status();
  assert.equal(await govern('install_pool',1n),2);
  assert.equal(await govern('provision',1n,1n,7),9);
  assert.equal((await status()).version,stopped.version);
  await pic.startCanister(control);
  assert.deepEqual(await job(),done);
  assert.equal((await govern('metadata')).available,1);
  assert.equal(await a('set_weight',bytes(id),8),3);
  assert.equal(await govern('set_weight',bytes(id),8),0);
  const [candidate]=await govern('candidates');
  assert.equal(candidate.weight,8);
  assert.equal(candidate.slot,0);
  assert.equal(candidate.approved,true);
  assert.deepEqual([...candidate.id],[...bytes(id)]);
  assert.deepEqual(await a('candidates'),[]);
  return id;
}

export async function seed(ctx) {
  const f=await wallet(ctx);
  const image=await loadPool();
  const id=await provision(ctx,f,image);
  const {b,x,y,expires,govern,gov}=f;
  const code=await b('issue',2n,x,y,3000,3n,expires);
  assert.equal(code.state,4);
  const activation=await b('create_pool',3n,code.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(activation.state,2);
  const pool=client(ctx.pic,id,image.wire,gov);
  const meta=await pool('metadata');
  assert.deepEqual([meta.inventory0,meta.inventory1,meta.tick,meta.mode],[0n,0n,0,1]);
  const [entry]=await b('pools',3,0n,32);
  assert.deepEqual([...entry.id],[...bytes(id)]);
  assert.equal(await govern('set_weight',bytes(id),8),8);
  assert.deepEqual(await govern('candidates'),[]);
  assert.equal(await govern('retire',entry.creation),true);
  assert.deepEqual(await b('pools',3,0n,32),[]);
  assert.equal((await b('wallet')).available,5n);
  console.log('Management creation, chunked install, pin, activation and retirement verified.',digest(image.wasm));
}
