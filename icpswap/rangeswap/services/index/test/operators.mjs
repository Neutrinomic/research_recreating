// Role changes, callback invalidation and retention on a populated PocketIC catalog.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,named} from '../../../test/rehearse.mjs';
import {seed as populate,verify as resume} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';
const bytes=p=>p.toUint8Array();
const anonymous=Principal.anonymous();
export async function seed(ctx) {
  const {baseline,call,callAs,pic,sender,canisterId}=ctx;
  const invoke=(name,...args)=>call(baseline,name,...args);
  const admin=(name,...args)=>callAs(alice,baseline,name,...args);
  const pub=(name,...args)=>callAs(anonymous,baseline,name,...args);
  const service=await pub('service_info');
  assert.equal(service.version,'0.1.0');
  assert.equal(await pub('get_version'),service.version);
  assert.deepEqual(service.catalog,bytes(canisterId));
  assert.equal(service.admin_revision,0n);
  assert.ok(service.ic_version>0n && service.cycles>0n);
  const cycles=await pub('cycle_info');
  assert.ok(cycles.balance>0n);
  assert.equal(cycles.available,0n);
  assert.deepEqual(await pub('get_admins'),[]);
  const worker=named('catalogWorker');
  const admins=[bytes(alice),bytes(bob),bytes(worker)];
  const invalid=[[bytes(anonymous)],[bytes(Principal.managementCanister())],
    [bytes(canisterId)],[bytes(sender)],[admins[0],admins[0]],
    Array.from({length:9},(_,i)=>bytes(named('catalog'+i)))];
  for (const list of invalid) {
    for (const method of ['validate_admins','set_admins']) {
      assert.equal(await invoke(method,0n,list),1);
    }
  }
  assert.equal(await invoke('validate_admins',0n,admins),0);
  assert.equal(await invoke('validate_admins',0n,invalid.at(-1).slice(0,8)),0);
  assert.deepEqual(await pub('get_admins'),[]);
  assert.deepEqual(await pub('admin_changes',0n,32),[]);
  // Also checks controller-only access before a grant.
  const state=await populate(ctx);
  const {pool}=state;
  assert.equal(await invoke('set_admins',0n,admins),0);
  assert.equal(await invoke('set_admins',0n,admins),2);
  assert.equal(await invoke('validate_admins',0n,[]),2);
  assert.deepEqual(await pub('get_admins'),admins);
  for (const [method,...args] of [
    ['validate_admins',1n,[]],['set_admins',1n,[]],['register',pool,bytes(anonymous)],['acknowledge',pool,2n]
  ]) await assert.rejects(admin(method,...args),/controller required/);
  assert.equal(await admin('refresh',bytes(sender),2),false);
  assert.equal(await admin('ingest',bytes(sender),2),false);

  // Queue both ingress calls before the first tick. On the pinned PocketIC
  // scheduler the worker enters first. A normal false reply (rather than
  // rejection at the guard) distinguishes invalidation during its peer read.
  const m=baseline.wire.refresh;
  const set=baseline.wire.set_admins;
  const revoke=await pic.client.submitCall({canisterId,sender,
    method:set.methodName,payload:set.encodeRequest([1n,[]])});
  const pending=await pic.client.submitCall({canisterId,sender:worker,
    method:m.methodName,payload:m.encodeRequest([pool,8])});
  const delayed=await pic.client.awaitCall(pending);
  const done=await pic.client.awaitCall(revoke);
  assert.equal(set.decodeResponse(new Uint8Array(done.body)),0);
  assert.equal(m.decodeResponse(new Uint8Array(delayed.body)),false);
  assert.deepEqual((await pub('metadata',pool)).some,state.checkpoint);
  assert.deepEqual(await pub('get_admins'),[]);
  await assert.rejects(admin('ingest',pool,1),/controller required/);
  await assert.rejects(admin('refresh',pool,1),/controller required/);
  assert.equal(await invoke('set_admins',2n,[bytes(alice)]),0);
  assert.equal(await admin('ingest',pool,8),true);
  assert.equal(await admin('refresh',pool,1),true);
  state.checkpoint=(await invoke('metadata',pool)).some;
  state.totals=(await invoke('totals',pool)).some;
  assert.equal(state.checkpoint.cursor,2n);
  assert.equal(state.totals.saved,1n);
  await assert.rejects(callAs(bob,baseline,'refresh',pool,1),/controller required/);
  const changes=await pub('admin_changes',0n,32);
  assert.equal(changes.length,3);
  assert.deepEqual(changes.map(r=>r.admins),[admins,[],[bytes(alice)]]);
  for (const [i,row] of changes.entries()) {
    assert.equal(row.revision,BigInt(i+1));
    assert.equal(row.expected,BigInt(i));
    assert.deepEqual(row.actor,bytes(sender));
    assert.deepEqual(row.catalog,bytes(canisterId));
    assert.ok(row.at>0n);
  }
  assert.deepEqual(await pub('admin_changes',1n,1),[changes[1]]);
  assert.deepEqual(await pub('admin_changes',0n,0),[]);
  assert.deepEqual(await pub('admin_changes',(1n<<64n)-1n,1),[]);
  return {...state,changes};
}
export async function verify(ctx) {
  const {call,callAs,current,state}=ctx;
  assert.deepEqual(await call(current,'admin_changes',0n,32),state.changes);
  assert.deepEqual(await call(current,'get_admins'),[bytes(alice)]);
  assert.equal((await call(current,'service_info')).admin_revision,3n);
  await resume(ctx);
  assert.equal(await callAs(alice,current,'refresh',state.pool,8),true);
  assert.equal(await call(current,'set_admins',3n,[]),0);
  await assert.rejects(callAs(alice,current,'ingest',state.pool,1),/controller required/);
  assert.equal(await call(current,'refresh',state.pool,8),true);
  return 'KEEP retained the grants, audit trail and staged LP scan. Controller reset removed all delegated access.';
}
