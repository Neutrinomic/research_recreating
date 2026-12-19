// Populate with the original client, then use both clients to preview
// those retained rights and recover the same verified ledger transfer.
import assert from 'node:assert/strict';
import {seed as wallet,client} from './wallet.mjs';
import {adapter} from './consent.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  const {a,b,alice,bob,govern,controller,bank,x,y,expires}=await wallet(ctx);
  const grant=await b('issue',2n,x,y,500,3n,expires);
  assert.equal(grant.state,4);
  const operator=(await govern('metadata')).operator;
  assert.equal(await govern('set_policy',5n,true,true,operator),0);
  await bank.mint(alice,12n);
  await bank.approve(alice,10n);
  await bank.admin.set_fault(2);
  const pending=await a('move_funds',6n,2,8n,2n,expires);
  assert.equal(pending.state,1);
  await bank.admin.set_fee(3n);
  assert.equal(await govern('refresh_manager_fee'),0);
  const paused=await controller('set_dispatch_paused',true);
  assert.equal(paused.paused,true);
  assert.equal(paused.pending_call_callbacks,0n);
  assert.equal(paused.pending_timer_callbacks,0);
  return {alice,bob,grant,pending,expires,bank};
}

export async function verify({pic,canisterId,baseline,current,state}) {
  const {alice,bob,grant,pending,expires,bank}=state;
  const give=['return_code',3n,grant.ticket,expires];
  const claim=['reconcile',6n];
  const account=await bank.balance(canisterId);
  for (const image of [baseline,current]){
    const {fields}=adapter({pic,canisterId,baseline:image});
    const a=client(pic,canisterId,image.wire,alice);
    const b=client(pic,canisterId,image.wire,bob);
    const config=await b('metadata');
    assert.deepEqual([config.price,config.fee],[5n,3n]);
    assert.equal((await fields(bob,give))['Original passcode price'],'3 atoms');
    assert.equal((await fields(alice,claim))['Original signed ledger fee'],'2 atoms');
    assert.deepEqual(await a('operation',6n),pending);
    assert.deepEqual(await b('operation',2n),grant);
    assert.equal((await a('wallet')).available,0n);
    assert.equal((await b('wallet')).available,5n);
  }
  const a=client(pic,canisterId,current.wire,alice);
  const b=client(pic,canisterId,baseline.wire,bob);
  const refunded=await b(...give);
  assert.equal(refunded.amount,3n);
  assert.deepEqual(await b(...give),refunded);
  assert.equal(await a(...claim),true);
  assert.equal(await a(...claim),false);
  assert.equal((await a('wallet')).available,8n);
  assert.equal((await b('wallet')).available,8n);
  assert.equal(await bank.balance(canisterId),account);
  return 'Both clients previewed original price and fee after KEEP. Returning and reconciling each applied once with no second transfer.';
}
