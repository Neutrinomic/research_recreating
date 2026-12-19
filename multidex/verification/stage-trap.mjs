// Local P-03 rollback on one funded staged order. All five update callers
// drive the same FIFO worker. Only the disposable image knows their roles.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const diagnostics = ['RELEASE', 'BOOK', 'RECEIPT', 'LISTENER', 'REPLY'];
const driver = n => identity(80 + n);
const observer = identity(85), sentinel = 2n ** 64n - 1n;
const BTC = 1, USD = 0, EPOCH = 1n, KEY = 317n;
const E8 = 100_000_000n, CASH = 100_000_000n, LOT = 10_000_000n;
const CAP = 102n * E8, MARK = 120n * E8;
const HOLD = 20_420_400n, GROSS = 20_100_000n, TAKER = 20_100n, MAKER = 10_050n;
const asks = [
  {id: 1n, key: 11n, price: 100n * E8, gross: 10_000_000n},
  {id: 2n, key: 12n, price: 101n * E8, gross: 10_100_000n},
];
const request = deadline => ['stage_fok', BTC, KEY, 0, 2n * LOT, CAP, EPOCH, deadline];
const as = (ctx, image) => (who, ...cmd) => ctx.callAs(who, image, ...cmd);
const summary = 'Five staged FOK traps preserved both wallets, the hold, both asks, the receipt and '
  + 'the Rechain tip. After KEEP one decision committed two fills and 30150 fee atoms. '
  + 'All five ledger histories stayed unchanged.';

// Time advances between messages. Strip only query clocks. Keep timestamps
// on every receipt, order, fill, sample and publication for exact comparison.
function withoutClock({now_ns, ...fields}) {
  assert.ok(now_ns > 0n);
  return fields;
}

async function accounting(ctx, image, peers, paid) {
  const call = as(ctx, image), accounts = [], ledgers = [], audits = [];
  const row = await call(alice, 'stage_status', KEY);
  assert.deepEqual([row.code, row.status, row.key, row.asset, row.side, row.sequence, row.ordinal,
    row.epoch, row.amount, row.price, row.reserved],
    [0, paid ? 2 : 1, KEY, BTC, 0, 1n, 1n, EPOCH, 2n * LOT, CAP, HOLD]);
  assert.equal((await call(bo, 'stage_status', KEY)).code, 8);
  const mark = withoutClock(await call(cy, 'market_mark', BTC));
  const sample = await call(cy, 'price_sample', BTC, EPOCH, 1n);
  assert.deepEqual([mark.epoch, mark.published, mark.source, mark.price, mark.accepted, mark.active,
    sample.decision_mask, sample.reason, sample.outcome], [EPOCH, 1n, 1, MARK, 1n, [], 31, 1, 1]);
  assert.ok(row.created_ns < mark.dispatch_ns && mark.dispatch_ns <= mark.observed_ns
    && mark.observed_ns <= mark.applied_ns && mark.applied_ns < row.deadline_ns);
  if (paid) {
    assert.ok(mark.applied_ns <= row.final_ns && row.final_ns < row.deadline_ns);
    assert.deepEqual([row.round, row.source, row.mark, row.dispatch_ns, row.observed_ns, row.applied_ns,
      row.order_id, row.gross, row.fee],
      [1n, 1, MARK, mark.dispatch_ns, mark.observed_ns, mark.applied_ns, 3n, GROSS, TAKER]);
  } else {
    assert.deepEqual([row.round, row.source, row.mark, row.dispatch_ns, row.observed_ns, row.applied_ns,
      row.order_id, row.gross, row.fee, row.final_ns], [0n, 0, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
  }

  for (const who of [alice, bo]) {
    const maker = who === bo, head = await call(who, 'account_snapshot');
    const {now, ...wallet} = head.wallet.wallet;
    assert.ok(now > 0n && wallet.member && !wallet.paused);
    const page = withoutClock(await call(who, 'stage_page', 0n, 32));
    assert.deepEqual([page.code, page.revision, page.next, page.rows],
      [0, head.revision, 0n, maker ? [] : [row]]);
    const expected = maker
      ? [[paid ? GROSS - MAKER : 0n, 0n], [E8 - 2n * LOT, paid ? 0n : 2n * LOT]]
      : [[CASH - (paid ? GROSS + TAKER : HOLD), paid ? 0n : HOLD], [paid ? 2n * LOT : 0n, 0n]];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      peers.map((_, i) => [...(expected[i] ?? [0n, 0n]), 0n]));
    assert.ok(head.markets.slice(1).every(m => !m.orders.length && !m.fills.length));
    const {orders, fills} = head.markets[0];
    assert.deepEqual(fills.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]),
      paid ? asks.map(a => [a.id, maker ? a.key : KEY, Number(maker), maker, LOT,
        a.price, a.gross, a.gross / (maker ? 2000n : 1000n), row.final_ns]) : []);
    if (maker) {
      assert.deepEqual(orders.map(o => [o.id, o.key, o.status, o.price, o.amount, o.held,
        o.remaining, o.filled, o.gross, o.fee]), asks.map(a => [a.id, a.key, paid ? 2 : 1,
        a.price, LOT, paid ? 0n : LOT, paid ? 0n : LOT, paid ? LOT : 0n,
        paid ? a.gross : 0n, paid ? a.gross / 2000n : 0n]));
    } else {
      assert.deepEqual(orders.map(o => [o.id, o.key, o.side, o.kind, o.status, o.amount, o.price,
        o.held, o.filled, o.remaining, o.gross, o.fee, o.created_ns, o.deadline_ns]),
        paid ? [[3n, KEY, 0, 2, 2, 2n * LOT, CAP, 0n, 2n * LOT, 0n, GROSS, TAKER, row.final_ns, row.deadline_ns]] : []);
      const [ticket] = await call(who, 'order_status', [KEY]);
      if (paid) assert.deepEqual(ticket.some.order, orders[0]);
      else assert.equal(ticket, null);
    }
    accounts.push({...head, wallet: {...head.wallet, wallet}, page});
  }
  const revision = accounts[0].revision;
  assert.equal(accounts[1].revision, revision);
  assert.equal((await call(cy, 'maker_state')).through, paid ? 3n : 2n);
  const book = withoutClock(await call(cy, 'book', BTC));
  assert.deepEqual([book.orders, book.fills, book.bids], [[], [], []]);
  assert.deepEqual(book.asks.map(a => [a.price, a.amount]), paid ? [] : asks.map(a => [a.price, LOT]));
  const tape = withoutClock(await call(cy, 'market_data', BTC, 0n, 0n, 16, 60));
  assert.deepEqual([tape.code, tape.high_water, tape.volume_24h], [0, paid ? 2n : 0n, paid ? GROSS : 0n]);
  assert.deepEqual(tape.trades.map(f => [f.id, f.amount, f.price, f.at_ns]),
    paid ? asks.map(a => [a.id, LOT, a.price, row.final_ns]) : []);

  for (const p of peers) {
    const total = [CASH, E8, 0n, 0n, 0n][p.asset];
    // Dispatch pause blocks outbound calls, including reserve_status.
    // Read each independent ledger directly while the hold is parked.
    if (paid) {
      const audit = await ctx.call(image, 'reserve_status', p.asset);
      assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.revision, audit.actual,
        audit.liabilities, audit.fees, audit.locked, audit.unresolved],
        [true, true, false, revision, total, total, p.asset === USD ? TAKER + MAKER : 0n, 0n, 0]);
      audits.push(audit);
    }
    const a = await p.balance(alice), b = await p.balance(bo), reserve = await p.reserve();
    const supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, total);
    assert.equal(supply, a + b + reserve);
    ledgers.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return {accounts, revision, row, book, tape, mark, sample, audits, ledgers};
}

async function journal(call, revision) {
  // The baseline-only observer packs the two 16-byte halves of the real
  // Rechain tip into existing Wire integers. It also checks the stored tail.
  const r = await call(observer, 'stage_status', sentinel);
  assert.deepEqual([r.code, r.status, r.sequence, r.ordinal], [200, 1, revision, revision]);
  assert.ok(r.key > 0n && (r.gross !== 0n || r.fee !== 0n));
  return {records: r.sequence, next: r.ordinal, bytes: r.key, tip: [r.gross, r.fee]};
}

async function setup(ctx) {
  const {baseline, canisterId, pic} = ctx, call = as(ctx, baseline);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [p, who, amount] of [[usd, alice, CASH], [btc, bo, E8]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, key, amount, pull: false});
    assert.equal(await call(who, 'claim_push', p.asset, amount, key, block), 0);
  }
  const funded = await Promise.all(peers.map(p => p.blocks()));
  const reporters = Array.from({length: 9}, (_, i) => identity(20 + i));
  assert.equal(await admin('configure_prices', EPOCH, reporters.map(p => p.toUint8Array())), 0);
  for (const p of peers) {
    const audit = await admin('reserve_status', p.asset);
    const total = [CASH, E8, 0n, 0n, 0n][p.asset];
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees],
      [true, true, total, total, 0n]);
  }
  let stop = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && stop.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    stop = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  for (const a of asks) assert.equal(await call(bo, 'order', BTC, a.key, 1, LOT, a.price, 0, 0n), 0);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  const deadline = BigInt(start + 15_000) * 1_000_000n;
  assert.equal(await call(alice, ...request(deadline)), 0);
  await pic.setTime(start + 1000);
  assert.equal(await admin('begin_prices', BTC, EPOCH, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await call(reporters[i], 'report_price', BTC, EPOCH, 1n, i, MARK), 0);
  }
  const before = await accounting(ctx, baseline, peers, false);
  assert.equal(before.row.deadline_ns, deadline);
  assert.deepEqual(before.ledgers.map(l => l.blocks), funded);
  return {peers, before, deadline};
}

export async function seed(ctx) {
  const state = await setup(ctx), call = as(ctx, ctx.baseline);
  const tip = await journal(call, state.before.revision);
  for (const [i, name] of diagnostics.entries()) {
    const tag = 'LOCAL_STAGE_' + name;
    await assert.rejects(call(driver(i), 'settle_stages'), new RegExp(tag));
    assert.deepEqual(await journal(call, state.before.revision), tip, 'journal changed at ' + tag);
    assert.deepEqual(await accounting(ctx, ctx.baseline, state.peers, false), state.before,
      'accounting changed at ' + tag);
  }
  const stop = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

async function recover(ctx, image, {peers, before, deadline}) {
  const call = as(ctx, image);
  // KEEP can resume Reactor before the first explicit turn. Either path
  // must use exactly one economic record for both fills and the receipt.
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal(await call(driver(4), 'settle_stages'), 0);
  assert.equal((await ctx.call(image, 'set_dispatch_paused', false)).paused, false);
  const after = await accounting(ctx, image, peers, true);
  assert.equal(after.revision, before.revision + 1n);
  assert.deepEqual(after.ledgers, before.ledgers);
  assert.deepEqual(after.mark, before.mark);
  assert.deepEqual(after.sample, before.sample);
  const r = after.row, h = before.row;
  assert.deepEqual({...r}, {...h, status: 2, final_ns: r.final_ns, order_id: 3n,
    source: 1, round: 1n, mark: MARK, dispatch_ns: before.mark.dispatch_ns,
    observed_ns: before.mark.observed_ns, applied_ns: before.mark.applied_ns, gross: GROSS, fee: TAKER});
  assert.equal(await call(alice, ...request(deadline)), 0);
  assert.equal(await call(alice, ...request(deadline - 1n)), 10);
  assert.equal(await call(alice, 'cancel_stage', KEY), 13);
  for (const i of diagnostics.keys()) assert.equal(await call(driver(i), 'settle_stages'), 0);
  assert.deepEqual(await accounting(ctx, image, peers, true), after);
  const free = a => a.accounts[0].wallet.wallet.assets[USD].free;
  return {key: Number(r.key), reserved: Number(r.reserved), orderId: Number(r.order_id),
    gross: Number(r.gross), takerFee: Number(r.fee), makerFee: Number(after.audits[USD].fees - r.fee),
    refunded: Number(free(after) - free(before)), fills: after.tape.trades.length,
    decisions: Number(after.revision - before.revision), ledgers: peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx))));
}
