// P-01 on a fresh local exchange. Each report is an authenticated IC message
// from a different test principal. No HTTP, XRC or public ledger is used.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, ETH = 2, ICP = 3, SOL = 4;
const QUORUM = 1, ALL = 2, TIMEOUT = 3, ABANDONED = 4;
const PRIMARY = 1, WEAK = 4, DROPPED = 6;
const SECOND = 1_000_000_000n, E8 = 100_000_000n, MID = 100n*E8;
const MAX = 10n**23n-1n, EPOCH = 1n;
const bytes = p => p.toUint8Array();
const stableMark = ({now_ns,...rest}) => rest;
const decided = ({mask,prices,arrivals,current,...rest}) => rest;

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const admin = (...cmd) => ctx.call(baseline,...cmd);
  const call = (who,...cmd) => ctx.callAs(who,baseline,...cmd);
  const reporters = Array.from({length:9},(_,i) => identity(40+i));
  const publishers = reporters.map(bytes);
  const mark = asset => call(bo,'market_mark',asset);
  const sample = r => call(bo,'price_sample',r.asset,EPOCH,r.round);
  const finish = r => call(alice,'finish_prices',r.asset,EPOCH,r.round);
  const report = (r,slot,price,who=reporters[slot]) =>
    call(who,'report_price',r.asset,EPOCH,r.round,slot,price);
  const send = async (r,slot,price) => assert.equal(await report(r,slot,price),0);
  const configure = ids => admin('configure_prices',EPOCH,ids);
  const begin = (asset,round) => admin('begin_prices',asset,EPOCH,round);
  const sealed = [];

  // Keep a live order and an unexecuted withdrawal throughout the feed test.
  const ledgers = await installLedgers(ctx), [usd] = ledgers;
  for (const p of ledgers) assert.equal(await admin('configure',p.asset,bytes(p.canisterId)),0);
  const deposit = 100n*usd.unit, block = await usd.push(alice,deposit,1n);
  await checkReceipt(usd,block,{from:alice,to:canisterId,amount:deposit,key:1n});
  assert.equal(await call(alice,'claim_push',0,deposit,1n,block),0);
  assert.equal(await call(alice,'order',BTC,2n,0,10_000n,MID,0,0n),0);
  assert.equal(await call(alice,'prepare_withdraw',0,usd.unit-usd.fee,3n,await nowNs(pic)+600n*SECOND),0);
  const custody = async () => {
    const snapshot = await call(alice,'account_snapshot');
    const balances = snapshot.wallet.wallet.assets.map(a => [a.free,a.held,a.locked]);
    assert.deepEqual(balances[0],[deposit-10_010n-usd.unit,10_010n,usd.unit]);
    return {revision:snapshot.revision,balances,markets:snapshot.markets,
      lock:await call(alice,'transfer_status',3n),blocks:await Promise.all(ledgers.map(p => p.blocks()))};
  };
  const original = await custody();
  for (const asset of [BTC,ETH,ICP,SOL]) {
    const m = await mark(asset);
    assert.deepEqual([m.code,m.asset,m.epoch,m.price,m.publishers.length],[0,asset,0n,0n,0]);
  }
  assert.equal((await mark(0)).code,2);
  async function controllerOnly(...cmd) {
    // The guard can reject at the IC boundary or return a role refusal.
    const code = await call(alice,...cmd).catch(e => {
      assert.match(String(e),/controller required/i);
      return 1;
    });
    assert.equal(code,1);
  }
  await controllerOnly('configure_prices',EPOCH,publishers);
  await controllerOnly('begin_prices',BTC,EPOCH,1n);
  assert.equal(await configure(publishers.slice(0,8)),5);
  assert.equal(await configure([...publishers.slice(0,8),publishers[1]]),5);
  assert.equal(await configure([...publishers.slice(0,8),bytes(canisterId)]),5);
  assert.equal(await configure(publishers),0);
  assert.equal(await configure(publishers),0);
  assert.equal(await configure([...publishers].reverse()),10);
  assert.equal(await begin(0,1n),2);
  assert.equal(await begin(BTC,0n),5);
  assert.equal(await admin('begin_prices',BTC,EPOCH+1n,1n),10);
  assert.deepEqual((await mark(BTC)).publishers.map(p => [...p]),publishers.map(p => [...p]));

  // Control timer delivery independently of ingress. Whole seconds are
  // exactly representable. One extra replica tick before each dispatch lets
  // us send consecutive updates at deadline − 1 ns and at equality.
  let paused = await admin('set_dispatch_paused',true);
  for (let i=0;i<10 && paused.pending_timer_callbacks;i++) {
    await pic.tick(2);
    paused = await admin('set_dispatch_paused',true);
  }
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  const start = (Math.floor(await pic.getTime()/1000)+2)*1000;
  const at = seconds => pic.setTime(start+seconds*1000);
  let origin;
  async function open(asset,round,seconds) {
    await at(seconds);
    await pic.tick(1);
    assert.equal(await begin(asset,round),0);
    const r = await sample({asset,round});
    origin ??= r.dispatch_ns;
    assert.deepEqual([r.code,r.asset,r.epoch,r.round,r.dispatch_ns,r.reason,r.outcome,r.mask,r.decision_mask],
      [0,asset,EPOCH,round,origin+BigInt(seconds)*SECOND,0,0,0,0]);
    assert.deepEqual([...r.prices,...r.arrivals],Array(16).fill(0n));
    assert.deepEqual([r.closed_ns,r.sealed.price,r.sealed.quality],[0n,0n,false]);
    assert.deepEqual([...(await mark(asset)).active],[round]);
    return r;
  }
  async function closed(r,reason,outcome,mask) {
    const s = await sample(r);
    assert.deepEqual([s.reason,s.outcome],[reason,outcome]);
    assert.ok(s.closed_ns >= r.dispatch_ns);
    if (reason !== ABANDONED) {
      assert.equal(s.decision_mask,mask);
      const observed = [...s.arrivals].filter((_,i) => (mask & 1<<i) && s.prices[i]>0n);
      const oldest = observed.reduce((a,b) => a<b ? a : b,s.closed_ns);
      assert.equal(s.observed_ns,oldest);
    }
    const m = await mark(r.asset);
    assert.deepEqual([...m.active],[]);
    if (outcome === PRIMARY) {
      assert.ok(s.sealed.quality);
      assert.deepEqual([s.candidate,s.candidate_ns],[s.sealed.price,s.observed_ns]);
      assert.deepEqual([m.source,m.published,m.price,m.dispatch_ns,m.observed_ns,m.applied_ns],
        [1,r.round,s.sealed.price,r.dispatch_ns,s.observed_ns,s.closed_ns]);
    } else assert.deepEqual([s.candidate,s.candidate_ns],[0n,0n]);
    assert.equal(await finish(r),0);
    assert.deepEqual(await sample(r),s);
    sealed.push(s);
    return s;
  }
  async function unchanged(r,previous) {
    assert.deepEqual(stableMark(await mark(r.asset)),stableMark(previous));
  }

  const first = await open(BTC,1n,0);
  assert.equal(await begin(BTC,1n),0);
  assert.equal(await report(first,0,MID,reporters[1]),1);
  assert.equal(await report(first,0,MID,reporters[8]),1);
  assert.equal(await admin('report_price',BTC,EPOCH,1n,0,MID),1);
  assert.equal(await report(first,0,MAX+1n),5);
  assert.deepEqual(await sample(first),first);
  await send(first,0,MID);
  const once = await sample(first);
  await send(first,0,MID);
  assert.equal(await report(first,0,MID+1n),10);
  assert.deepEqual(await sample(first),once);
  for (const slot of [1,2,3]) await send(first,slot,MID);
  assert.equal((await sample(first)).reason,0);
  assert.equal((await mark(BTC)).accepted,0n);
  await send(first,4,MID);
  const early = await closed(first,QUORUM,PRIMARY,31);
  assert.deepEqual([early.sealed.survivors,early.sealed.survivor_mask,early.sealed.dispersion_bps,
    early.closed_ns,early.observed_ns],[5,31,0n,early.arrivals[4],once.arrivals[0]]);
  const btc = await mark(BTC);
  await send(first,4,MID);
  assert.equal(await report(first,4,MID-1n),10);
  await send(first,6,0n);
  const diagnostic = await sample(first);
  assert.equal(diagnostic.mask,95);
  assert.ok(diagnostic.arrivals[6] > early.closed_ns && diagnostic.prices[6] === 0n);
  assert.deepEqual(decided(diagnostic),decided(early));
  await unchanged(first,btc);

  // A zero is a received failure. The eighth response takes precedence
  // over the simultaneous fifth surviving sample.
  const tie = await open(ETH,1n,1);
  for (const slot of [0,3,7]) await send(tie,slot,0n);
  for (const slot of [1,2,4,5]) await send(tie,slot,MID);
  const waiting = await sample(tie);
  assert.deepEqual([waiting.reason,waiting.mask,waiting.current.survivors],[0,191,4]);
  await send(tie,6,MID);
  const eighth = await closed(tie,ALL,PRIMARY,255);
  assert.deepEqual([eighth.sealed.survivors,eighth.sealed.survivor_mask,eighth.sealed.usd_count,
    eighth.sealed.usdt_count,eighth.sealed.gap_bps,eighth.observed_ns],[5,118,0,5,0n,eighth.arrivals[1]]);
  assert.ok(eighth.arrivals[0]>0n && eighth.arrivals[0]<eighth.observed_ns);

  // For three points x−d, x, x+d, sample deviation is d. Raising
  // the top by a single E8 atom fails the exact test at the same display.
  const edge = [MID-E8/2n,MID,MID+E8/2n];
  const over = await open(SOL,1n,2);
  for (const [slot,v] of [...edge.slice(0,2),edge[2]+1n,0n,0n,0n,0n,0n].entries())
    await send(over,slot,v);
  const above = await closed(over,ALL,WEAK,255);
  assert.equal((await mark(SOL)).price,0n);
  const exact = await open(ICP,1n,4);
  for (const [slot,v] of edge.entries()) await send(exact,slot,v);
  await at(12);
  assert.equal(await finish(exact),12);
  assert.equal((await mark(ICP)).now_ns,exact.dispatch_ns+8n*SECOND-1n);
  assert.equal((await sample(exact)).reason,0);
  await send(exact,3,200n*E8);
  const equal = await closed(exact,TIMEOUT,PRIMARY,7);
  assert.deepEqual([equal.mask,equal.closed_ns,equal.arrivals[3]],
    [15,exact.dispatch_ns+8n*SECOND,equal.closed_ns]);
  for (const s of [equal,above]) {
    assert.deepEqual([s.sealed.price,s.sealed.survivors,s.sealed.survivor_mask,
      s.sealed.dispersion_bps,s.sealed.quality],[MID,3,7,50n,s === equal]);
  }

  // USD occupies bits 0 and 3. Both old readings are trimmed in the pool,
  // but the observation clock still belongs to the first of them.
  async function divergence(r,low,high) {
    for (const slot of [0,3]) await send(r,slot,low);
    for (const slot of [1,2,4,5]) await send(r,slot,high);
    assert.equal((await sample(r)).reason,0);
    await send(r,6,high);
    const s = await closed(r,QUORUM,PRIMARY,127);
    const published = await mark(r.asset);
    assert.deepEqual([s.sealed.price,s.sealed.survivors,s.sealed.survivor_mask,s.observed_ns],
      [high,5,118,s.arrivals[0]]);
    assert.ok(s.arrivals[0]<s.arrivals[1]);
    await send(r,7,high);
    const late = await sample(r);
    assert.deepEqual([late.mask,late.current.usd_count,late.current.usdt_count,late.current.survivor_mask,
      late.current.survivors,late.current.price,late.current.quality],[255,2,6,246,6,high,true]);
    assert.deepEqual(decided(late),decided(s));
    await unchanged(r,published);
    return late.current.gap_bps;
  }
  const usdGap = await divergence(await open(BTC,2n,13),MID,102n*E8);
  assert.equal(usdGap,200n);

  const weak = await open(ETH,2n,14);
  await send(weak,1,MID);
  await send(weak,3,MID);
  await at(22);
  await pic.tick(1);
  assert.equal(await finish(weak),0);
  const two = await closed(weak,TIMEOUT,WEAK,10);
  assert.deepEqual([two.closed_ns,two.sealed.survivors,two.sealed.quality],[weak.dispatch_ns+8n*SECOND,2,false]);
  const prior = await mark(ETH);
  assert.deepEqual([prior.price,prior.published,prior.accepted],[MID,1n,1n]);
  await send(weak,2,MID);
  const three = await sample(weak);
  assert.equal(three.current.quality,true);
  assert.deepEqual(decided(three),decided(two));
  await unchanged(weak,prior);

  const delayed = await open(ICP,2n,23);
  for (const slot of [0,1,2]) await send(delayed,slot,MID+1n);
  await at(39);
  await pic.tick(1);
  assert.equal((await sample(delayed)).reason,0,'a query cannot apply a price');
  assert.equal(await finish(delayed),0);
  const dropped = await closed(delayed,ABANDONED,DROPPED,7);
  assert.deepEqual([dropped.closed_ns,dropped.mask,dropped.current.quality],
    [delayed.dispatch_ns+16n*SECOND,7,true]);
  const unchangedIcp = await mark(ICP);
  assert.deepEqual([unchangedIcp.published,unchangedIcp.price,unchangedIcp.accepted],[1n,MID,1n]);

  const failed = await open(BTC,3n,40);
  for (let i=0;i<8;i++) await send(failed,i,0n);
  const none = await closed(failed,ALL,WEAK,255);
  assert.deepEqual([none.sealed.survivors,none.observed_ns],[0,none.closed_ns]);
  assert.equal((await mark(BTC)).price,102n*E8);
  assert.equal(await divergence(await open(SOL,2n,41),1n,MAX),1_000_000_000_000_000n);

  // A completely unattended collection closes under the shared Reactor.
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  const idle = await open(ETH,3n,42);
  for (const slot of [1,2,3]) await send(idle,slot,MID);
  await at(50);
  await pic.tick(12);
  const timer = await closed(idle,TIMEOUT,PRIMARY,14);
  assert.ok(timer.closed_ns >= idle.dispatch_ns+8n*SECOND && timer.closed_ns < idle.dispatch_ns+16n*SECOND);

  // Diagnostic retention is measured from dispatch, independently of
  // application time. There is no retention extension on a late report.
  await at(124);
  await send(exact,4,MID);
  const last = await sample(exact);
  assert.equal(last.arrivals[4],exact.dispatch_ns+120n*SECOND-1n);
  assert.deepEqual(decided(last),decided(equal));
  assert.equal(await report(exact,5,MID),8);
  assert.equal((await mark(ICP)).now_ns,exact.dispatch_ns+120n*SECOND);
  assert.equal((await sample(exact)).code,8);
  await unchanged(exact,unchangedIcp);
  for (const [asset,accepted] of [[BTC,2n],[ETH,2n],[ICP,1n],[SOL,1n]]) {
    const m = await mark(asset);
    assert.deepEqual([m.accepted,m.fallbacks,m.pending,...m.active],[accepted,0n,0n]);
  }

  // Pinned tests/PriceFeedFanout.test.mo:70–84,110–115. Preserve the
  // source labels and arrival order. USD a/b use installed slots 0/3
  // and USDT a/b/c/d/e use 1/2/4/5/6. Inputs below are hundredths of USD.
  const cents = n => BigInt(n)*1_000_000n;
  const agreeing = await open(ICP,3n,125);
  for (const [slot,v] of [[1,10000],[0,10005],[2,9995],[4,10002]]) {
    await send(agreeing,slot,cents(v));
    assert.equal((await sample(agreeing)).reason,0);
  }
  await send(agreeing,3,cents(10001));
  const fifth = await closed(agreeing,QUORUM,PRIMARY,31);
  const published = await mark(ICP);
  assert.deepEqual([fifth.closed_ns,fifth.sealed.price,fifth.sealed.survivors,published.accepted],
    [fifth.arrivals[3],cents(10001),5,2n]);
  for (const [slot,v] of [[5,10003],[6,9998]]) {
    await send(agreeing,slot,cents(v));
    const late = await sample(agreeing);
    assert.equal(late.prices[slot],cents(v));
    assert.ok(late.arrivals[slot]>fifth.closed_ns);
    assert.deepEqual([late.mask,late.current.survivors,late.current.quality],[(1<<(slot+1))-1,slot+1,true]);
    assert.ok(late.current.dispersion_bps<=50n);
    assert.deepEqual(decided(late),decided(fifth));
    await unchanged(agreeing,published);
  }
  const seven = await sample(agreeing);
  assert.equal(await finish(agreeing),0);
  assert.deepEqual(await sample(agreeing),seven);

  const cluster = await open(ICP,4n,127);
  for (const [slot,v] of [[1,10000],[2,10010],[0,10020],[4,10030]]) await send(cluster,slot,cents(v));
  assert.equal((await sample(cluster)).reason,0);
  await send(cluster,5,cents(10300));
  const trimmed = await sample(cluster);
  assert.deepEqual([trimmed.reason,trimmed.mask,trimmed.current.survivors,trimmed.current.survivor_mask],
    [0,55,4,23]);
  assert.equal((await mark(ICP)).accepted,2n);
  await send(cluster,3,cents(10015));
  const sixth = await closed(cluster,QUORUM,PRIMARY,63);
  assert.deepEqual([sixth.closed_ns,sixth.sealed.price,sixth.sealed.survivors,
    sixth.sealed.survivor_mask,(await mark(ICP)).accepted],[sixth.arrivals[3],cents(10015),5,31,3n]);
  assert.deepEqual(await custody(),original);
  const result = {journey:'P-01',markets:4,publishers:publishers.length,rounds:sealed.length,
    quorum:sealed.filter(s=>s.reason===QUORUM).length,all:sealed.filter(s=>s.reason===ALL).length,
    timeout:sealed.filter(s=>s.reason===TIMEOUT).length,abandoned:sealed.filter(s=>s.reason===ABANDONED).length,
    primary:sealed.filter(s=>s.outcome===PRIMARY).length,weak:sealed.filter(s=>s.outcome===WEAK).length,
    displayBps:[equal,above].map(s=>Number(s.sealed.dispersion_bps)),quality:[equal,above].map(s=>s.sealed.quality),
    usdGap:Number(usdGap),maxPrice:String(MAX),cutoffs:[8,16,120],unattended:1,unchangedLedgers:ledgers.length};
  console.log(JSON.stringify(result));
  return result;
}
