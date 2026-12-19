import assert from 'node:assert/strict';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

// A confirmed BadFee is a refusal of this particular attempt. A later
// receipt timeout cannot be interpreted as another refusal.
export async function seed(ctx) {
  const {pic,desk,admin,as,token0,expires,canisterId} = await setup(ctx);
  const peer = as(bob);
  await token0.mint(alice, 204n);
  await token0.approve(alice, 202n);
  assert.equal(await desk('submit', intent(1,4,200,{expires})),0);
  assert.equal((await waitFor(pic,desk,1n)).funding.state,4);
  await token0.changeFee(4n);
  assert.equal(await desk('submit',intent(2,5,100,{expires})),0);
  await waitFor(pic,desk,2n,r=>r.output.state===7);
  assert.equal((await desk('balances')).reserved0,100n);
  assert.equal(await peer('return_refused',2n,1),false);
  assert.equal(await desk('return_refused',2n,2),false);
  await assert.rejects(desk('refresh_fees'),/controller required/);
  assert.equal(await desk('request_fee_refresh'),true);
  assert.equal(await peer('request_fee_refresh'),false, 'global cooldown includes other callers');
  assert.equal(await admin('refresh_fees'),true);
  assert.equal((await desk('metadata')).fee0,4n);
  assert.equal((await desk('operation',2n)).output.fee,2n);
  assert.equal(await desk('resume',2n),false);
  assert.equal(await desk('return_refused',2n,1),true);
  assert.equal(await desk('return_refused',2n,1),false);
  assert.equal((await desk('balances')).available0,200n);
  assert.equal((await desk('operation',2n)).output.state,5);
  assert.equal(await desk('submit',intent(3,5,200,{expires})),1);
  await token0.fault(2);
  assert.equal(await desk('submit',intent(3,5,200,{expires,fee0:4n})),0);
  await waitFor(pic,desk,3n,r=>r.output.state===3);
  assert.equal(await desk('return_refused',3n,1),false);
  assert.equal((await desk('balances')).reserved0,200n);
  assert.equal(await desk('reconcile_at',3n,1,2n),true);
  const paid = await waitFor(pic,desk,3n);
  assert.deepEqual([paid.output.block.some,paid.output.fee,paid.output.gross],[2n,4n,200n]);
  assert.equal(await token0.balance(alice),196n);
  assert.equal(await token0.balance(canisterId),2996n);
  assert.equal((await desk('balances')).reserved0,0n);
  assert.equal(await desk('return_refused',3n,1),false);
  return 'Definitive BadFee restored once. Unknown remained reserved until the matching payment was proven.';
}
