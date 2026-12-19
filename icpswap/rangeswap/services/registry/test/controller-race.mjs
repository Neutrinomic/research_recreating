// The same principal is already an admin when a local fixture temporarily
// grants and then revokes controller status during asynchronous execution.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {active} from './rehearse.mjs';
import {bytes,client} from './wallet.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  const {pic,sender,canisterId,baseline}=ctx;
  const {govern,creation,gov,id,wire}=await active(ctx);
  const admin=Principal.selfAuthenticating(new TextEncoder().encode('temporary/registry/controller'));
  const op=client(pic,canisterId,baseline.wire,admin);
  const pool=client(pic,id,wire,gov);
  assert.equal(await govern('set_admins',[bytes(admin)],[]),0);
  assert.equal(await pool('set_mode',2),true);
  const revision=(await govern('metadata')).changes;
  await pic.tick(12);
  const version=(await govern('pool_profile',creation)).some.version;
  const request=[1n,revision,2,0,bytes(Principal.anonymous()),[creation],[version]];
  const settings=controllers=>pic.updateCanisterSettings({canisterId,sender,controllers});
  const m=baseline.wire.execute_batch;
  let ticket;
  await settings([sender,admin]);
  try {
    ticket=await pic.client.submitCall({canisterId,sender:admin,method:m.methodName,payload:m.encodeRequest(request)});
    for(let n=0;n<40 && !(await govern('batch_status',1n));n++) await pic.tick(1);
    assert.deepEqual([...(await govern('batch_status',1n)).some.states],[1]);
  } finally {
    await settings([sender]);
  }
  const reply=await pic.client.awaitCall(ticket);
  assert.equal(m.decodeResponse(new Uint8Array(reply.body)),3);
  assert.deepEqual([...(await op('batch_status',1n)).some.states],[5]);
  assert.equal(await govern('batch_observation',1n,0),null);
  assert.equal((await pool('metadata')).mode,2);
  assert.equal((await govern('metadata')).changes,revision);
  const latest=(await govern('pool_profile',creation)).some.version;
  const current=[2n,revision,2,1,bytes(Principal.anonymous()),[creation],[latest]];
  assert.equal(await op('execute_batch',...current),3);
  assert.equal(await govern('execute_batch',...current),0);
  assert.equal((await pool('metadata')).mode,1);
  console.log('Controller removed after reservation. Delegated admin retained no mode authority, skipped the call and unlocked the target.');
}
