// Fresh PocketIC fixture for cross-swap expiry. Run as in verification/paths.sh.
// The exchange's recorded creation time, not the host clock, proves equality.
import assert from 'node:assert/strict';
import {alice, bo, installLedgers, checkReceipt} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  const [usd,,,icp,sol] = await installLedgers(ctx);
  const peers = [usd,icp,sol];
  const book = (who,p) => call(who,'book',p.asset);
  const ticket = async (who,p,key) => (await book(who,p)).orders.find(t => t.key===key);
  const wallet = async who => (await call(who,'wallet')).assets.map(a => [a.free,a.held,a.locked]);
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  async function fund(who,p,amount,key) {
    const index = await p.push(who,amount,key);
    assert.equal(await call(who,'claim_push',p.asset,amount,key,index),0);
    await checkReceipt(p,index,{from:who,to:canisterId,amount,key,pull:false});
  }
  const source = 2n*sol.unit, target = 2n*icp.unit, P = 100_000_000n;
  await fund(alice,sol,source,901n);
  await fund(alice,usd,25n*usd.unit,902n);
  await fund(bo,usd,250n*usd.unit,901n);
  await fund(bo,icp,target,902n);
  const histories = async () => Promise.all(peers.map(p => p.blocks()));
  const initialBlocks = await histories();
  // Calibrate the first update after setTime. PocketIC may advance a round
  // by a few nanoseconds. Use whole-second inputs exactly representable in ms.
  const start = (Math.floor(await pic.getTime()/1_000)+2)*1_000;
  await pic.setTime(start);
  assert.equal(await call(alice,'order',icp.asset,10n,0,target,10n*P,0,0n),0);
  const first = (await ticket(alice,icp,10n)).created_ns;
  const cutoff = first+10_000_000_000n;
  const end = cutoff+30_000_000_000n;
  const route = (key,n=source,m=target) => call(alice,'cross_swap',
    sol.asset,icp.asset,key,key+1n,n,100n*P,m,105n*P,end);
  const reserve = (key,expiry) => call(alice,'order',sol.asset,key,1,source,110n*P,0,expiry);
  assert.equal(await call(bo,'order',sol.asset,21n,0,source,1001n*P/10n,0,0n),0);
  assert.equal(await call(bo,'order',icp.asset,22n,1,target,999n*P/10n,0,0n),0);
  assert.equal(await reserve(11n,first+2_000_000_000n),0);
  const before = await wallet(alice), makers = await wallet(bo);
  assert.deepEqual(before[sol.asset],[0n,source,0n]);
  assert.deepEqual(before[usd.asset],[4_980_000n,20_020_000n,0n]);

  // Expiry is independent of route admission in V2. Release the two SOL
  // once, even though the next customer instruction is one atom short.
  await pic.setTime(start+3_000);
  assert.equal(await route(31n,source+1n),6);
  const released = structuredClone(before);
  released[sol.asset]=[source,0n,0n];
  assert.deepEqual(await wallet(alice),released);
  assert.deepEqual(await wallet(bo),makers);
  const expired = await ticket(alice,sol,11n);
  assert.deepEqual([expired.status,expired.held,expired.filled],[4,0n,0n]);
  assert.equal(await ticket(alice,sol,31n),undefined);
  assert.equal(await ticket(alice,icp,32n),undefined);

  // The same keys can now obtain a committed two-leg kill. The second leg
  // is one atom short. The kill changes no hold, fill or fee.
  assert.equal(await route(31n,source,target+1n),0);
  assert.equal((await ticket(alice,sol,11n)).held,0n);
  assert.deepEqual((await wallet(alice))[sol.asset],[source,0n,0n]);
  assert.deepEqual(await wallet(bo),makers);
  for (const [peer,key] of [[sol,31n],[icp,32n]]) {
    const t = await ticket(alice,peer,key);
    assert.deepEqual([t.status,t.held,t.filled,t.gross,t.fee],[5,0n,0n,0n,0n]);
    assert.deepEqual((await book(bo,peer)).fills,[]);
  }
  assert.equal((await admin('reserves',usd.asset)).fees,0n);

  // The caller has no free SOL until the new hold expires. The exact same
  // command must fill at the inclusive boundary without a separate cancel.
  assert.equal(await reserve(12n,cutoff),0);
  await pic.setTime(start+9_999);
  assert.equal(await route(41n),6);
  assert.deepEqual(await wallet(alice),before);
  assert.equal((await ticket(alice,sol,12n)).status,1);
  assert.equal(await ticket(alice,sol,41n),undefined);
  await pic.setTime(start+10_000);
  assert.equal(await route(41n),0);
  const old = await ticket(alice,sol,12n);
  assert.deepEqual([old.status,old.deadline_ns,old.held,old.filled],[4,cutoff,0n,0n]);
  const sale = await ticket(alice,sol,41n), buy = await ticket(alice,icp,42n);
  for (const [row,peer,quantity] of [[sale,42n,source],[buy,41n,target]]) {
    assert.equal(row.created_ns,old.deadline_ns,'swap executed at exact source-hold expiry');
    assert.deepEqual([row.status,row.route_peer,row.filled,row.remaining,row.held],[2,peer,quantity,0n,0n]);
  }
  assert.equal(sale.gross-sale.fee,199_999_800n);
  assert.equal(buy.gross+buy.fee,sale.gross-sale.fee);
  const after = await wallet(alice);
  assert.deepEqual(after[usd.asset],before[usd.asset]);
  assert.deepEqual(after[sol.asset],[0n,0n,0n]);
  assert.deepEqual(after[icp.asset],[target,0n,0n]);
  assert.equal(await route(31n,source,target+1n),0);
  assert.equal(await route(41n),0);
  assert.deepEqual(await wallet(alice),after);
  for (const p of [sol,icp]) {
    const {fills} = await book(bo,p);
    assert.equal(fills.length,1);
    assert.equal(fills[0].at_ns,cutoff);
  }
  for (const p of peers) {
    const report = await admin('reserves',p.asset);
    const reserve = await p.reserve();
    assert.deepEqual([report.valid,report.exact,report.actual,report.liabilities,report.fees],
      [true,true,reserve,reserve,p===usd ? 600_000n : 0n]);
  }
  assert.deepEqual(await histories(),initialBlocks);
  const result = {cutoffNs:String(cutoff),executionNs:String(sale.created_ns),rollback:true,killed:1,filled:1};
  console.log(JSON.stringify(result));
  return result;
}
