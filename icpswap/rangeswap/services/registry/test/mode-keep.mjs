// Populate the prior registry with an authorized delegated command before
// upgrading. After KEEP, both clients can inspect it, neither can repeat it.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {active} from './rehearse.mjs';
import {bytes,client} from './wallet.mjs';
export {args} from './wallet.mjs';
const actor=Principal.selfAuthenticating(new TextEncoder().encode('old/registry/admin'));
const nobody=bytes(Principal.anonymous());

export async function seed(ctx) {
  const {pic,canisterId,baseline,sender}=ctx;
  const {govern,creation,gov,id,wire}=await active(ctx);
  const admin=client(pic,canisterId,baseline.wire,actor);
  const controller=client(pic,canisterId,baseline.wire,sender);
  assert.equal(await govern('set_admins',[bytes(actor)],[]),0);
  const revision=(await govern('metadata')).changes;
  await pic.tick(12);
  const version=(await govern('pool_profile',creation)).some.version;
  const request=[1n,revision,2,0,nobody,[creation],[version]];
  assert.equal(await admin('execute_batch',...request),0);
  const receipt=(await admin('batch_status',1n)).some;
  const observed=(await admin('batch_observation',1n,0)).some;
  assert.deepEqual([...receipt.states],[3]);
  assert.equal(observed.observed.some,observed.floor);
  const pool=client(pic,id,wire,gov);
  assert.equal((await pool('metadata')).mode,0);
  assert.equal(await pool('set_mode',2),true);
  const paused=await controller('set_dispatch_paused',true);
  assert.ok(paused.paused && paused.pending_call_callbacks===0n && paused.pending_timer_callbacks===0);
  return {request,receipt,observed,gov,creation,revision,pool};
}

export async function verify({pic,canisterId,baseline,current,state}) {
  const {request,receipt,observed,gov,creation,revision,pool}=state;
  const govern=client(pic,canisterId,current.wire,gov);
  for(const image of [baseline,current]) {
    const admin=client(pic,canisterId,image.wire,actor);
    assert.deepEqual((await admin('batch_status',1n)).some,receipt);
    assert.deepEqual((await admin('batch_observation',1n,0)).some,observed);
    assert.equal(await admin('execute_batch',...request),3);
    const version=(await govern('pool_profile',creation)).some.version;
    const release=[2n,revision,2,0,nobody,[creation],[version]];
    assert.equal(await admin('validate_batch',...release),0);
    assert.equal(await admin('execute_batch',...release),3);
    assert.equal(await admin('batch_status',2n),null);
    assert.equal((await pool('metadata')).mode,2);
  }
  const version=(await govern('pool_profile',creation)).some.version;
  assert.equal(await govern('execute_batch',2n,revision,2,1,nobody,[creation],[version]),0);
  assert.equal((await pool('metadata')).mode,1);
  assert.deepEqual((await govern('batch_status',1n)).some,receipt);
  return 'Former delegated receipt and cursor preserved across KEEP. Only governance released mode 2.';
}
