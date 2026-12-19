// R-10. Preserve the legacy ambiguity. Then repeat KEEP after two replacement
// replies disappear. Only one new ticket should exist, with two decisions.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, unit = 1_000_000n, lot = 100_000_000n, lock = 501_000n, payout = 910n;
const cost = 5_005_000n, net = 4_997_500n, lower = 1_001_000n;
const outside = 15n * unit, pool = 15n * unit, first = outside + pool + cost + lock, second = 200n * unit;
const heads = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const bid = (key, price) => ['order', BTC, key, 0, lot, price * lot, 0, 0n];
const change = (old, key, price) => ['replace_order', old, key, lot, price * lot, 0n];
const legacyFail = change(12n, 22n, 20n), legacyOk = change(13n, 23n, 5n);
const failed = change(11n, 21n, 20n), won = change(23n, 24n, 6n);
const result = (code, cancelled) => ({code, cancelled, placed: cancelled && !code});
const empty = key => ({...result(0, false), key, rule: 0, old_key: 0n, asset: 0, side: 0,
  amount: 0n, price: 0n, deadline_ns: 0n, revision: 0n, when_ns: 0n});

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([p.paused, p.pending_call_callbacks, p.pending_timer_callbacks], [true, 0n, 0]);
}

async function lose(ctx, image, request) {
  const wire = image.wire[request[0]];
  await ctx.pic.client.submitCall({canisterId: ctx.canisterId, sender: alice,
    method: wire.methodName, payload: wire.encodeRequest(request.slice(1))});
  await ctx.pic.tick(10);
}

async function readReceipt(ctx, s, request, code, start) {
  const [, old_key, key, amount, price, deadline_ns] = request;
  const row = await client(ctx, ctx.current)(alice, 'replacement_receipt', key);
  const {when_ns} = row;
  assert.ok(when_ns >= start && when_ns <= await nowNs(ctx.pic) + 1_000_000n);
  assert.deepEqual({...row}, {...result(code, true), key, rule: 1, old_key, asset: BTC, side: 0,
    amount, price, deadline_ns, revision: ++s.rev, when_ns});
  return row;
}

async function audit(ctx, image, s) {
  const cash = s.returned ? 0n : pool;
  const held = s.won ? 6n * lower + (s.failed ? 0n : cost) + (s.admitted ? lower : 0n) : 2n * cost;
  const free = outside + pool - cash - held;
  const locked = s.paid ? 0n : lock;
  for (const codec of new Set([ctx.baseline, image])) {
    const as = client(ctx, codec);
    const state = await as(alice, 'maker_state');
    assert.equal(state.through, s.admitted ? 133n : s.won ? 132n : 131n);
    const tickets = await as(alice, 'order_status', [11n,12n,13n,14n,21n,22n,23n,24n]);
    const expect = (key, cancelled) => {
      const t = s.tickets.get(key);
      return cancelled ? {...t, held: 0n, status: 3} : t ?? null;
    };
    assert.deepEqual(tickets.map(t => t ? {...t.some.order} : null),
      [expect(11, s.failed), expect(12), expect(13), expect(14), null, null, expect(23, s.won), expect(24)]);
    const archived = await as(alice, 'account_archive', s.rev, 0n, 0n);
    assert.deepEqual(archived.orders.map(t => [t.order.key,t.order.status,t.order.held]),
      [...(s.admitted ? [11n] : []),12n,13n,...(s.won ? [23n] : [])].map(key => [key,3,0n]));
    assert.deepEqual(await as(bo, 'order_status', [21n,22n,23n,24n]), s.others);
    for (const [who, usd] of [[alice,[free,held,locked]],
      [bo,[second + net - 126n * lower,126n * lower,0n]]]) {
      const snap = await as(who, 'account_snapshot');
      assert.equal(snap.revision, s.rev);
      assert.deepEqual(snap.wallet.wallet.assets.map(a => [a.free,a.held,a.locked]),
        [usd,[lot/2n,0n,0n],...Array(3).fill([0n,0n,0n])]);
      assert.deepEqual(await as(who, 'my_fills', 0n, 10), s.fills.get(who));
    }
    const account = await as(alice, 'pool_account');
    assert.deepEqual([account.code,account.revision,account.cash,account.free,account.held,account.locked],
      [0,s.rev,cash,free,held,locked]);
    assert.deepEqual(account.pools.map(p => [p.pool_id,p.cash,p.revision]), [[1n,cash,(s.returned ?? s.funded).revision]]);
    assert.deepEqual(await as(alice, 'pool_receipt', 991n), s.funded);
    assert.deepEqual(await as(alice, 'transfer_status', payout), s.paid ?? s.pending);
    assert.equal((await as(bo, 'transfer_status', payout)).status, 0);
  }
  for (const l of s.ledgers) {
    const total = [first + second - (s.paid ? lock : 0n), lot, 0n, 0n, 0n][l.asset];
    const r = await ctx.call(image,'reserve_status',l.asset);
    assert.deepEqual([r.revision,r.valid,r.exact,r.actual,r.liabilities,r.floor,r.fees,r.locked,r.unresolved],
      [s.rev,true,true,total,total,total,l.asset === USD ? 7_500n : 0n,l.asset === USD ? locked : 0n,0]);
    assert.equal(await l.reserve(),total);
    assert.equal(await l.actor.icrc1_total_supply(),total + await l.balance(alice) + await l.balance(bo));
  }
  assert.deepEqual(await heads(s.ledgers),s.blocks);
}

async function replay(ctx, s) {
  const current = client(ctx,ctx.current);
  for (const key of [22n,23n]) {
    assert.deepEqual({...await current(alice,'replacement_receipt',key)},empty(key));
  }
  for (const codec of [ctx.baseline,ctx.current]) {
    const as = client(ctx,codec);
    // The old action recorded no failed terms. Its reason cannot be recovered.
    assert.deepEqual({...await as(alice,...legacyFail)},result(13,false));
    assert.deepEqual({...await as(alice,...legacyOk)},result(0,true));
    for (const [request, receipt, code] of [[won,s.won,0],[failed,s.failed,6]]) {
      if (!receipt) continue;
      assert.deepEqual({...await as(alice,...request)},result(code,true));
      assert.deepEqual({...await as(alice,...request.slice(0,-1),1n)},result(10,false));
      const key = request[2];
      assert.deepEqual(await current(alice,'replacement_receipt',key),receipt);
      for (const who of [bo,cy]) assert.deepEqual({...await current(who,'replacement_receipt',key)},empty(key));
    }
    if (s.failed) {
      assert.equal((await as(alice,'create_pool',21n,'Must stay unused',false)).code,10);
      assert.equal(await as(alice,'prepare_withdraw',USD,unit,21n,s.pending.expires),10);
      assert.deepEqual({...await as(alice,...change(24n,21n,1n))},result(10,false));
      assert.equal(await as(alice,...bid(11n,10n)),0);
    }
  }
  await audit(ctx,ctx.current,s);
}

export async function seed(ctx) {
  const {baseline,pic} = ctx, as = client(ctx,baseline);
  assert.ok(baseline.wire.create_pool && !baseline.wire.replacement_receipt);
  assert.equal(new Set([alice,bo,cy,ctx.sender,ctx.canisterId].map(p=>p.toText())).size,5);
  const ledgers = await installLedgers(ctx), usd = ledgers[USD];
  for (const l of ledgers) assert.equal(await ctx.call(baseline,'configure',l.asset,l.canisterId.toUint8Array()),0);
  for (const [from,l,amount,key] of [[alice,usd,first,900n],[bo,usd,second,900n],[bo,ledgers[BTC],lot,901n]]) {
    const block = await l.push(from,amount,key);
    await checkReceipt(l,block,{from,to:ctx.canisterId,key,amount});
    assert.equal(await as(from,'claim_push',l.asset,amount,key,block),0);
  }
  assert.equal(await as(alice,'prepare_withdraw',USD,lock-usd.fee,payout,await nowNs(pic)+600_000_000_000n),0);
  const pending = await as(alice,'transfer_status',payout);
  assert.deepEqual([pending.status,pending.attempts,pending.amount+pending.fee],[1,0,lock]);
  assert.equal((await as(alice,'create_pool',990n,'Protected',true)).pool_id,1n);
  const funded = await as(alice,'fund_pool',991n,1n,pool);
  assert.deepEqual([funded.code,funded.cash_after],[0,pool]);
  assert.equal(await as(bo,'order',BTC,500n,1,lot/2n,10n*lot,0,0n),0);
  for (const key of [11n,12n,13n]) assert.equal(await as(alice,...bid(key,key===11n ? 10n : 4n)),0);
  assert.deepEqual({...await as(alice,...legacyFail)},result(6,true));
  assert.deepEqual({...await as(alice,...legacyOk)},result(0,true));
  // Three old tickets are closed. Compaction leaves the live partial bid
  // and successful replacement plus 126 bids in Bo's numeric namespace.
  for (let k=20;k<146;k+=32) {
    const items = Array.from({length:Math.min(32,146-k)},(_,j)=>({
      key:BigInt(k+j),asset:BTC,side:0,amount:lot,price:lot,post_only:false,deadline_ns:0n,
    }));
    assert.deepEqual([...await as(bo,'maker_batch',items)],items.map(()=>0));
  }
  const tickets = new Map((await as(alice,'order_status',[11n,12n,13n,23n])).map(t=>[Number(t.some.order.key),{...t.some.order}]));
  assert.deepEqual([...tickets.values()].map(t=>[t.id,t.status,t.filled,t.held,t.fee]),[
    [2n,1,lot/2n,cost,5_000n],[3n,3,0n,0n,0n],[4n,3,0n,0n,0n],[5n,1,0n,cost,0n],
  ]);
  const others = await as(bo,'order_status',[21n,22n,23n,24n]);
  assert.deepEqual(others.map(t=>[t.some.order.id,t.some.order.held]),[7n,8n,9n,10n].map(id=>[id,lower]));
  const fills = new Map();
  for (const who of [alice,bo]) {
    const rows = await as(who,'my_fills',0n,10);
    assert.deepEqual(rows.map(({fill:f})=>[f.id,f.key,f.amount,f.price,f.fee]),
      [[1n,who===alice ? 11n : 500n,lot/2n,10n*lot,who===alice ? 5_000n : 2_500n]]);
    fills.set(who,rows);
  }
  const s = {ledgers,pending,funded,tickets,others,fills,blocks:await heads(ledgers),
    rev:(await as(alice,'account_snapshot')).revision};
  assert.equal(await as(alice,...bid(14n,1n)),7);
  await audit(ctx,baseline,s);
  await drain(ctx,baseline);
  return s;
}

export async function verify(ctx) {
  const {current,previous,step,state:s,baseline,pic} = ctx;
  const as = client(ctx,current), old = client(ctx,baseline);
  assert.ok(current.wire.replacement_receipt);
  await replay(ctx,s);
  if (step === 1) {
    assert.notEqual(current.wasmSha256,previous.wasmSha256);
    for (const key of [21n,24n]) assert.deepEqual({...await as(alice,'replacement_receipt',key)},empty(key));
    let start = await nowNs(pic);
    await lose(ctx,baseline,won);
    s.won = await readReceipt(ctx,s,won,0,start);
    const t = (await as(alice,'order_status',[24n]))[0].some.order;
    assert.deepEqual([t.id,t.status,t.price,t.held,t.created_ns],[132n,1,6n*lot,6n*lower,s.won.when_ns]);
    s.tickets.set(24,{...t});
    await replay(ctx,s);
    start = await nowNs(pic);
    await lose(ctx,current,failed);
    s.failed = await readReceipt(ctx,s,failed,6,start);
    await replay(ctx,s);
    await drain(ctx,current);
    return 'Changed KEEP kept the legacy refusal unknown and its linked success replayable. Lost replies to a full-book replacement and a partial bid refusal produced one new ticket and two durable receipts.';
  }
  assert.equal(step,2);
  assert.equal(current.wasmSha256,previous.wasmSha256);
  s.returned = await old(alice,'return_pool_cash',992n,1n,pool);
  assert.deepEqual([s.returned.code,s.returned.revision,s.returned.cash_after,s.returned.wallet_after],
    [0,++s.rev,0n,30n*unit-6n*lower]);
  assert.ok(s.returned.wallet_after > 20n*lower);
  await replay(ctx,s);
  assert.equal(await old(alice,...bid(14n,1n)),0);
  s.admitted = true;
  s.rev++;
  const active = (await as(alice,'order_status',[14n]))[0].some.order;
  assert.deepEqual([active.id,active.key,active.held,active.status],[133n,14n,lower,1]);
  s.tickets.set(14,{...active});
  await replay(ctx,s);
  const usd = s.ledgers[USD], before = await usd.balance(alice);
  assert.equal(await old(alice,'execute_transfer',payout),0);
  for (let i=0;i<50;i++) {
    await pic.tick(2);
    s.paid = await as(alice,'transfer_status',payout);
    if (s.paid.status === 4) break;
    assert.equal(s.paid.status,2);
  }
  const block = BigInt(s.blocks[USD].length);
  assert.deepEqual({...s.paid},{...s.pending,status:4,attempts:1,block});
  assert.equal(await usd.balance(alice),before+lock-usd.fee);
  await checkReceipt(usd,block,{from:ctx.canisterId,to:alice,key:payout,amount:lock-usd.fee,created:s.pending.created});
  for (const call of [old,as]) assert.equal(await call(alice,'execute_transfer',payout),0);
  await pic.tick(10);
  const rows = await usd.blocks();
  assert.equal(rows.length,s.blocks[USD].length+1);
  assert.deepEqual(rows.slice(0,-1),s.blocks[USD]);
  s.blocks[USD]=rows;
  s.rev+=2n;
  await replay(ctx,s);
  return 'Repeated KEEP kept both outcomes after returning 15 ckUSDC from the pool. The original busy bid became order 133. Both clients agreed and a single 0.5 ckUSDC payout reconciled on all five ledgers.';
}
