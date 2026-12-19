// Local PocketIC only. The runner supplies and verifies the primary
// image. Additional fixtures receive those exact bytes and constructor.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import {installerBatch} from './batch.mjs';

export const args=()=>[null];
const named=s=>Principal.selfAuthenticating(Buffer.from('roster-test/'+s));
const bytes=p=>p.toUint8Array();
const hash=b=>createHash('sha256').update(b).digest();
const registry=named('registry'),approver=named('reviewer'),alternate=named('alternate');
const [a,b,c,d,other]=['a','b','c','d','other'].map(named);
const SET='set_installer_admins', READ='read_installer_roster', HISTORY='read_installer_rotation';
const results=r=>r.rows.map(x=>x.status);
const lost=()=>{throw Error('simulated dropped reply');};

export async function seed(ctx) {
  const {baseline:image,pic,sender,canisterId}=ctx;
  const {wire,wasmSha256:wasm}=image;
  const network=hash(new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId)))).toString('hex');
  assert.equal(hash(image.wasm).toString('hex'),wasm);
  const ids=[canisterId], clockState={value:100}, clock=()=>clockState.value;
  // 16 installers and a separate factory refusal. No controllers are
  // added to any existing service. All instances are discarded by the CLI.
  for(let i=1;i<=16;i++) {
    const id=await pic.createCanister({sender,controllers:[sender,other],cycles:100000000000000n});
    assert.equal((await pic.getCanisterSubnetId(id)).toText(),(await pic.getCanisterSubnetId(canisterId)).toText());
    assert.equal(hash(image.wasm).toString('hex'),wasm);
    await pic.installCode({sender,canisterId:id,wasm:image.wasm,arg:image.constructor.encode([null])});
    ids.push(id);
  }
  assert.equal(new Set(ids.map(p=>p.toText())).size,ids.length);
  const call=(i,who=sender)=>async(id,...args)=>{
    const m=wire[id],request={canisterId:ids[i],sender:who,method:id,arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode==='query'?pic.queryCall(request):pic.updateCall(request)));
  };
  const writes=ids.map(()=>[]), stats=[], hooks=ids.map(()=>({}));
  const targets=[];
  for(const [i,service] of ids.entries()) {
    const reviewer=i===1?alternate:approver;
    assert.equal(await call(i)('configure',bytes(registry),i===16?1:2,bytes(a),bytes(b),bytes(reviewer)),0);
    const actor={network,wasm,registry,approver:reviewer,role:2,principal:sender,canisterId:service,wire,
      async update(method,arg) {
        assert.ok([READ,HISTORY,SET].includes(method));
        if(method===SET && hooks[i].before) await hooks[i].before(arg);
        const before=await pic.getCyclesBalance(service);
        const reply=await pic.updateCall({sender,canisterId:service,method,arg});
        const cycles=before-await pic.getCyclesBalance(service);
        assert.ok(Number.isSafeInteger(cycles) && cycles>0);
        stats.push({method,request:arg.byteLength,reply:reply.byteLength,cycles});
        if(method===SET) {
          writes[i].push({bytes:Uint8Array.from(arg),code:wire[SET].decodeResponse(reply)});
          if(hooks[i].after) await hooks[i].after();
        }
        return reply;
      }};
    targets.push({service,wasm,approver:reviewer,role:2,actor});
  }
  const session=(indices,signer=sender)=>installerBatch({
    clock,network,signer,registry,targets:indices.map(i=>targets[i]),
  });
  const review=(indices,pair=[c,b])=>session(indices).review(indices.map(i=>
    ({service:ids[i],uploaders:pair})),clockState.value+100);
  const roster=async i=>(await call(i)(READ)).some;
  const receipt=async(i,n)=>(await call(i)(HISTORY,n))?.some;
  const revisions=async()=>[...await Promise.all([roster(0),roster(1)])].map(r=>r.revision);
  const count=()=>writes.reduce((sum,w)=>sum+w.length,0);
  const tiny=Uint8Array.of(0,97,115,109,1,0,0,0);
  const upload=(i,who,n)=>call(i,who)('upload_wasm_chunk',n,hash(tiny),tiny.length,0,tiny);
  const activate=(i,who,n,v)=>call(i,who)('activate_wasm',n,hash(tiny),bytes(registry),2,v);

  // Retain a prior image. One sealed upload belongs to a revoked
  // uploader, the other pending session belongs to a retained uploader.
  assert.equal(await upload(0,a,1n),0);
  assert.equal(await call(0,a)('combine_wasm_chunks',1n),0);
  assert.equal(await activate(0,approver,1n,1n),0);
  assert.equal(await upload(0,a,2n),0);
  assert.equal(await call(0,a)('combine_wasm_chunks',2n),0);
  assert.equal(await upload(1,b,1n),0);
  const first=await call(0)('release_manifest',1n);
  await assert.rejects(call(1,a)(READ),/controller/);
  await assert.rejects(review([0,16]),/installer/);
  const ix=[0,1],p=await review(ix);
  assert.match(session(ix).describe(p.snapshot),/Removing this uploader freezes this session/);
  assert.deepEqual(JSON.parse(p.snapshot).tasks.map(t=>t.staging),['approver must clear','retained']);
  await assert.rejects(session(ix).apply(p.snapshot+' ',p.digest),/approval/);
  assert.equal((await call(1)('set_dispatch_paused',true)).paused,true);
  assert.deepEqual(results(await session(ix).apply(p.snapshot,p.digest)),['ready','paused']);
  assert.equal(count(),0);
  assert.equal((await call(1)('set_dispatch_paused',false)).paused,false);
  hooks[0].after=lost;
  assert.deepEqual(results(await session(ix).apply(p.snapshot,p.digest)),['unconfirmed','ready']);
  assert.deepEqual(await revisions(),[1,0]);
  assert.equal((await roster(0)).blocked,true);
  assert.equal(await activate(0,approver,2n,2n),3);
  assert.equal(await call(0,a)('clear_chunks',2n,8,true),3);
  assert.equal(await call(0,c)('clear_chunks',2n,8,true),3);
  assert.equal(await call(0,c)('combine_wasm_chunks',2n),3);
  assert.equal(await call(0,c)('activate_wasm',2n,hash(tiny),bytes(registry),2,2n),3);
  await assert.rejects(review([0],[a,b]),/clear abandoned/);
  const stored=JSON.parse(JSON.stringify(p));
  assert.equal((await call(0)('set_dispatch_paused',true)).paused,true);
  const frozen=await session(ix).apply(stored.snapshot,stored.digest);
  assert.deepEqual(results(frozen),['paused','ready']);
  assert.equal(frozen.rows[0].receipt.revision,1);
  assert.equal(count(),1);
  assert.equal((await call(0)('set_dispatch_paused',false)).paused,false);
  const pending=await session(ix).inspect(stored.snapshot,stored.digest);
  assert.deepEqual(results(pending),['confirmed','ready']);
  assert.equal(count(),1);
  assert.equal(pending.rows[0].receipt.changeSha256,hash(writes[0][0].bytes).toString('hex'));
  assert.equal((await session(ix).apply(stored.snapshot,stored.digest)).outcome,'complete');
  assert.equal((await session(ix).apply(stored.snapshot,stored.digest)).outcome,'complete');
  assert.deepEqual(await revisions(),[1,1]);
  assert.equal(count(),2);
  assert.equal((await roster(1)).blocked,false);
  assert.equal(await call(1,b)('combine_wasm_chunks',1n),0);
  assert.equal(await activate(1,alternate,1n,1n),0);
  assert.equal(await call(0,approver)('clear_chunks',2n,8,true),0);
  assert.equal(await upload(0,a,3n),3);
  assert.equal(await upload(0,c,3n),0);
  assert.equal(await call(0,c)('combine_wasm_chunks',3n),0);
  assert.equal(await activate(0,approver,3n,2n),0);
  assert.deepEqual(await call(0)('release_manifest',1n),first);
  const old=await receipt(0,1);
  assert.deepEqual(old.by,bytes(sender));
  assert.deepEqual(Uint8Array.from(wire[SET].encodeRequest([old.change])),writes[0][0].bytes);
  assert.equal(await call(0)(SET,old.change),8);

  // A new staging session starts after review and the second check, but
  // before the update commits. The service refuses this stale change.
  const second=await review(ix,[d,b]);
  delete hooks[0].after;
  hooks[0].before=async()=>assert.equal(await upload(0,c,4n),0);
  const changed=await session(ix).apply(second.snapshot,second.digest);
  assert.deepEqual(results(changed),['stale','ready']);
  assert.equal(changed.rows[0].code,2);
  assert.deepEqual(await revisions(),[1,1]);
  delete hooks[0].before;
  assert.equal(await call(0,c)('clear_chunks',4n,8,false),0);
  assert.equal((await session(ix).apply(second.snapshot,second.digest)).outcome,'stopped');
  const next=await review(ix,[d,b]);
  hooks[0].after=()=>{clockState.value=200;};
  assert.deepEqual(results(await session(ix).apply(next.snapshot,next.digest)),['confirmed','expired']);
  assert.deepEqual(await revisions(),[2,1]);
  assert.deepEqual(await receipt(0,1),old);
  assert.equal((await session(ix).inspect(p.snapshot,p.digest)).rows[0].status,'superseded');
  delete hooks[0].after;
  clockState.value=201;

  // A second controller commits identical service terms before our
  // submission. The receipt belongs to that controller, never to us.
  const raced=await review([1],[d,b]);
  hooks[1].before=async arg=>{
    const [arg0]=wire[SET].decodeRequest(arg);
    assert.equal(await call(1,other)(SET,arg0),0);
  };
  const stopped=await session([1]).apply(raced.snapshot,raced.digest);
  assert.equal(stopped.outcome,'stopped');
  assert.equal((await session([1]).inspect(raced.snapshot,raced.digest)).rows[0].status,'conflict');
  assert.deepEqual((await receipt(1,2)).by,bytes(other));
  delete hooks[1].before;

  // The host changes the actor on the second target between awaits.
  const shift=await review(ix,[a,b]);
  hooks[0].after=()=>{targets[1].actor.principal=other;};
  const shifted=await session(ix).apply(shift.snapshot,shift.digest);
  assert.equal(shifted.rows[0].reason,'binding');
  assert.deepEqual(await revisions(),[3,2]);
  delete hooks[0].after;
  targets[1].actor.principal=sender;
  assert.equal((await session(ix).apply(shift.snapshot,shift.digest)).outcome,'complete');
  assert.deepEqual(await revisions(),[3,3]);

  // A delayed request can still be in the transport after we resume.
  // Replay those exact saved bytes only after the retry has committed.
  let delayed;
  const late=await review([2]);
  hooks[2].before=arg=>{delayed=Uint8Array.from(arg);lost();};
  assert.equal((await session([2]).apply(late.snapshot,late.digest)).rows[0].status,'unconfirmed');
  delete hooks[2].before;
  assert.equal((await session([2]).apply(late.snapshot,late.digest)).outcome,'complete');
  assert.deepEqual(writes[2][0].bytes,delayed);
  const oldReply=await pic.updateCall({sender,canisterId:ids[2],method:SET,arg:delayed});
  assert.equal(wire[SET].decodeResponse(oldReply),8);
  assert.equal((await roster(2)).revision,1);
  assert.equal(await receipt(2,2),undefined);

  // Exercise the configured maximum and count just the review and commit
  // passes. Session high and active versions need not match across peers.
  const page=Array.from({length:16},(_,i)=>i);
  const start=stats.length,initial=count();
  const full=await review(page,[c,d]);
  const applied=await session(page).apply(full.snapshot,full.digest);
  assert.equal(applied.outcome,'complete');
  assert.equal(applied.confirmed,16);
  assert.equal(count()-initial,16);
  const fullRun=stats.slice(start);
  assert.equal(fullRun.filter(s=>s.method===SET).length,16);
  assert.equal((await session(page).apply(full.snapshot,full.digest)).outcome,'complete');
  assert.equal(count()-initial,16);
  for(const [i,r] of applied.rows.entries()) {
    assert.equal(r.receipt.revision,i<2?4:i===2?2:1);
    assert.deepEqual((await receipt(i,r.receipt.revision)).by,bytes(sender));
    assert.deepEqual((await roster(i)).first,bytes(c));
  }
  assert.deepEqual(await receipt(0,1),old);
  assert.deepEqual(await call(0)('release_manifest',1n),first);
  const metrics={wasm,installed:17,batchSize:16,calls:fullRun.length,
    planBytes:Buffer.byteLength(full.snapshot),peakRequest:Math.max(...stats.map(s=>s.request)),
    peakReply:Math.max(...stats.map(s=>s.reply)),cycles:fullRun.reduce((sum,s)=>sum+s.cycles,0),
    firstRevision:4,originalRetained:true,staleAtCommit:true,restart:true,otherSigner:true,lateReplay:true};
  console.log('INSTALLER_BATCH',JSON.stringify(metrics));
}
