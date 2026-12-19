// H-01 and D-04. Run in the disposable PocketIC layout from paths.sh.
// Save receipts independently before their protected withdrawal slot turns over.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

const max = (1n << 64n) - 1n;
const byKey = (a,b) => a.key === b.key ? 0 : a.key < b.key ? -1 : 1;
const checkOwner = (row,who) => assert.deepEqual([...row.owner],[...who.toUint8Array()]);
const claim = row => [row.free,row.held,row.locked];

// Deterministic unsorted keys above JS safe integer precision. The last
// two page boundaries insert *before* existing cursors. The paid key is
// the greatest possible u64, and ends up alone on the final page.
function keys() {
  let n = 0x4d445831n;
  const list = Array.from({length:130}, () => {
    n = (6364136223846793005n * n + 1442695040888963407n) & max;
    return n;
  });
  assert.ok(list.every(k => k > BigInt(Number.MAX_SAFE_INTEGER)));
  list[0] = max;
  list[64] = 3n;
  list[128] = 4n;
  assert.equal(new Set(list).size,list.length);
  return list;
}

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const peers = await installLedgers(ctx), [usd,btc] = peers;
  const admin = (...args) => ctx.call(baseline,...args);
  const as = (who,...args) => ctx.callAs(who,baseline,...args);
  const a = (...args) => as(alice,...args);
  const b = (...args) => as(bo,...args);
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  const funded = 250n * usd.unit;
  for (const [p,who,amount] of [[usd,alice,funded],[btc,bo,btc.unit]]) {
    const block = await p.push(who,amount,1n);
    await checkReceipt(p,block,{from:who,to:canisterId,amount,key:1n});
    assert.equal(await as(who,'claim_push',p.asset,amount,1n,block),0);
  }
  const fundedHistory = await histories();
  // Same order key, distinct private maker and taker receipts.
  const price = 100_000_000n;
  assert.equal(await b('order',btc.asset,2n,1,btc.unit,100n*price,0,0n),0);
  assert.equal(await a('order',btc.asset,2n,0,2n*btc.unit,101n*price,0,0n),0);
  const until = await nowNs(pic) + 600_000_000_000n;
  // Two push receipts plus these preparations fill the ordinary table.
  for (let k=100n;k<146n;k++) assert.equal(await b('prepare_pull',usd.asset,1n,k,until),0);
  assert.equal(await b('prepare_pull',usd.asset,1n,146n,until),7);
  const prepare = async (who,key,debit) => {
    assert.equal(await as(who,'prepare_withdraw',usd.asset,debit-usd.fee,key,until),0);
  };
  const cancel = async (who,key) => {
    assert.equal(await as(who,'cancel_transfer',key),0);
    return as(who,'transfer_status',key);
  };
  const other = [];
  for (const key of [max,9n]) {
    await prepare(bo,key,2n*usd.unit);
    other.push(await cancel(bo,key));
  }
  await prepare(bo,10n,2n*usd.unit);

  const guest = Principal.anonymous();
  const snapshot = async who => {
    const member = who===alice || who===bo;
    const row = await as(who,'account_snapshot');
    checkOwner(row,who);
    const wallet = await as(who,'wallet_status');
    assert.deepEqual(row.wallet,wallet);
    assert.deepEqual(row.inbox,await as(who,'transfer_inbox'));
    assert.deepEqual(row.inbox.map(r=>r.receipt),await as(who,'my_transfers'));
    assert.deepEqual(row.markets.map(m=>m.asset),[1,2,3,4]);
    for (const market of row.markets) {
      assert.deepEqual(Object.keys(market).sort(),['asset','fills','orders']);
      const book = await as(who,'book',market.asset);
      assert.deepEqual([market.orders,market.fills],[book.orders,book.fills]);
      if (market.asset !== btc.asset || !member)
        assert.deepEqual([market.orders,market.fills],[[],[]]);
    }
    const assets = row.wallet.wallet.assets;
    assert.equal(assets.length,5);
    for (const [i,p] of peers.entries()) {
      assert.deepEqual([...assets[i].ledger],[...p.canisterId.toUint8Array()]);
      if (i>=2 || !member) assert.deepEqual(claim(assets[i]),[0n,0n,0n]);
    }
    if (!member) {
      assert.equal(row.wallet.wallet.member,false);
      assert.deepEqual([row.inbox,row.retired,row.has_more],[[],[],false]);
    } else {
      const isMaker = who===bo;
      const {fills,orders} = row.markets[0];
      assert.deepEqual([orders.length,fills.length],[1,1]);
      const fill = fills[0], fee = isMaker ? 50_000n : 100_000n;
      assert.deepEqual([fill.id,fill.key,fill.side,fill.maker,fill.price,fill.amount,fill.gross,fill.fee],
        [1n,2n,isMaker?1:0,isMaker,100n*price,btc.unit,100_000_000n,fee]);
      assert.deepEqual([orders[0].key,orders[0].filled,orders[0].fee,orders[0].gross],
        [2n,btc.unit,fee,100_000_000n]);
      assert.deepEqual(claim(assets[btc.asset]),[isMaker?0n:btc.unit,0n,0n]);
    }
    return row;
  };
  let staleRejections=0,invalidCursors=0;
  const page = async (who,revision,cursor,current=revision,code=0) => {
    const row = await as(who,'account_retired',revision,cursor);
    checkOwner(row,who);
    assert.deepEqual([row.code,row.revision],[code,current]);
    if (code) assert.deepEqual([row.retired,row.has_more],[[],false]);
    if (code===10) staleRejections++;
    if (code===2) invalidCursors++;
    return row;
  };
  const walk = async (who,head,expected) => {
    const found = [], sizes = [];
    let row = head, after = 0n;
    for (;;) {
      const batch = row.retired;
      assert.equal(batch.length,Math.min(64,expected.length-found.length));
      sizes.push(batch.length);
      for (const receipt of batch) {
        assert.ok(receipt.key>after);
        after = receipt.key;
        found.push(receipt);
      }
      assert.equal(row.has_more,found.length<expected.length);
      if (!row.has_more) break;
      row = await page(who,head.revision,after);
    }
    assert.deepEqual(found,[...expected].sort(byKey));
    const all = [...head.inbox.map(r=>r.receipt),...found];
    assert.equal(new Set(all.map(r=>r.key)).size,all.length);
    const end = await page(who,head.revision,after);
    assert.deepEqual([end.retired,end.has_more],[[],false]);
    return sizes;
  };

  const ids = keys(), expected = [], boundaries = [];
  const first = ids[0];
  await prepare(alice,first,usd.unit);
  assert.equal(await a('execute_transfer',first),0);
  for (let i=0;i<50;i++) {
    const t = await a('transfer_status',first);
    if (t.status===4) {
      assert.deepEqual([t.block,t.attempts,t.amount,t.fee],
        [BigInt(fundedHistory[0].length),1,usd.unit-usd.fee,usd.fee]);
      await checkReceipt(usd,t.block,{from:canisterId,to:alice,amount:t.amount,key:first,created:t.created});
      expected.push(t);
      break;
    }
    assert.equal(t.status,2);
    await pic.tick(2);
  }
  assert.equal(expected.length,1);
  const afterPayment = await histories();
  assert.deepEqual(afterPayment.slice(1),fundedHistory.slice(1));
  assert.deepEqual(afterPayment[0].slice(0,-1),fundedHistory[0]);

  let old;
  for (let i=1;i<ids.length;i++) {
    const key = ids[i], debit = usd.unit + BigInt(i);
    await prepare(alice,key,debit);
    if ([64,65,128,129].includes(i)) {
      const head = await snapshot(alice);
      assert.equal(expected.length,i);
      if (i===65 || i===129) {
        // A newly retired key now sorts ahead of the old cursor. An
        // unpinned continuation here would miss that receipt completely.
        assert.equal(head.revision,old.revision+1n);
        assert.ok(ids[i-1]<old.retired.at(-1).key);
        await page(alice,old.revision,old.retired.at(-1).key,head.revision,10);
      }
      const sizes = await walk(alice,head,expected);
      boundaries.push(sizes);
      assert.deepEqual(head.inbox.map(r=>r.receipt.key),[key,1n]);
      const live = head.inbox[0].receipt;
      assert.deepEqual([live.kind,live.status,live.amount,live.fee,live.attempts],
        [2,1,debit-usd.fee,usd.fee,0]);
      assert.deepEqual(claim(head.wallet.wallet.assets[0]),[47_799_000n-debit,101_101_000n,debit]);
      assert.equal(head.markets[0].orders[0].held,101_101_000n);
    }
    if (i===129) break;
    const t = await cancel(alice,key);
    assert.deepEqual([t.key,t.status,t.amount,t.fee,t.expires,t.attempts,t.block],
      [key,6,debit-usd.fee,usd.fee,until,0,0n]);
    expected.push(t);
    if (i===64 || i===128) old = await a('account_snapshot');
  }
  assert.deepEqual(boundaries,[[64],[64,1],[64,64],[64,64,1]]);
  const head = await snapshot(alice), seller = await snapshot(bo), empty = await snapshot(cy);
  const cursor = head.retired.at(-1).key, revision = head.revision;
  const anonymous = await snapshot(guest);
  assert.deepEqual([seller.revision,empty.revision,anonymous.revision],[revision,0n,0n]);
  assert.deepEqual(await walk(bo,seller,other),[2]);
  assert.deepEqual(claim(seller.wallet.wallet.assets[0]),[97_950_000n,0n,2_000_000n]);
  assert.deepEqual([other[0].key,other[0].status,expected[0].key,expected[0].status],[max,6,max,4]);
  for (const [who,bad] of [[alice,0n],[alice,9n],[alice,ids.at(-1)],[bo,cursor]])
    await page(who,revision,bad,revision,2);

  for (const who of [cy,guest]) {
    await page(who,revision,cursor,0n,2);
    await page(who,revision-1n,cursor,0n,2);
  }

  // A different customer's commit must also invalidate the old read. An
  // idempotent retry of a paid withdrawal does not move the revision.
  assert.equal(await a('execute_transfer',max),0);
  assert.equal((await a('account_snapshot')).revision,revision);
  await cancel(bo,10n);
  await page(alice,revision,cursor,revision+1n,10);
  assert.equal(await a('cancel_after',0n,{some:5}),0);
  assert.equal((await admin('set_dispatch_paused',true)).paused,true);
  const armed = await snapshot(alice);
  assert.equal(armed.markets[0].orders[0].status,1);
  assert.deepEqual(claim(armed.wallet.wallet.assets[0]),[47_799_000n-1_000_129n,101_101_000n,1_000_129n]);
  await pic.advanceTime(6000);
  await pic.tick(3);
  const expired = await snapshot(alice);
  // A clock advance alone changes the effective order status, even at
  // an unchanged journal revision. The retired suffix is immutable.
  assert.equal(expired.revision,armed.revision);
  assert.ok(expired.wallet.wallet.now>armed.wallet.wallet.now);
  assert.deepEqual([expired.markets[0].orders[0].status,expired.markets[0].orders[0].held],
    [4,101_101_000n]);
  assert.deepEqual(expired.wallet.wallet.assets,armed.wallet.wallet.assets);
  await walk(alice,armed,expected);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  await pic.tick(8);
  const settled = await snapshot(alice);
  assert.ok(settled.revision>expired.revision);
  await page(alice,expired.revision,cursor,settled.revision,10);
  assert.deepEqual(claim(settled.wallet.wallet.assets[0]),[148_900_000n-1_000_129n,0n,1_000_129n]);
  assert.deepEqual([settled.markets[0].orders[0].status,settled.markets[0].orders[0].held],[4,0n]);
  const finalSeller = await snapshot(bo);
  assert.deepEqual(claim(finalSeller.wallet.wallet.assets[0]),[99_950_000n,0n,0n]);
  assert.deepEqual(await histories(),afterPayment);
  assert.equal(await usd.balance(alice),usd.initial-funded+usd.unit-2n*usd.fee);
  assert.equal(await usd.balance(bo),usd.initial);
  assert.equal(await btc.balance(bo),btc.initial-btc.unit-btc.fee);
  assert.equal(await btc.balance(alice),btc.initial);
  let quote;
  for (const p of peers) {
    const fees = p===usd?150_000n:0n;
    const total = p===usd?funded-usd.unit:p===btc?btc.unit:0n;
    const held = [settled,finalSeller].flatMap(s=>claim(s.wallet.wallet.assets[p.asset]));
    assert.equal(held.reduce((n,x)=>n+x,fees),total);
    assert.equal(await p.reserve(),total);
    const audit = await admin('reserve_status',p.asset);
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,total,total,fees]);
    if (p===usd) quote = audit;
    const burned = p===usd?2n*p.fee:p===btc?p.fee:0n;
    assert.equal(await p.actor.icrc1_total_supply(),2n*p.initial-burned);
  }
  assert.deepEqual([staleRejections,invalidCursors],[4,8]);
  console.log(JSON.stringify({retired:expected.length,otherRetired:other.length,boundaries,
    staleRejections,invalidCursors,expiredHeld:String(expired.markets[0].orders[0].held),
    liveLock:String(settled.wallet.wallet.assets[0].locked),quoteReserve:String(quote.actual),
    quoteFees:String(quote.fees),payouts:afterPayment[0].length-fundedHistory[0].length,ledgers:peers.length}));
}
