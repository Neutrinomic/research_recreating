// T-04, T-08 and T-09 on the local exact-FOK contract. See verification/route.
// Test every directed pair with an independent, unlimited-precision calculation.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const P = 100_000_000n;
const sum = values => values.reduce((a,b) => a+b, 0n);
const owners = [alice, bo, cy];
const [A,B,C] = [0,1,2];
const BUY = 0, SELL = 1;

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const call = (i,...cmd) => ctx.callAs(owners[i],baseline,...cmd);
  const admin = (...cmd) => ctx.call(baseline,...cmd);
  const peers = await installLedgers(ctx,[cy]);
  const [usd,...bases] = peers;
  assert.deepEqual(peers.map(p => p.decimals),[6,8,18,8,9]);
  const claims = owners.map(() => peers.map(() => 0n));
  const custody = peers.map(() => 0n);
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  for (const p of peers) {
    const k = p.asset;
    assert.equal(await admin('configure',k,p.canisterId.toUint8Array()),0);
    for (const i of k ? [A,B] : [A,B,C]) {
      const amount = k ? 2n*p.unit : (i===A?25n:100n)*usd.unit;
      const key = 900n+BigInt(k), from = owners[i];
      const index = await p.push(from,amount,key);
      await checkReceipt(p,index,{from,to:canisterId,amount,key,pull:false});
      assert.equal(await call(i,'claim_push',k,amount,key,index),0);
      assert.equal(await p.balance(from),p.initial-amount-p.fee);
      claims[i][k] += amount;
      custody[k] += amount;
    }
  }
  const blocks = await histories();
  const end = await nowNs(pic)+600_000_000_000n;
  // This unrelated bid never meets an ask. Neither the bid nor a pending
  // withdrawal may supplement the proceeds of any route.
  const held = 20_020_000n, locked = usd.unit;
  assert.equal(await call(A,'order',1,1n,BUY,2n*bases[0].unit,10n*P,0,0n),0);
  assert.equal(await call(A,'prepare_withdraw',0,locked-usd.fee,2n,end),0);

  const image = async () => Promise.all(owners.map(async (_,i) => {
    const {revision,markets,wallet} = await call(i,'account_snapshot');
    const assets = wallet.wallet.assets.map(a => [a.free,a.held,a.locked]);
    return {revision,assets,markets};
  }));
  const market = (snap,i,p) => snap[i].markets.find(m => m.asset===p.asset);
  const order = (snap,i,p,key) => market(snap,i,p).orders.find(t => t.key===key);
  let feeAtoms = 0n, surplus = 0n, pairs = 0, fillId = 0n, absent = 0;
  function balances(snap) {
    for (const i of owners.keys()) {
      const expected = claims[i].map((total,k) => i===A && k===0
        ? [total-held-locked,held,locked] : [total,0n,0n]);
      assert.deepEqual(snap[i].assets,expected);
    }
    assert.deepEqual(peers.map(({asset:k}) => sum(claims.map(row => row[k]))+(k?0n:feeAtoms)),custody);
  }
  balances(await image());

  for (const s of bases) for (const t of bases) {
    if (s===t) continue;
    const seq = 10n+10n*BigInt(pairs++);
    const sold = s.unit/25n, bought = t.unit*38n/100n;
    const priceFloor = 95n*P, cap = 105n*P/10n;
    // The price limits alone would allow less than 9.5 destination tokens
    // per source token. Require the exact full output in native units.
    assert.ok(priceFloor*2n < cap*19n);
    assert.equal(bought*s.unit*2n,sold*t.unit*19n);
    function slice(i,p,key,side,n,price) {
      const gross = n*price*usd.unit/(P*p.unit);
      return {i,p,key,side,n,price,gross,maker:gross/2000n,taker:gross/1000n};
    }
    // Place worse prices first. One native atom around each midpoint changes
    // floors across scales. Aggregate destination fees differ from slice fees.
    const bids = [slice(B,s,seq,BUY,sold/2n+1n,10_012_342_000n),
                  slice(C,s,seq+1n,BUY,sold/2n-1n,9_987_124_000n)];
    const asks = [slice(B,t,seq+2n,SELL,bought/2n+1n,1_044_998_200n),
                  slice(B,t,seq+3n,SELL,bought/2n-1n,1_049_998_100n)];
    const net = sum(bids.map(x=>x.gross-x.taker)), cost = sum(asks.map(x=>x.gross+x.taker));
    assert.deepEqual([net,cost],[3_995_893n,3_984_471n]);
    for (const [fee,d] of [['maker',2000n],['taker',1000n]])
      assert.equal(sum(asks.map(x=>x.gross))/d,sum(asks.map(x=>x[fee]))+1n);
    // Find a smaller sale whose projected proceeds miss the full purchase
    // by exactly one quote atom. Even the buyer's free cash cannot fund it.
    const proceeds = n => {
      const tail = slice(C,s,seq+1n,BUY,n-bids[0].n,bids[1].price);
      return bids[0].gross-bids[0].taker+tail.gross-tail.taker;
    };
    let lo = bids[0].n, hi = sold;
    while (lo+1n<hi) {
      const mid = (lo+hi)/2n;
      if (proceeds(mid)<cost) lo=mid;
      else hi=mid;
    }
    assert.equal(proceeds(lo),cost-1n);
    const post = async x => assert.equal(await call(x.i,'order',x.p.asset,x.key,x.side,x.n,x.price,0,0n),0);
    const route = (key,n,m=bought) => call(A,'cross_swap',s.asset,t.asset,key,key+1n,n,priceFloor,m,cap,end);
    async function kill(key,n) {
      const before = await image();
      assert.equal(await route(key,n),0);
      const after = await image();
      for (const [p,k,peer] of [[s,key,key+1n],[t,key+1n,key]]) {
        const row = market(after,A,p).orders.pop();
        assert.deepEqual([row.key,row.route_peer,row.status,row.filled,row.held,row.gross,row.fee],
          [k,peer,5,0n,0n,0n,0n]);
      }
      for (const i of owners.keys()) assert.equal(after[i].revision,before[i].revision+1n);
      assert.deepEqual(after.map(({assets,markets})=>({assets,markets})),
        before.map(({assets,markets})=>({assets,markets})));
    }
    await post(bids[1]); await post(bids[0]);
    if (pairs%2) ++absent;
    else await post(asks[1]);
    await kill(seq+4n,sold); // missing or insufficient ask depth
    if (pairs%2) await post(asks[1]);
    await post(asks[0]);
    await kill(seq+6n,lo); // both books fully funded, net budget one atom short
    const ready = await image();
    assert.equal(await route(seq+4n,sold),0); // now executable, still killed
    assert.equal(await route(seq+6n,lo),0);
    assert.equal(await route(seq+6n,sold),10);
    assert.deepEqual(await image(),ready);

    const key = seq+8n;
    assert.equal(await route(key,sold),0);
    const done = await image();
    assert.equal(done[A].revision,ready[A].revision+1n);
    assert.equal(await route(key,sold),0);
    assert.equal(await route(key,sold,bought-1n),10);
    assert.deepEqual(await image(),done);
    const at = order(done,A,s,key).created_ns;
    for (const [p,k,peer,side,parts,quantity] of [[s,key,key+1n,SELL,bids,sold],[t,key+1n,key,BUY,asks,bought]]) {
      const row = order(done,A,p,k);
      assert.deepEqual([row.status,row.route_peer,row.created_ns,row.side,row.held,row.remaining,row.filled,row.gross,row.fee],
        [2,peer,at,side,0n,0n,quantity,sum(parts.map(x=>x.gross)),sum(parts.map(x=>x.taker))]);
      for (const x of parts) {
        const maker = order(done,x.i,p,x.key);
        assert.deepEqual([maker.status,maker.held,maker.filled,maker.gross,maker.fee],[2,0n,x.n,x.gross,x.maker]);
        ++fillId;
        for (const [i,own,role,fee,dir] of [[A,k,false,x.taker,side],[x.i,x.key,true,x.maker,x.side]]) {
          const fill = market(done,i,p).fills.find(f=>f.id===fillId);
          assert.deepEqual([fill.key,fill.maker,fill.side,fill.amount,fill.price,fill.gross,fill.fee,fill.at_ns],
            [own,role,dir,x.n,x.price,x.gross,fee,at]);
        }
        const sign = x.side===BUY ? 1n : -1n;
        claims[x.i][p.asset] += sign*x.n;
        claims[x.i][0] -= sign*x.gross+x.maker;
        feeAtoms += x.maker+x.taker;
      }
    }
    claims[A][s.asset] -= sold;
    claims[A][t.asset] += bought;
    claims[A][0] += net-cost;
    surplus += net-cost;
    balances(done);
  }
  const final = await image();
  assert.equal(final.flatMap(a=>a.markets.flatMap(m=>m.fills)).length,Number(fillId)*2);
  assert.equal(final.flatMap(a=>a.markets.flatMap(m=>m.orders)).length,121);
  for (const p of peers) {
    const k = p.asset, report = await admin('reserves',k);
    assert.deepEqual([report.valid,report.exact,report.actual,report.liabilities,report.fees,report.locked],
      [true,true,custody[k],custody[k],k?0n:feeAtoms,k?0n:locked]);
    assert.equal(await p.reserve(),custody[k]);
    const wallets = await Promise.all(owners.map(who=>p.balance(who)));
    assert.equal(await p.actor.icrc1_total_supply(),sum(wallets)+custody[k]);
  }
  assert.deepEqual(await histories(),blocks);
  const result = {pairs,absent,thin:pairs-absent,oneAtomShort:pairs,fills:Number(fillId),orders:121,
    feeAtoms:String(feeAtoms),surplus:String(surplus),held:String(held),locked:String(locked),unchangedLedgers:5};
  console.log(JSON.stringify(result));
  return result;
}
