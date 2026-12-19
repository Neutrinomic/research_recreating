// Rehearse a populated same-image KEEP with an unresolved physical effect.
// The ledger has already committed it. Never send that transfer again.
import assert from 'node:assert/strict';
import {seed as wallet, client} from './wallet.mjs';
import {loadPool} from './rehearse.mjs';
import {provision} from './provision.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  const users=await wallet(ctx);
  const {controller,govern,a,b,alice,bob,gov,bank,x,y,expires}=users;
  const {held}=await provision(ctx,users,await loadPool(),{deferPin:true});
  const grant=await b('issue',2n,x,y,3000,3n,expires);
  assert.equal(grant.state,4);
  await bank.mint(alice,12n);
  await bank.approve(alice,10n);
  await bank.admin.set_fault(2);
  const request=['move_funds',6n,2,8n,2n,expires];
  const pending=await a(...request);
  assert.equal(pending.state,1);
  assert.equal(await bank.balance(ctx.canisterId),16n);
  assert.equal((await a('wallet')).available,0n);
  const operator=(await govern('metadata')).operator;
  assert.equal(await govern('set_policy',5n,false,false,operator),0);
  assert.equal((await controller('set_dispatch_paused',true)).paused,true);
  assert.equal((await b('move_funds',3n,3,5n,2n,expires)).code,6);
  assert.equal((await b('wallet')).available,5n);
  assert.equal((await b('operation',3n)).code,8);
  assert.deepEqual(await a(...request),pending);
  assert.equal((await controller('set_dispatch_paused',false)).paused,false);
  const paused=await controller('set_dispatch_paused',true);
  assert.equal(paused.paused,true);
  assert.equal(paused.pending_call_callbacks,0n);
  assert.equal(paused.pending_timer_callbacks,0);
  return {alice,bob,gov,held,request,pending,grant,expires,bank,x,y,policy:await govern('metadata')};
}

export async function verify({pic,canisterId,baseline,current,state}) {
  const {alice,bob,gov,held,request,pending,grant,expires,bank,x,y,policy}=state;
  for (const image of [baseline,current]) {
    const a=client(pic,canisterId,image.wire,alice);
    const b=client(pic,canisterId,image.wire,bob);
    assert.deepEqual(await a('metadata'),policy);
    assert.deepEqual(await a(...request),pending);
    assert.deepEqual(await b('operation',2n),grant);
    assert.equal((await b('wallet')).available,5n);
    assert.equal((await a('wallet')).available,0n);
    assert.equal((await b('issue',3n,x,y,500,5n,expires)).code,4);
  }
  const a=client(pic,canisterId,current.wire,alice);
  const b=client(pic,canisterId,baseline.wire,bob);
  assert.equal(await a('reconcile',6n),true);
  assert.equal(await a('reconcile',6n),false);
  assert.equal((await a('wallet')).available,8n);
  const returned=await b('return_code',3n,grant.ticket,expires);
  assert.equal(returned.amount,3n);
  assert.equal(returned.state,2);
  assert.equal((await b('wallet')).available,8n);
  assert.equal(await bank.balance(canisterId),16n);
  assert.equal((await b('move_funds',4n,3,8n,2n,expires)).state,2);
  assert.equal(await bank.balance(bob),6n);
  assert.equal(await bank.balance(canisterId),8n);
  const govern=client(pic,canisterId,current.wire,gov);
  const job=async()=> (await govern('provision_status',1n)).some;
  assert.deepEqual(await job(),held);
  assert.equal(await govern('provision',1n,1n,7),9);
  assert.equal(await govern('install_pool',1n),2);
  assert.equal(await govern('recover_provision',1n),4);
  assert.equal(await govern('set_policy',5n,true,true,policy.operator),0);
  assert.equal(await govern('recover_provision',1n),0);
  assert.equal(await govern('recover_provision',1n),2);
  assert.equal((await govern('metadata')).available,1);
  const done=await job();
  assert.equal(done.phase,5);
  assert.deepEqual(done.target,held.target);
  assert.deepEqual(done.hash,held.hash);
  assert.ok(done.after>held.before);
  console.log('Restored and pinned a previously installed pool without creating or installing again.');
  return 'Restored a pending installation, original price and existing debit and completed a new withdrawal';
}
