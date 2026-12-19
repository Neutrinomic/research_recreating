import assert from 'node:assert/strict';
import {alice} from '../../../test/rehearse.mjs';
import {verify as verifyDirectory} from './rehearse.mjs';
export {seed,args} from './rehearse.mjs';

// Seed and validate the same populated V1 directory through its original
// codec. The incoming image's new policy must start empty, even when
// the previous caller had valid ownership or visible preferences.
export async function verify(ctx) {
  const {current,call,callAs,state}=ctx;
  assert.deepEqual(await call(current,'get_admins'),[]);
  assert.deepEqual(await call(current,'admin_changes',0n,8),[]);
  assert.equal((await call(current,'service_info')).admin_revision,0n);
  await assert.rejects(callAs(alice,current,'refresh',state.pool,8),/controller required/);
  await verifyDirectory(ctx);
  assert.equal(await call(current,'set_admins',0n,[alice.toUint8Array()]),0);
  assert.equal(await callAs(alice,current,'ingest',state.pool,8),true);
  assert.deepEqual((await call(current,'get_admins')),[alice.toUint8Array()]);
  return 'The V1 index, preferences, staged cursor and pending receipt survived. A fresh scoped grant works on V2.';
}
