// Exercise the physical and logical caps derived from ExchangeScheduler on
// local ICP. A stopped peer makes a logical instruction outlive its callback.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, pic, canisterId, sender} = ctx;
  const [usd,btc] = await installLedgers(ctx);
  const admin = (...args) => ctx.call(baseline, ...args);
  const user = (who,...args) => ctx.callAs(who,baseline,...args);
  const status = (who,key) => user(who,'transfer_status',key);
  const {asset,unit,fee} = usd;
  assert.equal(await admin('configure',asset,usd.canisterId.toUint8Array()),0);
  assert.equal(await admin('configure',btc.asset,btc.canisterId.toUint8Array()),0);
  for (const who of [alice,bo]) {
    const block=await btc.push(who,btc.unit,101n);
    assert.equal(await user(who,'claim_push',btc.asset,btc.unit,101n,block),0);
  }
  const outside = async () => [await usd.balance(alice), await usd.balance(bo)];
  const deposited = 100n * unit;
  const first = await usd.push(bo,deposited,100n);
  assert.equal(await user(bo,'claim_push',asset,deposited,100n,first),0);
  const expires = await nowNs(pic)+600_000_000_000n;
  // Alice and Bo deliberately share numeric keys.
  const credit = unit;
  const payout = 3n * credit - fee;
  const pulls = Array.from({length:7},(_,i)=>[alice,BigInt(i+1)]);
  const exits = Array.from({length:2},(_,i)=>[bo,BigInt(i+1)]);
  for (const [who,key] of pulls) {
    assert.equal(await user(who,'prepare_pull',asset,credit,key,expires),0);
    await usd.approve(who,credit,key,expires);
  }
  for (const [who,key] of exits) {
    assert.equal(await user(who,'prepare_withdraw',asset,payout,key,expires),0);
  }
  const btcGross=btc.unit/4n;
  const btcNet=btcGross-btc.fee;
  const btcExits=[[bo,10n],[bo,11n],[bo,12n]];
  for(const [who,key] of [[alice,10n],...btcExits]) {
    assert.equal(await user(who,'prepare_withdraw',btc.asset,btcNet,key,expires),0);
  }
  const btcBefore=await btc.balance(bo);
  const btcBlocks=(await btc.blocks()).length;
  const startingBlocks=(await usd.blocks()).length;
  const startingWallets=await outside();
  const wire=baseline.wire.execute_transfer;
  const submit=async ([who,key]) => pic.client.submitCall({
    canisterId, sender:who, method:wire.methodName, payload:wire.encodeRequest([key]),
  });
  const reply=async ticket=>{
    const response=await pic.client.awaitCall(ticket);
    return wire.decodeResponse(new Uint8Array(response.body));
  };
  const submitBurst=async entries=>{
    const tickets=[];
    for (const entry of entries) tickets.push(await submit(entry));
    await pic.tick();
    const codes=[];
    for (const ticket of tickets) codes.push(await reply(ticket));
    return codes;
  };
  const settled=async (entries,attempts) => {
    for(let i=0;i<50;i++) {
      const rows=[];
      for (const [who,key] of entries) rows.push(await status(who,key));
      if (rows.every(t=>t.status===4)) {
        const ids=new Set();
        for(const [i,t] of rows.entries()) {
          const [who,key]=entries[i];
          assert.equal(t.attempts,attempts);
          const pull = who===alice;
          const ledger=key>=10n?btc:usd;
          assert.equal(t.asset,ledger.asset);
          await checkReceipt(ledger,t.block,{from:pull?who:canisterId, to:pull?canisterId:who,
            amount:pull?credit:ledger===btc?btcNet:payout, key, pull, created:t.created});
          ids.add(ledger.symbol+'-'+t.block);
        }
        assert.equal(ids.size,entries.length);
        return;
      }
      assert.ok(rows.every(t=>t.status===2||t.status===4));
      await pic.tick(2);
    }
    assert.fail('queued postings failed to drain');
  };
  const stopped={canisterId:usd.canisterId,sender};
  await pic.stopCanister(stopped);
  try {
    assert.deepEqual(await submitBurst(pulls.slice(0,6)),Array(6).fill(16));
    assert.equal(await user(alice,'execute_transfer',7n),7);
    // Alice cannot take a seventh slot even on a different ledger.
    assert.equal(await user(alice,'execute_transfer',10n),7);
    assert.equal((await status(alice,10n)).attempts,0);
    assert.equal(await user(alice,'cancel_transfer',10n),0);
    assert.equal(await user(bo,'execute_transfer',1n),16);
    assert.equal(await user(bo,'execute_transfer',2n),7);
    // Seven stalled USD obligations leave a working BTC exit for Bo.
    assert.equal(await user(bo,'execute_transfer',10n),0);
    await settled([btcExits[0]],1);
    assert.equal(await btc.balance(bo),btcBefore+btcNet);
    const second={canisterId:btc.canisterId,sender};
    await pic.stopCanister(second);
    try {
      assert.equal(await user(bo,'execute_transfer',11n),16);
      assert.equal(await user(bo,'execute_transfer',12n),7);
    } finally { await pic.startCanister(second); }
  } finally { await pic.startCanister(stopped); }
  const active = [...pulls.slice(0,6), exits[0], btcExits[1]];
  const deferred = [pulls[6], exits[1], btcExits[2]];
  assert.deepEqual(await outside(),startingWallets);
  assert.equal((await usd.blocks()).length,startingBlocks);
  for (const [who,key] of active) {
    const row=await status(who,key);
    assert.deepEqual([row.status,row.attempts],[3,1]);
    assert.equal(await user(who,'cancel_transfer',key),9);
  }
  for (const [who,key] of deferred) {
    const row=await status(who,key);
    assert.deepEqual([row.status,row.attempts],[1,0]);
  }
  let r=await admin('reserves',asset);
  assert.deepEqual([r.valid,r.exact,r.actual,r.unresolved,r.locked],
                   [true,true,deposited,7,2n*(payout+fee)]);
  const br=await admin('reserves',btc.asset);
  assert.deepEqual([br.valid,br.exact,br.actual,br.unresolved,br.locked],
                   [true,true,2n*btc.unit-btcGross,1,2n*btcGross]);
  assert.equal(r.unresolved+br.unresolved,8);
  // IC admission order across principals is unspecified. If the two exits
  // are admitted first, the conservative shared limit can defer up to two
  // pulls. A capacity refusal must consume no attempt or approval.
  const codes=await submitBurst(active);
  assert.deepEqual(codes.slice(6),[0,0]);
  assert.ok(codes.every(code=>code===0 || code===7));
  const queued=active.filter((_,i)=>codes[i]===7);
  assert.ok(queued.length<=2);
  await settled(active.filter((_,i)=>codes[i]===0),2);
  for(const [who,key] of queued){
    const t=await status(who,key);
    assert.deepEqual([t.status,t.attempts],[3,1]);
    assert.equal((await usd.allowance(who,key)).allowance,credit+fee);
  }
  assert.equal((await usd.blocks()).length,startingBlocks+7-queued.length);
  if(queued.length){
    assert.deepEqual(await submitBurst(queued),Array(queued.length).fill(0));
  }
  await settled(active,2);
  r=await admin('reserves',asset);
  assert.deepEqual([r.valid,r.exact,r.actual,r.unresolved,r.locked],
                   [true,true,deposited+3n*credit,0,payout+fee]);
  assert.deepEqual(await submitBurst(deferred),[0,0,0]);
  await settled(deferred,1);
  assert.deepEqual(await submitBurst(active),Array(8).fill(0));
  assert.equal((await usd.blocks()).length,startingBlocks+9);
  assert.deepEqual(await outside(),[startingWallets[0]-7n*(credit+fee),startingWallets[1]+2n*payout]);
  const final=deposited+7n*credit-2n*(payout+fee);
  const a=(await user(alice,'wallet')).assets[asset];
  const b=(await user(bo,'wallet')).assets[asset];
  assert.deepEqual([a.free,b.free,a.locked,b.locked],[7n*credit,deposited-2n*(payout+fee),0n,0n]);
  r=await admin('reserves',asset);
  assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.unresolved,r.locked],[true,true,final,final,0,0n]);
  assert.equal(await usd.reserve(),final);
  assert.equal((await btc.blocks()).length,btcBlocks+3);
  assert.equal(await btc.balance(bo),btcBefore+3n*btcNet);
  const end=await admin('reserves',btc.asset);
  assert.deepEqual([end.valid,end.exact,end.actual,end.locked,end.unresolved],
                   [true,true,2n*btc.unit-3n*btcGross,0n,0]);
  assert.equal((await btc.balance(alice))+(await btc.balance(bo))+end.actual,await btc.actor.icrc1_total_supply());
  console.log(JSON.stringify({unresolvedAtPeak:8,usdAtPeak:7,btcAtPeak:1,healthyExitWhileUsdStopped:true,
    capacityRefusals:4,paidOnRetry:8,capacityDeferrals:queued.length,paidAfterDrain:3}));
  assert.equal((await usd.balance(alice))+(await usd.balance(bo))+final,await usd.actor.icrc1_total_supply());
}
