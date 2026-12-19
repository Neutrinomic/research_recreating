// T-03. Only the disposable baseline receives the six named interruptions.
// In every attempt Alice sends public ID 3 for key 41. Her unrelated order
// with key 3 must retain its priority and its own collateral throughout.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const summary = 'Six cancellation traps preserved the live bid, competing key, both wallets, lease and '
  + 'Rechain tip. After KEEP one ID cancellation refunded 50550500 quote atoms. Both key '
  + 'retries and the repeated ID left two fills and all five ledgers unchanged.';
const diagnostics = ['RESOLVED', 'DRAFT', 'WALLET', 'BOOK', 'LISTENER', 'REPLY'];
const observer = identity(86), sentinel = 2n ** 64n - 1n;
const USD = 0, BTC = 1, ID = 3n, KEY = 41n, EPOCH = 1n;
const LOT = 100_000_000n, HALF = LOT / 2n, CASH = 250_000_000n;
const BID = 10n * LOT, ASK = 100n * LOT, CAP = 101n * LOT, MARK = 93n * LOT;
const OTHER = 10_010_000n, REST = 50_550_500n, SECONDS = 1_000_000_000n;
const totals = [CASH, LOT + HALF, 0n, 0n, 0n];
const as = (ctx, image) => (who, ...cmd) => ctx.callAs(who, image, ...cmd);

function withoutClock({now_ns, ...fields}) {
  assert.ok(now_ns > 0n);
  return fields;
}

async function ledgerState(peers) {
  const rows = [];
  for (const p of peers) {
    const a = await p.balance(alice), b = await p.balance(bo), reserve = await p.reserve();
    const supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, totals[p.asset]);
    assert.equal(supply, a + b + reserve);
    rows.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return rows;
}

async function account(call, who, deadline) {
  const head = await call(who, 'account_snapshot');
  const {now, ...wallet} = head.wallet.wallet;
  assert.ok(now > 0n && now < deadline && wallet.member && !wallet.paused);
  assert.ok(head.markets.slice(1).every(m => !m.orders.length && !m.fills.length));
  assert.deepEqual([...head.owner], [...who.toUint8Array()]);
  return {...head, wallet: {...head.wallet, wallet}};
}

async function snapshot(call, peers, closed) {
  const detail = await call(alice, 'stage_detail', KEY), r = detail.receipt;
  assert.deepEqual(await call(alice, 'stage_status', KEY), r);
  assert.deepEqual([r.code, r.asset, r.status, r.key, r.order_id, r.price, r.amount, r.reserved, r.gross, r.fee],
    [0, BTC, 18, KEY, ID, CAP, 2n * LOT, 202_202_000n, 100_000_000n, 100_000n]);
  assert.ok(r.created_ns < r.dispatch_ns && r.dispatch_ns <= r.observed_ns
    && r.observed_ns <= r.applied_ns && r.applied_ns <= r.final_ns && r.final_ns < r.deadline_ns);
  const a = await account(call, alice, r.deadline_ns), b = await account(call, bo, r.deadline_ns);
  const revision = a.revision;
  assert.equal(b.revision, revision);
  const page = withoutClock(await call(alice, 'stage_list', 0n, 32));
  assert.deepEqual([page.code, page.revision, page.next, page.rows], [0, revision, 0n, [detail]]);

  const [other, target] = a.markets[0].orders;
  const [key3, key41] = await call(alice, 'order_status', [ID, KEY]);
  assert.deepEqual(a.markets[0].orders, [key3.some.order, key41.some.order]);
  assert.deepEqual(target, detail.order.some);
  const order = o => [o.id, o.key, o.status, o.price, o.amount, o.held, o.filled, o.gross, o.fee];
  assert.deepEqual(order(other), [1n, ID, 1, BID, LOT, OTHER, 0n, 0n, 0n]);
  assert.deepEqual(order(target), [ID, KEY, closed ? 3 : 1, CAP, 2n * LOT,
    closed ? 0n : REST, LOT + HALF, 150_500_000n, 125_250n]);
  assert.deepEqual([target.remaining, target.created_ns, target.deadline_ns], [HALF, r.final_ns, r.deadline_ns]);
  assert.deepEqual(b.markets[0].orders.map(order), [
    [2n, 11n, 2, ASK, LOT, 0n, LOT, 100_000_000n, 50_000n],
    [4n, 12n, 2, CAP, HALF, 0n, HALF, 50_500_000n, 50_500n],
  ]);
  const sale = b.markets[0].orders[1].created_ns;
  assert.ok(sale > r.final_ns && sale < r.deadline_ns);
  const fill = f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns];
  assert.deepEqual(a.markets[0].fills.map(fill), [
    [1n, KEY, 0, false, LOT, ASK, 100_000_000n, 100_000n, r.final_ns],
    [2n, KEY, 0, true, HALF, CAP, 50_500_000n, 25_250n, sale],
  ]);
  assert.deepEqual(b.markets[0].fills.map(fill), [
    [1n, 11n, 1, true, LOT, ASK, 100_000_000n, 50_000n, r.final_ns],
    [2n, 12n, 1, false, HALF, CAP, 50_500_000n, 50_500n, sale],
  ]);
  const book = withoutClock(await call(cy, 'book', BTC));
  const bids = closed ? [[BID, LOT]] : [[CAP, HALF], [BID, LOT]];
  assert.deepEqual([book.orders, book.fills, book.asks, book.bids.map(x => [x.price, x.amount])],
    [[], [], [], bids]);
  const tape = withoutClock(await call(cy, 'market_data', BTC, 0n, 0n, 16, 60));
  assert.deepEqual([tape.code, tape.high_water, tape.volume_24h], [0, 2n, 150_500_000n]);
  assert.deepEqual(tape.trades.map(f => [f.id, f.amount, f.price, f.at_ns]),
    [[1n, LOT, ASK, r.final_ns], [2n, HALF, CAP, sale]]);
  const lease = withoutClock(await call(alice, 'maker_state'));
  assert.deepEqual([lease.generation, lease.seconds, lease.through, lease.fired_ns], [1n, 60, 4n, 0n]);
  const fees = [];
  for (const p of peers) {
    const i = p.asset, f = await call(alice, 'protocol_fees', i);
    const split = i === USD ? 112_875n : 0n;
    assert.deepEqual([f.code, f.revision, f.vault, f.treasury], [0, revision, split, split]);
    const x = a.wallet.wallet.assets[i], y = b.wallet.wallet.assets[i];
    assert.deepEqual([x.free, x.held, x.locked, y.free, y.held, y.locked], i === USD
      ? [closed ? 89_364_750n : 38_814_250n, closed ? OTHER : OTHER + REST, 0n, 150_399_500n, 0n, 0n]
      : [i === BTC ? LOT + HALF : 0n, 0n, 0n, 0n, 0n, 0n]);
    assert.equal(x.free + x.held + y.free + f.vault + f.treasury, totals[i]);
    fees.push(f);
  }
  return {a, b, revision, r, other, target, book, tape, fees, lease, ledgers: await ledgerState(peers)};
}

async function journal(call, before) {
  // The temporary read binds the raw hard deadline, record count, byte
  // count, permanent ID watermark and both halves of the prior journal tip.
  const tip = await call(observer, 'stage_status', sentinel);
  assert.deepEqual([tip.code, tip.sequence, tip.ordinal, tip.order_id, tip.deadline_ns],
    [200, before.revision, before.revision, 4n, before.r.deadline_ns]);
  assert.ok(tip.key > 0n && (tip.gross !== 0n || tip.fee !== 0n));
  return tip;
}

async function setup(ctx) {
  const {baseline, canisterId, pic} = ctx, call = as(ctx, baseline);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  const reporters = Array.from({length: 9}, (_, i) => identity(20 + i));
  const roles = [ctx.sender, canisterId, alice, bo, cy, ...reporters, observer];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [p, who, amount] of [[usd, alice, CASH], [btc, bo, LOT + HALF]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, key, amount, pull: false});
    assert.equal(await call(who, 'claim_push', p.asset, amount, key, block), 0);
  }
  const funded = await ledgerState(peers);
  assert.equal(await admin('configure_prices', EPOCH, reporters.map(p => p.toUint8Array())), 0);
  let stop = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && stop.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    stop = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);

  const start = (Math.floor(await pic.getTime() / 10_000) + 2) * 10_000;
  await pic.setTime(start);
  const deadline = BigInt(start + 15_000) * 1_000_000n;
  assert.equal(await call(alice, 'cancel_after', 0n, {some: 60}), 0);
  assert.equal(await call(alice, 'order', BTC, ID, 0, LOT, BID, 0, 0n), 0);
  assert.equal(await call(bo, 'order', BTC, 11n, 1, LOT, ASK, 0, 0n), 0);
  assert.equal(await call(alice, 'stage_limit', BTC, KEY, 0, 2n * LOT, CAP, EPOCH, deadline), 0);
  await pic.setTime(start + 1000);
  assert.equal(await admin('begin_prices', BTC, EPOCH, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await call(reporters[i], 'report_price', BTC, EPOCH, 1n, i, MARK), 0);
  }
  assert.equal(await call(cy, 'settle_stages'), 0);
  const first = await call(alice, 'stage_detail', KEY);
  assert.deepEqual([first.order.some.id, first.order.some.held], [ID, 101_101_000n]);
  await pic.setTime(start + 2000);
  assert.equal(await call(bo, 'order', BTC, 12n, 1, HALF, CAP, 0, 0n), 0);
  const before = await snapshot(call, peers, false);
  assert.deepEqual(before.r, first.receipt);
  assert.deepEqual(before.ledgers, funded);
  assert.equal(before.lease.cutoff_ns, before.r.created_ns + 60n * SECONDS);
  return {peers, before, start};
}

export async function seed(ctx) {
  const state = await setup(ctx), call = as(ctx, ctx.baseline);
  const tip = await journal(call, state.before);
  for (const [i, name] of diagnostics.entries()) {
    await ctx.pic.setTime(state.start + (3 + i) * 1000);
    const tag = 'LOCAL_HANDLE_' + name;
    await assert.rejects(call(alice, 'cancel_released', ID), new RegExp(tag));
    assert.deepEqual(await journal(call, state.before), tip, 'journal changed at ' + tag);
    assert.deepEqual(await snapshot(call, state.peers, false), state.before, 'state changed at ' + tag);
  }
  const stop = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

async function recover(ctx, image, {peers, before, start}) {
  const call = as(ctx, image);
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal((await ctx.call(image, 'set_dispatch_paused', false)).paused, false);
  await ctx.pic.setTime(start + 9000);
  assert.equal(await call(bo, 'cancel_released', ID), 8);
  assert.equal(await call(alice, 'cancel_released', 1n), 8);
  assert.deepEqual(await snapshot(call, peers, false), before);
  // Deliberately discard the response. Resolve the committed outcome by
  // owner-keyed receipt and matching ID before exercising any retry.
  await call(alice, 'cancel_released', ID);
  const after = await snapshot(call, peers, true);
  assert.equal(after.revision, before.revision + 1n);
  assert.deepEqual(after.r, before.r);
  assert.deepEqual(after.other, before.other);
  assert.deepEqual(after.tape, before.tape);
  assert.deepEqual(after.ledgers, before.ledgers);
  assert.equal(after.lease.cutoff_ns / SECONDS, BigInt(start / 1000 + 69));
  await ctx.pic.setTime(start + 10_000);
  for (const [method, key] of [['cancel_released', ID], ['cancel_stage', KEY], ['cancel', KEY]]) {
    assert.equal(await call(alice, method, key), 0);
    assert.deepEqual(await snapshot(call, peers, true), after, 'replay changed state at ' + method);
  }
  for (const p of peers) {
    const audit = await ctx.call(image, 'reserve_status', p.asset);
    const total = totals[p.asset];
    assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.revision, audit.actual,
      audit.liabilities, audit.fees, audit.locked, audit.unresolved],
      [true, true, false, after.revision, total, total, p.asset === USD ? 225_750n : 0n, 0n, 0]);
  }
  assert.deepEqual(await ledgerState(peers), before.ledgers);
  const x = before.a.wallet.wallet.assets[USD], y = after.a.wallet.wallet.assets[USD];
  const f = after.fees[USD];
  return {key: Number(after.target.key), id: Number(after.target.id),
    otherId: Number(after.other.id), otherKey: Number(after.other.key),
    heldBefore: Number(x.held), heldAfter: Number(y.held), freeBefore: Number(x.free),
    freeAfter: Number(y.free), returned: Number(y.free - x.free), fills: after.tape.trades.length,
    fees: Number(f.vault + f.treasury), filled: Number(after.target.filled),
    commits: Number(after.revision - before.revision), ledgers: peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx))));
}
