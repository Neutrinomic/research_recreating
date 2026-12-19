// P-03. Hold Reactor dispatch so each explicit worker turn and each
// competing ingress has a known position relative to the price publication.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, ETH = 2, BUY = 0, SELL = 1, FOK = 2;
const P = 100_000_000n, EPOCH = 1n, MARK = 99n*P, ASK = 100n*P, CAP = 101n*P;
const cash = 250_000_000n, size = 200_000_000n, hold = 202_202_000n;
const lot = 10_000n, low = 5n*P, bidHold = 501n;
const keys = (first,n) => Array.from({length:n},(_,i) => BigInt(first+i));
const bid = key => ({key,asset:BTC,side:BUY,amount:lot,price:low,deadline_ns:0n,post_only:true});
const terms = t => [t.asset,t.key,t.side,t.amount,t.price,t.epoch,t.deadline_ns];

// Messages may be inducted in either order. The permanent sequence recorded
// by the exchange must break the tie, even when both IC clocks are equal.
async function simultaneous({pic,baseline,canisterId},request) {
  const wire = baseline.wire.stage_fok;
  const payload = wire.encodeRequest(request);
  const effective = {CanisterId:Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const pending = [];
  for (const sender of [alice,bo]) {
    const ticket = await pic.client.submitCall({canisterId,sender,method:wire.methodName,payload});
    pending.push({effective_principal:effective,message_id:ticket.messageId});
  }
  await pic.tick();
  for (const messageId of pending) {
    const result = await pic.client.ingressStatus({messageId});
    assert.ok(result?.body,'both staged requests must finish in the first tick');
    assert.equal(wire.decodeResponse(new Uint8Array(result.body)),0);
  }
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const call = (who,...cmd) => ctx.callAs(who,baseline,...cmd);
  const admin = (...cmd) => ctx.call(baseline,...cmd);
  const status = (who,key) => call(who,'stage_status',key);
  const tickets = (who,ids) => call(who,'order_status',ids);
  const head = async () => (await call(cy,'maker_state')).through;
  const revision = async () => (await call(cy,'account_snapshot')).revision;
  const depth = async () => {
    const b = await call(cy,'book',BTC);
    return [b.bids,b.asks].map(rows => rows.map(r => [r.price,r.amount]));
  };
  const peers = await installLedgers(ctx,[cy]), [usd,btc] = peers;
  const coins = 225_000_000n;
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  for (const [who,p,amount,key] of [[alice,usd,cash,1n],[bo,usd,cash,1n],
    [cy,usd,usd.unit,1n],[cy,btc,coins,2n]]) {
    const block = await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:canisterId,amount,key,pull:false});
    assert.equal(await call(who,'claim_push',p.asset,amount,key,block),0);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await histories();
  async function wallet(who,quote,base,heldCash=0n,heldBase=0n) {
    const w = await call(who,'wallet');
    assert.deepEqual(w.assets.map(a => [a.free,a.held,a.locked]),[
      [quote-heldCash,heldCash,0n],[base-heldBase,heldBase,0n],...peers.slice(2).map(() => [0n,0n,0n])]);
  }

  const reporters = Array.from({length:9},(_,i) => identity(40+i));
  assert.equal(await admin('configure_prices',EPOCH,reporters.map(p => p.toUint8Array())),0);
  let paused = await admin('set_dispatch_paused',true);
  for (let i=0;i<10 && paused.pending_timer_callbacks;i++) {
    await pic.tick(2);
    paused = await admin('set_dispatch_paused',true);
  }
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  const start = (Math.floor(await pic.getTime()/1000)+2)*1000;
  const at = second => pic.setTime(start+second*1000);
  const deadline = BigInt(start+12_000)*1_000_000n;
  async function publish(round) {
    assert.equal(await admin('begin_prices',BTC,EPOCH,round),0);
    for (let i=0;i<5;i++) assert.equal(await call(reporters[i],'report_price',BTC,EPOCH,round,i,MARK),0);
    const m = await call(cy,'market_mark',BTC);
    assert.deepEqual([m.epoch,m.published,m.source,m.price],[EPOCH,round,1,MARK]);
    return m;
  }
  const shared = [BTC,7n,BUY,size,CAP,EPOCH,deadline];
  await at(0);
  await simultaneous(ctx,shared);
  const queue = [];
  for (const who of [alice,bo]) {
    const r = await status(who,7n);
    assert.deepEqual(terms(r),shared);
    assert.deepEqual([r.code,r.status,r.ordinal,r.reserved,r.order_id,r.final_ns],[0,1,1n,hold,0n,0n]);
    assert.deepEqual(await tickets(who,[7n]),[null]);
    assert.equal(await call(who,'stage_fok',...shared),0);
    await wallet(who,cash,0n,hold);
    queue.push({who,r});
  }
  queue.sort((a,b) => Number(a.r.sequence-b.r.sequence));
  const [{who:first,r:a},{who:second,r:b}] = queue;
  assert.deepEqual([a.sequence,b.sequence,a.created_ns],[1n,2n,b.created_ns]);
  assert.equal((await status(cy,7n)).code,8);
  assert.equal(await head(),0n);
  assert.deepEqual(await depth(),[[],[]]);

  // Both makers arrive later than the instructions, at a price different
  // from both the cap and the mark. The first maker must be exhausted first.
  await at(1);
  for (const [key,n] of [[10n,125_000_000n],[11n,100_000_000n]]) {
    assert.equal(await call(cy,'order',BTC,key,SELL,n,ASK,0,0n),0);
  }
  const asks = () => tickets(cy,[10n,11n]);
  const prior = await asks();
  assert.ok(prior.every(t => t.some.order.created_ns > a.created_ns));
  assert.deepEqual(await depth(),[[],[[ASK,coins]]]);
  await wallet(cy,usd.unit,coins,0n,coins);
  await at(2);
  const mark = await publish(1n);
  // A taker could otherwise buy the residual or destroy the first FOK's
  // depth. Check that the barrier also applies to alternate entry points.
  const jump = key => call(second,'order',BTC,key,BUY,lot,CAP,1,0n);
  assert.equal(await jump(20n),7);
  assert.equal(await call(second,'direct_swap',BTC,BUY,false,21n,usd.unit,CAP,1n,deadline),7);
  const crossing = {...bid(22n),price:CAP,post_only:false};
  assert.deepEqual([...await call(second,'maker_batch',[crossing])],[7]);
  assert.deepEqual(await tickets(second,[20n,21n,22n]),[null,null,null]);
  assert.equal((await call(second,'direct_status',21n)).code,8);
  assert.deepEqual(await asks(),prior);
  assert.deepEqual(await status(first,7n),a);
  assert.deepEqual(await status(second,7n),b);
  // No eligible ETH queue exists. Its maker can place and cancel normally.
  assert.equal(await call(cy,'order',ETH,23n,BUY,10n**14n,low,0,0n),0);
  await wallet(cy,usd.unit,coins,bidHold,coins);
  assert.equal(await call(cy,'cancel',23n),0);
  assert.equal(await head(),3n);

  const settled = [];
  async function resolve(who,held,m,orderId,filled) {
    assert.equal(await call(cy,'settle_stages'),0);
    const t = await status(who,held.key);
    assert.deepEqual({...t},{...held,status:filled?2:3,final_ns:t.final_ns,order_id:orderId,
      source:m.source,round:m.published,mark:m.price,dispatch_ns:m.dispatch_ns,
      applied_ns:m.applied_ns,observed_ns:m.observed_ns,gross:filled?200_000_000n:0n,fee:filled?200_000n:0n});
    assert.ok(t.created_ns<t.dispatch_ns && t.dispatch_ns<=t.applied_ns &&
      t.applied_ns<=t.final_ns && t.final_ns<t.deadline_ns);
    settled.push({who,t});
    return t;
  }
  await at(3);
  const won = await resolve(first,a,mark,4n,true);
  assert.deepEqual(await status(second,7n),b);
  assert.equal(await jump(24n),7);
  const thin = await asks(), remainder = coins-size;
  assert.deepEqual(thin.map(({some:{order:t}}) =>
    [t.id,t.status,t.filled,t.remaining,t.held,t.gross,t.fee]),[
    [1n,2,125_000_000n,0n,0n,125_000_000n,62_500n],
    [2n,1,75_000_000n,remainder,remainder,75_000_000n,37_500n]]);
  const credit = usd.unit+199_900_000n, change = cash-200_200_000n;
  await wallet(first,change,size);
  await wallet(second,cash,0n,hold);
  await wallet(cy,credit,remainder,0n,remainder);
  const lost = await resolve(second,b,mark,5n,false);
  assert.ok(lost.final_ns>=won.final_ns);
  assert.deepEqual(await asks(),thin);
  assert.deepEqual(await depth(),[[],[[ASK,remainder]]]);
  await wallet(second,cash,0n);
  await wallet(cy,credit,remainder,0n,remainder);
  assert.equal(await call(cy,'cancel',11n),0);

  // Leave 93 live orders and fill every remaining slot with a pending
  // instruction. At the limit all three admission paths must fail cleanly.
  async function pad(firstKey,count) {
    const list = keys(firstKey,count).map(bid);
    for (let i=0;i<count;i+=32) {
      const batch = list.slice(i,i+32);
      assert.deepEqual([...await call(cy,'maker_batch',batch)],batch.map(() => 0));
    }
    assert.deepEqual(await depth(),[[[low,BigInt(count)*lot]],[]]);
    await wallet(cy,credit,remainder,BigInt(count)*bidHold);
  }
  async function clear(count) {
    const r = await call(cy,'cancel_orders',BTC,await head());
    assert.deepEqual([r.code,r.count],[0,count]);
    assert.deepEqual(await depth(),[[],[]]);
    await wallet(cy,credit,remainder);
  }
  await at(4);
  const packedResting = 93, packedPending = 35, blocked = 999n;
  await pad(1000,packedResting);
  const park = key => call(second,'stage_fok',BTC,key,BUY,lot,low,EPOCH,deadline);
  const waiting = [];
  for (const [i,key] of keys(100,packedPending).entries()) {
    assert.equal(await park(key),0);
    const t = await status(second,key);
    assert.deepEqual(terms(t),[BTC,key,BUY,lot,low,EPOCH,deadline]);
    assert.deepEqual([t.code,t.status,t.sequence,t.ordinal,t.order_id,t.reserved],
      [0,1,BigInt(i+3),BigInt(i+2),0n,bidHold]);
    waiting.push(t);
  }
  const packed = await revision(), through = await head();
  assert.equal(through,98n);
  assert.equal(await park(blocked),7);
  assert.equal((await status(second,blocked)).code,8);
  assert.equal(await call(cy,'order',BTC,2000n,BUY,lot,low,0,0n),7);
  assert.deepEqual([...await call(cy,'maker_batch',[bid(2001n)])],[7]);
  assert.deepEqual(await tickets(cy,[2000n,2001n]),[null,null]);
  assert.equal(await revision(),packed);
  await wallet(second,cash,0n,BigInt(packedPending)*bidHold);
  await wallet(cy,credit,remainder,BigInt(packedResting)*bidHold);

  async function pages(who,expected) {
    const rev = await revision();
    let before = 0n;
    for (let offset=0;offset<expected.length;offset+=32) {
      const page = await call(who,'stage_page',before,32);
      const rows = expected.slice(offset,offset+32);
      before = offset+32<expected.length ? rows.at(-1).ordinal : 0n;
      assert.deepEqual([page.code,page.revision,page.next,page.rows],[0,rev,before,rows]);
    }
    assert.equal(before,0n);
  }
  await pages(second,[...waiting].reverse().concat(lost));
  await pages(first,[won]);
  assert.deepEqual((await call(cy,'stage_page',0n,32)).rows,[]);
  await at(5);
  const next = await publish(2n);
  for (const [i,t] of waiting.entries()) {
    await resolve(second,t,next,through+BigInt(i+1),false);
    await wallet(second,cash,0n,BigInt(packedPending-i-1)*bidHold);
  }
  assert.equal(await head(),133n);
  assert.deepEqual(await depth(),[[[low,93n*lot]],[]]);
  await clear(packedResting);
  // A completely live working set now forces even the newest terminal
  // decision out of the hot book. Look up all links again after expiry.
  await pad(3000,128);
  assert.equal(await head(),261n);
  await clear(128);
  const completed = await revision();
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  await at(16);
  await pic.tick(12);
  assert.equal(await call(first,'settle_stages'),0);
  const frozen = await revision();
  assert.equal(frozen,completed);
  for (const who of [first,second]) {
    const rows = settled.filter(x => x.who===who).map(x => x.t);
    await pages(who,[...rows].reverse());
    const orders = await tickets(who,rows.map(r => r.key));
    for (const [i,t] of rows.entries()) {
      const {asset,order:o} = orders[i].some;
      const filled = t.status===2 ? t.amount : 0n;
      assert.deepEqual([asset,o.key,o.id,o.side,o.kind,o.status,o.amount,o.price,o.filled,
        o.remaining,o.held,o.gross,o.fee,o.created_ns,o.deadline_ns],
        [BTC,t.key,t.order_id,BUY,FOK,filled?2:5,t.amount,t.price,filled,t.amount-filled,0n,
          t.gross,t.fee,t.final_ns,t.deadline_ns]);
      assert.equal(await call(who,'stage_fok',...terms(t)),0);
      assert.equal(await call(who,'stage_fok',...terms({...t,price:t.price+1n})),10);
      assert.deepEqual(await status(who,t.key),t);
    }
    assert.equal(await call(who,'order',BTC,7n,BUY,size,CAP,FOK,deadline),10);
    assert.equal(await call(who,'cancel_stage',7n),13);
  }
  assert.equal(await revision(),frozen);
  assert.equal(await head(),261n);
  for (const who of [first,second,cy]) {
    const printed = await call(who,'my_fills',0n,200);
    const maker = who===cy;
    const expected = who===second ? [] : [125_000_000n,75_000_000n].map((n,i) =>
      [BTC,BigInt(i+1),maker?BigInt(i+10):7n,maker?SELL:BUY,maker,n,ASK,n,n/(maker?2000n:1000n),won.final_ns]);
    assert.deepEqual(printed.map(({asset,fill:f}) =>
      [asset,f.id,f.key,f.side,f.maker,f.amount,f.price,f.gross,f.fee,f.at_ns]),expected);
  }
  await wallet(first,change,size);
  await wallet(second,cash,0n);
  await wallet(cy,credit,remainder);
  const fees = 300_000n;
  assert.equal(change+cash+credit+fees,2n*cash+usd.unit);
  assert.equal(size+remainder,coins);
  for (const p of peers) {
    const total = p===usd ? 2n*cash+usd.unit : p===btc ? coins : 0n;
    const r = await admin('reserves',p.asset);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.locked,r.fees,r.unresolved],
      [true,true,total,total,0n,p===usd?fees:0n,0]);
    assert.equal(await p.reserve(),total);
    const outside = await Promise.all([alice,bo,cy].map(w => p.balance(w)));
    assert.equal(await p.actor.icrc1_total_supply(),outside.reduce((n,x) => n+x,total));
  }
  assert.deepEqual(await histories(),initial);
  const result = {journey:'P-03',simultaneous:queue.length,filled:1,killed:settled.length-1,
    fills:2,feeAtoms:String(fees),packedResting,packedPending,capacityRefusals:3,
    replayed:settled.length,unchangedLedgers:peers.length};
  console.log(JSON.stringify(result));
  return result;
}
