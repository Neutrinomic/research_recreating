// Characterization of two KNOWN RELEASE BLOCKERS on an isolated local
// installation. PASS means the limitations were reproduced, not remediated.
import assert from 'node:assert/strict';
import {alice, bo, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
export async function seed(ctx) {
  const {baseline, pic, sender} = ctx;
  const [usd] = await installLedgers(ctx);
  const admin = (...args) => ctx.call(baseline, ...args);
  const as = (owner, ...args) => ctx.callAs(owner, baseline, ...args);
  const account = async who => (await as(who,'wallet')).assets[0];
  const amount = 5n * usd.unit;
  const fee = usd.fee;
  const deadline = async () => await nowNs(pic) + 60_000_000_000n;
  assert.equal(await admin('configure',0,usd.canisterId.toUint8Array()),0);
  for (const who of [alice, bo]) {
    const block=await usd.push(who, amount, 1n);
    assert.equal(await as(who,'claim_push',0,amount,1n,block),0);
    assert.equal((await account(who)).free,amount);
  }
  const startingBlocks=await usd.blocks();
  const prior=await usd.balance(alice);
  const pay=usd.unit-fee;
  assert.equal(await as(alice,'prepare_withdraw',0,pay,2n,await deadline()),0);
  const peer={canisterId:usd.canisterId,sender};
  await pic.stopCanister(peer);
  try {
    assert.equal(await as(alice,'execute_transfer',2n),16);
    assert.equal((await as(alice,'transfer_status',2n)).status,3);
    await pic.advanceTime(61_000);
    await pic.tick(2);
  } finally { await pic.startCanister(peer); }
  // An expired request cannot be retried, cancelled or completed with a
  // different historical block. The test can observe the ledger never paid.
  assert.equal(await as(alice,'execute_transfer',2n),12);
  assert.equal(await as(alice,'cancel_transfer',2n),9);
  assert.equal(await as(alice,'reconcile',2n,startingBlocks.at(-1).id),15);
  assert.equal((await account(alice)).locked,usd.unit);
  assert.equal(await usd.balance(alice),prior);
  // 3 transfer rows already used. Exercise normal preparation and cancellation
  // within the documented 48-row budget. These actions have no ledger effect.
  const expires=await deadline();
  for(let key=10n; key<55n; key++){
    assert.equal(await as(bo,'prepare_withdraw',0,pay,key,expires),0);
    assert.equal(await as(bo,'cancel_transfer',key),0);
  }
  assert.equal(await as(bo,'prepare_withdraw',0,pay,55n,expires),0);
  assert.equal(await as(bo,'cancel_transfer',55n),0);
  assert.equal((await account(bo)).free,amount);
  assert.equal((await account(bo)).locked,0n);
  assert.equal(await as(bo,'prepare_withdraw',0,amount-fee,56n,expires),7);
  const audit=await admin('reserves',0);
  assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.unresolved,audit.locked],
                   [true,true,2n*amount,2n*amount,1,usd.unit]);
  assert.deepEqual(await usd.blocks(),startingBlocks);
  console.log(JSON.stringify({publicRelease:'BLOCKED',lockedAfterExpiry:String(usd.unit),
    freeWithoutAnotherPayoutSlot:String(amount),exactAggregate:true}));
}
