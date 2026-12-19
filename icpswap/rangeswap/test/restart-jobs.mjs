// The activated market has one converted order. Its normal deadline is
// independent of any maintenance hint from the controller.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {market, pulse} from './automation.mjs';
import {request} from './payouts.mjs';
import {alice, bob, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const wake = async (call, probe = false) => {
  const {order_wake, payout_wake, fees_verified} = await call('force_restart_jobs',probe);
  return [order_wake,payout_wake,fees_verified];
};
const quiet = [false,false,false];
const order = [true,false,false];
const fees = [false,false,true];

async function keepDeadline(f) {
  const {pic,desk,admin,right,left,as}=f;
  await assert.rejects(wake(as(Principal.anonymous()),true),/controller required/);
  await assert.rejects(wake(desk,true),/controller required/);
  assert.equal(await admin('set_access',bob.toUint8Array(),3),true);
  await assert.rejects(wake(f.taker,true),/controller required/);
  await pic.tick(10);
  const records = (await admin('operator_health')).records;
  await pulse(pic,600);
  for(let i=0;i<3;i++) assert.deepEqual(await wake(admin),order);
  assert.equal((await admin('operator_health')).records,records);
  await pulse(pic,500);
  const worker=await desk('active_worker');
  assert.ok(worker>0n,'the original selection deadline must survive');
  await left.changeFee(left.fee+1n);
  await pulse(pic,600);
  assert.deepEqual(await wake(admin,true),order);
  assert.equal((await desk('metadata')).fee0,left.fee,'never revoke the active ticket to reprice');
  assert.equal(await desk('active_worker'),worker);
  assert.deepEqual(await wake(admin),order);
  await pulse(pic,500);
  assert.equal(await desk('active_worker'),0n,'the original delivery deadline must survive');
  const op=await waitFor(pic,desk,4);
  assert.deepEqual([op.refund.gross,op.refund.state],[3044n,4]);
  assert.equal(await right.balance(alice),3044n-right.fee);
  await pic.tick(10);
  assert.deepEqual(await wake(admin),quiet);
  const end=await admin('operator_health');
  assert.equal(end.ordered_turns,1);
  await pulse(pic,90_000);
  assert.equal((await admin('operator_health')).records,end.records);
  assert.equal(await right.balance(alice),3044n-right.fee);
}

async function heldAndUnknown(f) {
  const {pic,left,admin,taker}=f;
  await left.mint(bob,1000n+2n*left.fee);
  await left.approve(bob,1000n+left.fee);
  await left.fault(2);
  assert.equal(await taker('submit',request(f,3,1000n,2)),0);
  await waitFor(pic,taker,3,row=>row.funding.state===3);
  assert.equal(await admin('set_mode',2),true);
  assert.equal(await taker('reconcile',3n,0),true);
  const held=await waitFor(pic,taker,3,row=>row.refund.state===1);
  assert.deepEqual([held.refund.execution,held.refund.gross],[null,1000n]);
  assert.deepEqual(await wake(admin,true),quiet);
  await pulse(pic);
  assert.deepEqual(await taker('operation',3n),held);
  assert.equal(await admin('set_access',bob.toUint8Array(),1),true);
  assert.equal(await admin('set_mode',1),true);
  assert.deepEqual(await wake(admin),quiet);
  await pulse(pic);
  assert.deepEqual(await taker('operation',3n),held);
  await left.fault(2);
  assert.equal(await admin('set_access',bob.toUint8Array(),0),true);
  assert.deepEqual(await wake(admin),[false,true,false]);
  const unknown=await waitFor(pic,taker,3,row=>row.refund.state===3);
  assert.equal((await taker('balances')).reserved0,1000n);
  const paid=await left.balance(bob), blocks=(await left.history()).log_length;
  assert.equal(paid,1000n-left.fee);
  for(let i=0;i<3;i++) assert.deepEqual(await wake(admin,true),quiet);
  await pulse(pic,91_000);
  assert.deepEqual(await taker('operation',3n),unknown);
  assert.equal((await left.history()).log_length,blocks);
  assert.equal(await taker('reconcile',3n,2),true);
  assert.equal((await waitFor(pic,taker,3)).refund.state,4);
  assert.equal(await left.balance(bob),paid);
  assert.equal((await taker('balances')).reserved0,0n);
}

async function probe(f) {
  const {admin,taker,left,right,pic}=f;
  const newLeft=left.fee+1n, newRight=right.fee+2n;
  assert.equal(await admin('set_mode',1),true);
  await left.changeFee(newLeft);
  await right.changeFee(newRight);
  assert.equal(await taker('submit',request(f,3,100n)),0);
  const refused=await waitFor(pic,taker,3,row=>row.output.state===7);
  await pic.tick(12);
  const before=await admin('operator_health');
  assert.deepEqual(await wake(admin),quiet);
  assert.equal((await taker('metadata')).fee0,left.fee);
  assert.equal((await admin('set_dispatch_paused',true)).paused,true);
  assert.deepEqual(await wake(admin,true),quiet);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  assert.deepEqual(await wake(admin,true),fees);
  const meta=await taker('metadata');
  assert.deepEqual([meta.fee0,meta.fee1],[newLeft,newRight]);
  assert.deepEqual(await wake(admin,true),fees);
  const after=await admin('operator_health');
  assert.equal(after.fee_changes,before.fee_changes+1);
  assert.equal(after.epoch,before.epoch+1n);
  assert.equal(after.records,before.records+1n);
  assert.deepEqual(await taker('operation',3n),refused);
  assert.equal((await taker('balances')).reserved0,100n);
  assert.equal(await left.balance(bob),0n);
  await right.changeFee(1_000_000_001n);
  await left.changeFee(newLeft+1n);
  assert.deepEqual(await wake(admin,true),quiet);
  const unchanged=await taker('metadata');
  assert.deepEqual([unchanged.fee0,unchanged.fee1],[newLeft,newRight]);
  assert.equal(await f.factory('retire_pool',1n),true);
  assert.deepEqual(await wake(admin,true),quiet);
  assert.deepEqual(await taker('operation',3n),refused);
}

async function changedDuringRead(ctx,f) {
  const {pic,pool,admin,left}=f;
  await left.changeFee(left.fee+1n);
  const m=ctx.baseline.wire.force_restart_jobs;
  const pending=await pic.client.submitCall({canisterId:pool,sender:ctx.sender,
    method:m.methodName,payload:m.encodeRequest([true])});
  // Queue both updates before a tick. The fee lookup yields and the mode
  // changes before either refreshed fee may commit.
  const mode=ctx.baseline.wire.set_mode;
  const change=await pic.client.submitCall({canisterId:pool,sender:ctx.sender,
    method:mode.methodName,payload:mode.encodeRequest([2])});
  const update=await pic.client.awaitCall(change);
  assert.equal(mode.decodeResponse(new Uint8Array(update.body)),true);
  const reply=await pic.client.awaitCall(pending);
  const result=m.decodeResponse(new Uint8Array(reply.body));
  assert.equal(result.order_wake,true);
  assert.equal(result.fees_verified,false);
  assert.equal((await admin('metadata')).fee0,left.fee);
  assert.deepEqual(await wake(admin,true),quiet);
}

async function inFlightAndRevoked(ctx) {
  const {pic,sender,baseline}=ctx;
  const f=await market(ctx);
  const {pool,left,right,admin,taker}=f;
  assert.equal(await admin('set_mode',1),true);
  await pic.tick(10);
  await left.delay(255);
  assert.equal(await taker('submit',request(f,3,100n)),0);
  const first=(await taker('operation',3n)).output;
  assert.equal(first.state,1);
  assert.equal(typeof first.execution.some,'bigint');
  assert.deepEqual(await wake(admin,true),quiet);
  for(let i=0;i<20 && (await taker('operation',3n)).output.state!==2;i++) await pic.tick(1);
  const live=await taker('operation',3n);
  assert.equal(live.output.state,2);
  assert.deepEqual(live.output.execution,first.execution);
  assert.ok((await admin('operator_health')).physical_calls>0);
  assert.deepEqual(await wake(admin,true),quiet);
  const final=await waitFor(pic,taker,3);
  assert.equal(final.output.state,4);
  assert.deepEqual(final.output.execution,first.execution);
  assert.equal(await left.balance(bob),100n-left.fee);
  await pulse(pic,90_000);
  assert.equal(await left.balance(bob),100n-left.fee);
  assert.equal((await admin('operator_health')).pending_operations,0);

  await left.changeFee(left.fee+1n);
  await pic.stopCanister({canisterId:right.id,sender});
  try {
    assert.deepEqual(await wake(admin,true),quiet);
    assert.equal((await admin('metadata')).fee0,left.fee);
  } finally { await pic.startCanister({canisterId:right.id,sender}); }
  const m=baseline.wire.force_restart_jobs;
  const ticket=await pic.client.submitCall({canisterId:pool,sender,method:m.methodName,payload:m.encodeRequest([true])});
  await pic.updateCanisterSettings({canisterId:pool,sender,controllers:[bob]});
  // Management messages in this PocketIC round revoke the caller before
  // its queued probe is admitted. No cached role can admit this request.
  await assert.rejects(pic.client.awaitCall(ticket),/controller required/);
  assert.equal((await taker('metadata')).fee0,left.fee);
  await assert.rejects(wake(admin,true),/controller required/);
  assert.equal((await wake(taker,true))[2],true);
  assert.equal((await taker('metadata')).fee0,left.fee+1n);
  await pic.updateCanisterSettings({canisterId:pool,sender:bob,controllers:[sender]});
}

export async function seed(ctx) {
  const {pic,canisterId,sender,baseline}=ctx;
  const m=baseline.wire.force_restart_jobs;
  const raw=await pic.updateCall({canisterId,sender,method:m.methodName,arg:m.encodeRequest([true])});
  assert.deepEqual(Object.values(m.decodeResponse(raw)),quiet);
  await keepDeadline(await market(ctx,false));
  await heldAndUnknown(await market(ctx));
  await probe(await market(ctx));
  await changedDuringRead(ctx,await market(ctx));
  await inFlightAndRevoked(ctx);
  return 'Controller wake preserved the order deadline, unknown transfers and fee holds. A stale fee probe could not commit.';
}
