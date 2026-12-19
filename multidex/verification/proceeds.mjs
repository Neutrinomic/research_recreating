// A full exit must not make later trading proceeds unwithdrawable. The
// original image stranded money in this state when ordinary rows were full.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const [usd, btc] = await installLedgers(ctx, [cy]);
  const call = (who,...args) => ctx.callAs(who,baseline,...args);
  const admin = (...args) => ctx.call(baseline,...args);
  const wallet = async (who,peer) => (await call(who,'wallet')).assets[peer.asset];
  const status = (who,key) => call(who,'transfer_status',key);
  const expiry = async () => await nowNs(pic)+600_000_000_000n;
  const fund = async (who,peer,value,key) => {
    const index = await peer.push(who,value,key);
    assert.equal(await call(who,'claim_push',peer.asset,value,key,index),0);
  };
  for (const peer of [usd,btc]) {
    assert.equal(await admin('configure',peer.asset,peer.canisterId.toUint8Array()),0);
  }
  const quote = 100n * usd.unit;
  const buy = quote + quote / 1000n, sell = quote - quote / 2000n;
  const fees = buy - sell, price = 100n * 100_000_000n;
  await fund(alice,btc,2n*btc.unit,1n);
  await fund(bo,usd,2n*buy,1n);
  await fund(cy,usd,usd.unit,1n);
  await fund(cy,btc,btc.unit,2n);
  const until = await expiry();
  for(let k=10n;k<54n;k++){
    assert.equal(await call(cy,'prepare_pull',0,1n,k,until),0);
  }
  assert.equal(await call(alice,'prepare_pull',0,1n,54n,until),7);
  const reserve = async (who,peer,key,gross) => {
    assert.equal(await call(who,'prepare_withdraw',peer.asset,gross-peer.fee,key,until),0);
    assert.equal((await wallet(who,peer)).locked,gross);
  };
  // Two other reserved rows must stay untouched through both rounds.
  await reserve(cy,usd,90n,usd.unit);
  await reserve(cy,btc,91n,btc.unit);
  const execute = async (who,peer,key,gross) => {
    const outside = await peer.balance(who);
    const original = await status(who,key);
    assert.equal(await call(who,'execute_transfer',key),0);
    for(let i=0;i<50;i++){
      const row = await status(who,key);
      if(row.status===4){
        assert.equal(await peer.balance(who),outside+gross-peer.fee);
        await checkReceipt(peer,row.block,{from:canisterId,to:who,
          amount:gross-peer.fee,key,created:original.created});
        const a = await wallet(who,peer);
        assert.deepEqual([a.free,a.held,a.locked],[0n,0n,0n]);
        return row;
      }
      assert.equal(row.status,2);
      await pic.tick(2);
    }
    assert.fail('payout posting did not complete');
  };
  let first;
  for (const n of [0n,1n]){
    const orderKey=60n+n, exitKey=90n+n;
    assert.equal(await call(alice,'order',1,orderKey,1,btc.unit,price,0,0n),0);
    assert.equal(await call(bo,'order',1,orderKey,0,btc.unit,price,2,0n),0);
    assert.equal((await wallet(alice,usd)).free,sell);
    assert.equal((await wallet(bo,btc)).free,btc.unit);
    await reserve(alice,usd,exitKey,sell);
    await reserve(bo,btc,exitKey,btc.unit);
    if(first){
      const before = await usd.reserve();
      assert.equal(await call(alice,'execute_transfer',90n),0);
      assert.equal(await usd.reserve(),before);
      assert.deepEqual(await status(alice,90n),first);
      assert.equal(await call(alice,'order',1,90n,1,btc.unit,price,0,0n),10);
    }
    const row=await execute(alice,usd,exitKey,sell);
    if(n===0n) first=row;
    await execute(bo,btc,exitKey,btc.unit);
    assert.equal((await wallet(cy,usd)).locked,usd.unit);
    assert.equal((await wallet(cy,btc)).locked,btc.unit);
    for (const peer of [usd,btc]) {
      const audit=await admin('reserves',peer.asset);
      assert.ok(audit.valid && audit.exact && audit.unresolved===0);
    }
  }
  assert.equal(await admin('pause',true),0);
  await execute(cy,usd,90n,usd.unit);
  await execute(cy,btc,91n,btc.unit);
  assert.equal(await btc.reserve(),0n);
  assert.equal(await usd.reserve(),2n*fees);
  const final=await admin('reserves',0);
  assert.deepEqual([final.exact,final.liabilities,final.fees],[true,2n*fees,2n*fees]);
  console.log(JSON.stringify({orders:4,withdrawals:6,holders:3,remainingCustomerClaims:0}));
}
