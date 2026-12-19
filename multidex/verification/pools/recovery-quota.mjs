// Exercise PoolClosure's quota and both delivery orders at full scale.
// This is a separate installed-image check with real local ledger balances.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../../exchange/test/ledgers.mjs';

export const args = () => [null];
const close = 'close_unused_pool_key', lookup = 'pool_receipt', unit = 1_000_000n;
const empty = (key, code = 0) => ({code, op:0, key, pool_id:0n, name:'', isolated:false,
  amount:0n, wallet_after:0n, cash_after:0n, revision:0n, when_ns:0n});

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const admin = (...args) => ctx.call(baseline, ...args);
  const call = (who,...args) => ctx.callAs(who,baseline,...args);
  const a = (...args) => call(alice,...args);
  const b = (...args) => call(bo,...args);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  for (const [who,code] of [[sender,1],[Principal.anonymous(),1],[cy,8]]) {
    assert.deepEqual({...await call(who,close,12n)},empty(12n,code));
  }
  assert.equal((await call(cy,'wallet')).member,false);
  const held = 4_004_000n, locked = 501_000n;
  const capital = 250n * unit + held + locked;
  for (const [from,amount] of [[alice,capital],[bo,9n * unit]]) {
    const key = 801n;
    const block = await usd.push(from,amount,key);
    await checkReceipt(usd,block,{from,to:canisterId,amount,key});
    assert.equal(await call(from,'claim_push',0,amount,key,block),0);
  }
  assert.equal(await a('order',1,802n,0,btc.unit,400_000_000n,0,0n),0);
  assert.equal(await a('prepare_withdraw',0,locked-usd.fee,803n,await nowNs(pic)+600_000_000_000n),0);
  const bid = await a('order_status',[802n]), payout = await a('transfer_status',803n);
  assert.deepEqual([bid[0].some.order.held,payout.amount + payout.fee],[held,locked]);
  const pool = await a('create_pool',10n,'Markets',false);
  const other = await b('create_pool',10n,'Markets',true);
  const first = await a('fund_pool',11n,pool.pool_id,50n*unit);
  const otherFirst = await b('fund_pool',12n,other.pool_id,9n*unit);
  assert.deepEqual([pool.pool_id,other.pool_id,first.cash_after,otherFirst.cash_after],[1n,2n,50n*unit,9n*unit]);
  const history = () => Promise.all(peers.map(p=>p.blocks()));
  const blocks = await history();
  let rev = otherFirst.revision;
  const sealed = new Map();
  async function retire(key) {
    const receipt = await a(close,key);
    assert.ok(receipt.when_ns > 0n);
    assert.deepEqual({...receipt},{...empty(key),op:4,revision:++rev,when_ns:receipt.when_ns});
    sealed.set(key,receipt);
  }
  async function audit(cash,otherCash) {
    const own = await a('pool_account'), second = await b('pool_account');
    assert.deepEqual([own.revision,own.free,own.cash,own.held,own.locked,second.free,second.cash],
      [rev,250n*unit-cash,cash,held,locked,9n*unit-otherCash,otherCash]);
    const reserve = await admin('reserve_status',0), total = capital + 9n*unit;
    assert.deepEqual([reserve.valid,reserve.exact,reserve.revision,reserve.actual,reserve.liabilities,
      reserve.floor,reserve.locked,reserve.fees,reserve.unresolved],[true,true,rev,total,total,total,locked,0n,0]);
    assert.deepEqual(await a('order_status',[802n]),bid);
    assert.deepEqual(await a('transfer_status',803n),payout);
    assert.deepEqual(await b(lookup,12n),otherFirst);
    assert.deepEqual(await history(),blocks);
  }
  for (const key of [801n,802n,803n]) assert.deepEqual({...await a(close,key)},empty(key,10));
  assert.deepEqual({...await a(close,0n)},empty(0n,5));
  for (let k=100n;k<226n;k++) await retire(k);
  await audit(50n*unit,9n*unit);
  // A fresh empty read is compatible with either terminal outcome.
  assert.deepEqual({...await a(lookup,12n)},empty(12n));
  await retire(12n);
  assert.equal((await a('fund_pool',12n,1n,50n*unit)).code,10);
  assert.deepEqual({...await a(lookup,13n)},empty(13n));
  const winner = await a('fund_pool',13n,1n,50n*unit);
  assert.deepEqual([winner.op,winner.revision,winner.cash_after],[2,++rev,100n*unit]);
  assert.deepEqual(await a(close,13n),winner);
  assert.equal(await admin('pause',true),0);
  rev++;
  await retire(14n);
  assert.equal(sealed.size,128);
  assert.deepEqual({...await a(close,15n)},empty(15n,7));
  assert.deepEqual({...await a(lookup,15n)},empty(15n));
  for (const [key,receipt] of sealed) {
    assert.deepEqual(await a(lookup,key),receipt);
    assert.deepEqual(await a(close,key),receipt);
  }
  assert.deepEqual(await a(close,13n),winner);
  assert.deepEqual(await a(close,11n),first);
  const otherClosure = await b(close,14n);
  assert.deepEqual([otherClosure.op,otherClosure.revision],[4,++rev]);
  await audit(100n*unit,9n*unit);
  for (const [who,id,cash] of [[alice,1n,100n*unit],[bo,2n,9n*unit]]) {
    const r = await call(who,'return_pool_cash',20n,id,cash);
    assert.deepEqual([r.op,r.cash_after,r.revision],[3,0n,++rev]);
    assert.deepEqual(await call(who,close,20n),r);
  }
  await audit(0n,0n);
  // Refusing a closure is not evidence that the original can never commit.
  assert.equal(await admin('pause',false),0);
  rev++;
  const delayed = await a('fund_pool',15n,1n,50n*unit);
  assert.deepEqual([delayed.op,delayed.revision],[2,++rev]);
  assert.deepEqual(await a(close,15n),delayed);
  assert.equal((await a('fund_pool',14n,1n,50n*unit)).code,10);
  await audit(50n*unit,0n);
  const final = await a('return_pool_cash',21n,1n,50n*unit);
  assert.deepEqual([final.op,final.wallet_after,final.revision],[3,250n*unit,++rev]);
  await audit(0n,0n);
  const snapshot = {closed:sealed.size, refused:7, conflict:10, afterQuota:delayed.op, pausedReturns:2,
    restored:String(final.wallet_after),held:String(held),locked:String(locked),ledgers:blocks.length};
  console.log(JSON.stringify(snapshot));
  return snapshot;
}
