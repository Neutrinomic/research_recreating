// Local PocketIC. The payloads are never installed as executable code.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {actor,alice,approver,bob,bytes,guest,hashOf,initialize,stage,upload,PART} from './fixtures.mjs';
export {args} from './fixtures.mjs';
const assert=new Assert({strict:true,skipPrototype:true});
const named=i=>Principal.selfAuthenticating(Uint8Array.of(i));
const carol=named(3),other=named(4),registry=named(10);
const image=new Uint8Array(8*PART).fill(3);
image.set([0,97,115,109,1,0,0,0]);
const digest=hashOf(image);
const tiny=image.slice(0,8);
const propose=(roster,a,b)=>{
  const {limit,blocked,paused,...pin}=roster;
  return {...pin,next_first:bytes(a),next_second:bytes(b)};
};
const read=async client=>{
  const snapshot=await client('read_installer_roster');
  assert.deepEqual(await client('installer_roster'),snapshot);
  return snapshot.some;
};
const set=(client,proposal)=>client('set_installer_admins',proposal);
const receipt=async (client,n)=>{
  const record=await client('read_installer_rotation',n);
  assert.deepEqual(await client('installer_rotation',n),record);
  return record?.some??null;
};
const denied=async(client,q)=>{
  for (const args of [['installer_roster'],['read_installer_roster'],
      ['installer_rotation',1],['read_installer_rotation',1],['set_installer_admins',q]]) {
    await assert.rejects(client(...args),/controller required/);
  }
};

export async function seed(ctx) {
  const {controller,a,b,reviewer,read:guestRead}=await initialize(ctx,registry,2);
  // Fill all 16 image slots with a 4 MiB sealed upload in the last one.
  // An exact independent clear later releases only that staging slot.
  for(let n=1n;n<=15n;n++) {
    await stage(a,n,tiny);
    assert.equal(await reviewer('activate_wasm',n,hashOf(tiny),bytes(registry),2,n),0);
  }
  await stage(a,16n,image);
  const state=(await guestRead('release_state')).some;
  assert.equal(state.staged.some.sealed,true);
  assert.equal(state.version,15n);
  const approved=[];
  for(let n=1n;n<=15n;n++) approved.push(await guestRead('release_manifest',n));
  if (ctx.expectedRejection) {
    const next=propose(await read(controller),carol,bob);
    assert.equal(await set(controller,next),0);
    assert.equal((await read(controller)).blocked,true);
  } else assert.equal(ctx.baseline.wire.installer_roster,undefined);
  assert.equal((await controller('set_dispatch_paused',true)).paused,true);
  return {controller,a,b,reviewer,guestRead,state,approved};
}

async function unchanged(f,clients) {
  for(const client of clients){
    assert.deepEqual((await client('release_state')).some,f.state);
    for(let n=1n;n<=15n;n++) {
      assert.deepEqual(await client('release_manifest',n),f.approved[Number(n)-1]);
      assert.deepEqual((await client('get_release_wasm',n,0)).some,tiny);
    }
    for(let i=0;i<8;i++) {
      assert.deepEqual((await client('get_staging_wasm',16n,i)).some,image.slice(i*PART,(i+1)*PART));
    }
  }
}

export async function verify(ctx) {
  const f=ctx.state;
  const c=actor(ctx,ctx.sender,ctx.current),released=actor(ctx,guest,ctx.current);
  await unchanged(f,[f.guestRead,released]);
  const s=await read(c);
  assert.equal(s.paused,false);
  if (!ctx.previous.wire.installer_roster) {
    assert.deepEqual(s,{service:bytes(ctx.canisterId),registry:bytes(registry),approver:bytes(approver),
      revision:0,first:bytes(alice),second:bytes(bob),high:16n,version:15n,staged:f.state.staged,
      limit:65536,paused:false,blocked:false});
    for(const n of [0,1,65536,0xffffffff]) assert.equal(await receipt(c,n),null);
    const q=propose(s,carol,bob);
    for(const person of [guest,alice,bob,approver,registry,other]) {
      await denied(actor(ctx,person,ctx.current),q);
    }
    for(const who of [guest,approver,bob,registry,ctx.canisterId,Principal.managementCanister()]) {
      assert.equal(await set(c,{...q,next_first:bytes(who)}),1);
    }
    assert.equal(await set(c,propose(s,alice,bob)),1);
    assert.equal(await set(c,propose(s,bob,alice)),1);
    for(const patch of [{service:bytes(registry)},{registry:bytes(carol)},{approver:bytes(alice)},
        {first:bytes(bob)},{second:bytes(carol)},{high:0n},{version:14n},{staged:null},
        {revision:1},{revision:0xffffffff}]) assert.equal(await set(c,{...q,...patch}),2);
    for(const patch of [{session:15n},{uploader:bytes(bob)},{size:8},{received:PART},{sealed:false},
        {hash:hashOf(tiny)},{hash:new Uint8Array(31)}]) {
      assert.equal(await set(c,{...q,staged:{some:{...q.staged.some,...patch}}}),2);
    }
    const method=ctx.current.wire.set_installer_admins;
    const frame=method.encodeRequest([q]);
    assert.ok(frame.byteLength<512);
    for(const arg of [frame.slice(0,frame.length-2),new Uint8Array(513)]) {
      await assert.rejects(ctx.pic.updateCall({sender:ctx.sender,canisterId:ctx.canisterId,method:method.methodName,arg}));
    }
    assert.deepEqual(await read(c),s);
    assert.equal((await c('set_dispatch_paused',true)).paused,true);
    assert.equal(await set(c,q),7);
    assert.equal((await read(c)).paused,true);
    assert.equal((await c('set_dispatch_paused',false)).paused,false);
    // Receive no first result. Poll and echo to identify a committed attempt.
    await set(c,q);
    assert.deepEqual(await receipt(c,1),{revision:1,by:bytes(ctx.sender),change:q});
    assert.equal(await set(c,q),8);
    const blocked=await read(c);
    assert.deepEqual(blocked,{...s,revision:1,first:bytes(carol),blocked:true});
    const add=list=>ctx.pic.updateCanisterSettings({canisterId:ctx.canisterId,sender:ctx.sender,controllers:list});
    const second=actor(ctx,other,ctx.current);
    await add([ctx.sender,other]);
    try {
      assert.deepEqual(await read(second),blocked);
      assert.equal(await set(second,q),2);
    } finally {await add([ctx.sender]);}
    await denied(second,q);
    for(const [a,b] of [[alice,carol],[carol,alice]]) assert.equal(await set(c,propose(blocked,a,b)),3);
    assert.equal(await f.a('clear_chunks',16n,image.length,true),3);
    assert.equal(await f.reviewer('activate_wasm',16n,digest,bytes(registry),2,16n),3);
    assert.equal(await f.reviewer('clear_chunks',16n,image.length,false),2);
    await unchanged(f,[f.guestRead]);
    f.blocked=blocked;
    f.q=q;
    assert.equal((await c('set_dispatch_paused',true)).paused,true);
    return 'Migrated fifteen approvals and a sealed 4 MiB upload. Revoked its owner. No approver publish or regrant before cleanup.';
  }

  assert.deepEqual(s,f.blocked);
  assert.equal(await set(c,f.q),8);
  assert.deepEqual(await receipt(c,1),{revision:1,by:bytes(ctx.sender),change:f.q});
  // Old approver can still release the blocked session after another KEEP.
  assert.equal(await f.reviewer('clear_chunks',16n,image.length,true),0);
  const restored=propose(await read(c),alice,bob);
  assert.equal(await set(c,restored),0);
  assert.equal(await set(c,f.q),8);
  assert.equal(await set(c,{...f.q,next_second:bytes(other)}),2);
  assert.equal(await set(c,{...f.q,revision:2}),2);
  assert.equal((await read(c)).revision,2);
  assert.equal(await f.reviewer('activate_wasm',16n,digest,bytes(registry),2,16n),2);
  assert.equal(await upload(f.a,17n,image,0,digest),0);
  const keep=propose(await read(c),alice,carol);
  assert.equal(await set(c,keep),0);
  const stale=propose(await read(c),carol,bob);
  assert.equal(await upload(f.a,17n,image,1,digest),0);
  assert.equal(await set(c,stale),2);
  const revoke=propose(await read(c),carol,bob);
  assert.equal(await set(c,revoke),0);
  assert.equal(await upload(f.a,17n,image,2,digest),3);
  assert.equal(await f.a('combine_wasm_chunks',17n),3);
  assert.equal(await f.a('clear_chunks',17n,2*PART,false),3);
  const next=actor(ctx,carol,ctx.current);
  assert.equal(await upload(next,17n,image,2,digest),3);
  assert.equal(await f.reviewer('clear_chunks',17n,2*PART,false),0);
  await stage(next,18n,image);
  assert.equal(await next('activate_wasm',18n,digest,bytes(registry),2,16n),3);
  assert.equal(await f.reviewer('activate_wasm',18n,digest,bytes(registry),2,16n),0);
  assert.equal(await upload(f.b,19n,tiny,0),6);
  assert.deepEqual((await f.guestRead('release_state')).some.active.some.uploader,bytes(carol));
  assert.deepEqual((await f.guestRead('get_active_wasm',16n,7)).some,image.slice(7*PART));
  assert.deepEqual((await receipt(c,4)).change,revoke);
  for(let n=1n;n<=15n;n++) assert.deepEqual(await f.guestRead('release_manifest',n),f.approved[Number(n)-1]);
  return 'Recovered blocked staging after KEEP. Replayed revision one after returning to the first pair. Released a second partial upload, activated version sixteen once and retained all prior approvals.';
}

export async function rollback(ctx) {
  const f=ctx.state;
  await unchanged(f,[f.guestRead]);
  const s=await read(f.controller);
  assert.deepEqual([s.paused,s.blocked,s.revision],[true,true,1]);
  assert.equal((await f.controller('set_dispatch_paused',false)).paused,false);
  assert.equal(await f.reviewer('activate_wasm',16n,digest,bytes(registry),2,16n),3);
  assert.equal(await f.reviewer('clear_chunks',16n,image.length,true),0);
  assert.equal(await set(f.controller,propose(await read(f.controller),alice,bob)),0);
  assert.equal((await read(f.controller)).revision,2);
  return 'Rejected predecessor code while retaining the revoked session, original receipt, approval history and dispatch pause. Retried cleanup and rotation.';
}
