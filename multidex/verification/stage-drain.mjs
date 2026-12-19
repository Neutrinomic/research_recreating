// P-03. Both full queues run on Reactor from one publication apiece.
// Count local PocketIC ticks after the publishing tick. No wall-time or
// subnet throughput inference follows from this simulated schedule.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, BUY = 0, SELL = 1, EPOCH = 1n, E8 = 100_000_000n;
const lot = 1_000_000n, ask = 100n*E8, cap = 101n*E8, price = 99n*E8;
const gross = 1_000_000n, makerFee = 500n, takerFee = 1_000n, hold = 1_011_010n;
const cash = 300_000_000n, depth = 127n*lot;
const reporters = Array.from({length:9},(_,i) => identity(40+i));
const maxTicks = 512;

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const read = (...input) => call(alice,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  const head = async () => (await read('maker_state')).through;
  const revision = async () => (await read('stage_page',0n,1)).revision;
  const peers = await installLedgers(ctx), [usd,btc] = peers;
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  for (const [from,p,amount] of [[alice,usd,cash],[bo,btc,depth]]) {
    const key = 9n, block = await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await call(from,'claim_push',p.asset,amount,key,block),0);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const blocks = await histories();
  assert.equal(await admin('configure_prices',EPOCH,reporters.map(p=>p.toUint8Array())),0);
  assert.equal(await call(bo,'order',BTC,1n,SELL,depth,ask,0,0n),0);
  const start = (Math.floor(await pic.getTime()/1000)+2)*1000;
  const at = second => pic.setTime(start+second*1000);
  const time = second => BigInt(start+second*1000)*1_000_000n;
  const requests = [], receipts = [];
  async function balances(filled,pending) {
    const spent = filled*(gross+takerFee), held = pending*hold, sold = filled*lot;
    const wallet = async who => (await call(who,'wallet')).assets.map(a=>[a.free,a.held,a.locked]);
    const empty = peers.slice(2).map(()=>[0n,0n,0n]);
    assert.deepEqual(await wallet(alice),[[cash-spent-held,held,0n],[sold,0n,0n],...empty]);
    assert.deepEqual(await wallet(bo),[[filled*(gross-makerFee),0n,0n],[0n,depth-sold,0n],...empty]);
    const book = await read('book',BTC);
    assert.deepEqual(book.bids,[]);
    assert.deepEqual(book.asks.map(r=>[r.price,r.amount]),sold===depth?[]:[[ask,depth-sold]]);
  }
  async function pages() {
    const rev = await revision(), all = [];
    let before = 0n;
    while (all.length<requests.length) {
      const p = await read('stage_page',before,32);
      const n = Math.min(32,requests.length-all.length);
      assert.deepEqual([p.code,p.revision,p.rows.length],[0,rev,n]);
      all.push(...p.rows);
      before = all.length===requests.length ? 0n : BigInt(requests.length-all.length+1);
      assert.equal(p.next,before);
    }
    return all.reverse();
  }

  async function drain(round,lastKey) {
    assert.equal(await admin('begin_prices',BTC,EPOCH,round),0);
    const report = i => [BTC,EPOCH,round,i,price];
    for (let i=0;i<4;i++) assert.equal(await call(reporters[i],'report_price',...report(i)),0);
    await pic.tick(6);
    assert.equal((await read('market_mark',BTC)).published,round-1n);
    // Send the closing report by hand. A high-level awaitCall can advance
    // the replica before returning and would hide worker ticks from us.
    const wire = baseline.wire.report_price;
    const ticket = await pic.client.submitCall({canisterId,sender:reporters[4],
      method:wire.methodName,payload:wire.encodeRequest(report(4))});
    await pic.tick();
    const messageId = {effective_principal:{CanisterId:Buffer.from(canisterId.toUint8Array()).toString('base64')},
      message_id:ticket.messageId};
    const result = await pic.client.ingressStatus({messageId});
    assert.ok(result?.body,'quorum did not close in publishing tick');
    assert.equal(wire.decodeResponse(new Uint8Array(result.body)),0);
    const m = await read('market_mark',BTC);
    assert.deepEqual([m.published,m.source,m.price],[round,1,price]);
    // Only read-only observations between replica ticks. A terminal last
    // receipt is a completion signal only if the entire prefix checks out.
    let ticks = 0;
    while ((await read('stage_status',lastKey)).status===1) {
      assert.ok(ticks<maxTicks,'automatic drain exceeded tick budget in round '+round);
      await pic.tick();
      ticks++;
    }
    return {m,ticks};
  }

  async function run(round,second,n,success) {
    const offset = requests.length, end = time(second+12);
    const terms = key => [BTC,key,BUY,lot,cap,EPOCH,end];
    const placed = await head(), initial = await revision();
    await at(second);
    // Descending keys make an accidental sort by request key observable.
    for (let i=0;i<n;i++) {
      const request = terms(round*1_000n-BigInt(i));
      assert.equal(await read('stage_fok',...request),0);
      requests.push(request);
    }
    const full = initial+BigInt(n), rejected = round*1_000n+1n;
    assert.equal(await read('stage_fok',...terms(rejected)),7);
    assert.equal((await read('stage_status',rejected)).code,8);
    assert.equal(await read('order',BTC,rejected,BUY,lot,ask-1n,0,0n),7);
    assert.deepEqual(await read('order_status',[rejected]),[null]);
    assert.equal(await head(),placed);
    assert.equal(await revision(),full);
    await balances(success?0n:127n,BigInt(n));
    const before = await pages();
    assert.deepEqual(before.slice(0,offset),receipts);
    for (let j=offset;j<requests.length;j++) {
      const r = before[j], ordinal = BigInt(j+1);
      assert.deepEqual([r.asset,r.key,r.side,r.amount,r.price,r.epoch,r.deadline_ns],requests[j]);
      assert.deepEqual([r.code,r.status,r.sequence,r.ordinal,r.reserved,r.order_id,r.final_ns],
        [0,1,ordinal,ordinal,hold,0n,0n]);
    }
    await at(second+1);
    const {m,ticks} = await drain(round,requests.at(-1)[1]);
    assert.equal(await revision(),full+BigInt(n));
    assert.equal(await head(),placed+BigInt(n));
    const after = await pages();
    assert.deepEqual(after.slice(0,offset),receipts);
    for (let j=offset;j<requests.length;j++) {
      const r = after[j];
      assert.deepEqual({...r},{...before[j],status:success?2:3,final_ns:r.final_ns,
        order_id:BigInt(j+2),round,source:1,mark:price,dispatch_ns:m.dispatch_ns,
        applied_ns:m.applied_ns,observed_ns:m.observed_ns,gross:success?gross:0n,fee:success?takerFee:0n});
      assert.ok(r.created_ns<r.dispatch_ns && r.dispatch_ns<=r.applied_ns &&
        r.applied_ns<=r.final_ns && r.final_ns<r.deadline_ns);
      if (j) assert.ok(after[j-1].final_ns<=r.final_ns);
      receipts.push(r);
    }
    await balances(127n,0n);
    return ticks;
  }

  const fillTicks = await run(1n,0,127,true);
  assert.equal((await read('book',BTC)).fills.length,127);
  // With the maker exhausted, 128 more FOKs are admissible. Their first
  // resolution must archive the entire previous book and its 127 fills.
  const killTicks = await run(2n,3,128,false);
  assert.equal((await read('book',BTC)).fills.length,0);
  const done = await revision();
  await at(20);
  await pic.tick(12);
  for (let i=0;i<requests.length;i+=128) {
    const batch = receipts.slice(i,i+128);
    const orders = await read('order_status',batch.map(t=>t.key));
    assert.equal(orders.length,batch.length);
    for (const [j,r] of batch.entries()) {
      const {asset,order:o} = orders[j].some, filled = r.status===2;
      assert.deepEqual([asset,o.id,o.key,o.kind,o.side,o.price,o.amount,o.status,o.filled,
        o.remaining,o.held,o.gross,o.fee,o.created_ns,o.deadline_ns],
        [BTC,r.order_id,r.key,2,BUY,cap,lot,filled?2:5,filled?lot:0n,filled?0n:lot,
          0n,r.gross,r.fee,r.final_ns,r.deadline_ns]);
      assert.equal(await read('stage_fok',...requests[i+j]),0);
    }
  }
  assert.equal(await revision(),done);
  assert.equal(await head(),256n);
  assert.deepEqual(await pages(),receipts);
  assert.deepEqual((await call(bo,'stage_page',0n,32)).rows,[]);
  await balances(127n,0n);
  const maker = (await call(bo,'order_status',[1n]))[0].some.order;
  assert.deepEqual([maker.status,maker.filled,maker.held,maker.gross,maker.fee],
    [2,depth,0n,127n*gross,127n*makerFee]);
  let fees = 0n;
  for (const who of [alice,bo]) {
    const rows = await call(who,'my_fills',0n,200), sell = who===bo;
    assert.equal(rows.length,127);
    for (const [i,{asset,fill:f}] of rows.entries()) {
      const r = receipts[i];
      assert.deepEqual([asset,f.id,f.key,f.maker,f.side,f.amount,f.price,f.gross,f.fee,f.at_ns],
        [BTC,BigInt(i+1),sell?1n:r.key,sell,sell?SELL:BUY,lot,ask,gross,sell?makerFee:takerFee,r.final_ns]);
      fees+=f.fee;
    }
  }
  assert.equal(fees,190_500n);
  for (const p of peers) {
    const total = p===usd?cash:p===btc?depth:0n;
    const r = await admin('reserves',p.asset);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.fees,r.locked,r.unresolved],
      [true,true,total,total,p===usd?fees:0n,0n,0]);
    assert.equal(await p.reserve(),total);
    assert.equal(await p.actor.icrc1_total_supply(),total+await p.balance(alice)+await p.balance(bo));
  }
  assert.deepEqual(await histories(),blocks);
  const result = {journey:'P-03',filled:127,killed:128,publications:2,fillTicks,killTicks,
    replayed:requests.length,feeAtoms:String(fees),unchangedLedgers:peers.length};
  console.log(JSON.stringify(result));
  return result;
}
