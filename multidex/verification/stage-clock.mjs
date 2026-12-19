// P-03. Stage on the installed exchange against funded, resting liquidity.
// Pause SDK dispatch to control settlement. All times come from IC turns.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, ICP = 3, EPOCH = 1n, SECOND = 1_000_000_000n;
const BUY = 0, SELL = 1, HELD = 1, FILLED = 2, EXPIRED = 5;
const PRIMARY = 1, FALLBACK = 2, PENDING = 3, WEAK = 4, STALE = 5;
const E8 = 100_000_000n, PAR = 100n * E8, MARK = 120n * E8;
const LOT = E8 / 10n, GROSS = 10_000_000n, MAKER = 5_000n, TAKER = 10_000n;
const CASH = 100_000_000n, BUY_HOLD = 10_110_100n;
const limit = side => (side === BUY ? 101n : 99n) * E8;
const begin = (round, asset = BTC) => ['begin_prices', asset, EPOCH, round];
const stage = (key, side, deadline) => ['stage_fok', BTC, key, side, LOT, limit(side), EPOCH, deadline];
const publication = m => [m.published, m.source, m.price, m.dispatch_ns, m.observed_ns, m.applied_ns];

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const as = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const command = async (who, cmd, code = 0) => assert.equal(await as(who, ...cmd), code, cmd.join(' '));
  const publishers = Array.from({length: 9}, (_, i) => identity(20 + i));
  const roles = [...publishers, sender, canisterId, alice, bo, cy];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [p, who, amount] of [[usd, alice, CASH], [usd, bo, CASH], [btc, bo, E8]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, key, amount, pull: false});
    await command(who, ['claim_push', p.asset, amount, key, block]);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await histories();
  assert.equal(await admin('configure_prices', EPOCH, publishers.map(p => p.toUint8Array())), 0);
  async function pauseDispatch() {
    let pause = await admin('set_dispatch_paused', true);
    for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
      await pic.tick(2);
      pause = await admin('set_dispatch_paused', true);
    }
    assert.deepEqual([pause.paused, pause.pending_call_callbacks, pause.pending_timer_callbacks], [true, 0n, 0]);
  }
  await pauseDispatch();

  // Calibrate a whole-second base with one spare tick for either side of
  // equality. Each ticket's dispatch, creation and final time are checked.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  async function at(sec, offset = 0) {
    await pic.setTime(start + sec * 1000);
    if (offset >= 0) await pic.tick(1 + offset);
  }
  const snapshot = who => as(who, 'account_snapshot');
  const status = key => as(alice, 'stage_status', key);
  const settle = () => command(cy, ['settle_stages']);
  const mark = (asset = BTC) => as(cy, 'market_mark', asset);
  const sample = (round, asset = BTC) => as(cy, 'price_sample', asset, EPOCH, round);
  const report = (round, slot, price, asset = BTC) =>
    command(publishers[slot], ['report_price', asset, EPOCH, round, slot, price]);
  async function quorum(round, from = 0, price = MARK, outcome = PRIMARY, asset = BTC) {
    for (let i = from; i < 5; ++i) await report(round, i, price, asset);
    const s = await sample(round, asset);
    assert.deepEqual([s.code, s.reason, s.outcome, s.sealed.price, s.sealed.quality],
      [0, 1, outcome, price, true]);
    return s;
  }
  async function anchor(sequence) {
    await command(publishers[8], ['report_anchor', BTC, EPOCH, sequence, MARK, 8, 0n]);
    const m = await mark();
    assert.deepEqual([m.sequence, m.anchor], [sequence, MARK]);
    return m.anchor_ns;
  }
  async function fallback(round, observed) {
    for (let i = 0; i < 8; ++i) await report(round, i, 0n);
    const s = await sample(round);
    assert.deepEqual([s.reason, s.outcome, s.candidate_ns, s.sealed.quality], [2, FALLBACK, observed, false]);
    assert.deepEqual(publication(await mark()), [round, FALLBACK, MARK, s.dispatch_ns, observed, s.closed_ns]);
    return s;
  }
  await at(0);
  await command(bo, ['order', BTC, 1n, SELL, E8, PAR, 0, 0n]);
  const first = await snapshot(bo);
  const origin = first.markets[0].orders[0].created_ns;
  const time = sec => origin + BigInt(sec) * SECOND;
  let revision = first.revision, bidding = false;
  const receipts = [], trades = [];
  const fees = () => BigInt(trades.length) * (MAKER + TAKER);

  // The maker's execution price is 100 even though the USD indication is
  // 120. Recompute the cash, token, fee and public tape paths independently.
  async function check(held = null) {
    const buys = BigInt(trades.filter(t => t.side === BUY).length);
    const sales = BigInt(trades.length) - buys;
    const acquired = (buys - sales) * LOT;
    const cost = buys * (GROSS + TAKER) - sales * (GROSS - TAKER);
    const quoteHold = held?.side === BUY ? BUY_HOLD : 0n;
    const tokenHold = held?.side === SELL ? LOT : 0n;
    const ask = bidding ? 0n : E8 - acquired;
    const bid = bidding && !sales ? GROSS + TAKER : 0n;
    const expected = [
      [[CASH - cost - quoteHold, quoteHold], [acquired - tokenHold, tokenHold]],
      [[CASH + cost - fees() - bid, bid], [E8 - acquired - ask, ask]],
    ];
    for (const [i, owner] of [alice, bo].entries()) {
      const {revision: seen, wallet, markets} = await snapshot(owner);
      assert.equal(seen, revision);
      assert.deepEqual(wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
        peers.map((_, k) => [...(expected[i][k] ?? [0n, 0n]), 0n]));
      assert.ok(markets.slice(1).every(m => !m.orders.length && !m.fills.length));
      const {orders, fills} = markets[0];
      assert.equal(orders.length, i ? 1 + Number(bidding) : trades.length);
      assert.deepEqual(fills.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]),
        trades.map((t, j) => [BigInt(j + 1), i ? (t.side === BUY ? 1n : 2n) : t.key,
          i ? 1 - t.side : t.side, !!i, LOT, PAR, GROSS, i ? MAKER : TAKER, t.final_ns]));
      if (!i) {
        assert.deepEqual(orders.map(o => [o.id, o.key, o.side, o.kind, o.status, o.price, o.amount, o.filled,
          o.remaining, o.held, o.gross, o.fee, o.created_ns, o.deadline_ns]), trades.map(t => [t.order_id, t.key,
          t.side, 2, FILLED, limit(t.side), LOT, LOT, 0n, 0n, GROSS, TAKER, t.final_ns, t.deadline_ns]));
      } else {
        const [a, b] = orders;
        assert.deepEqual([a.id, a.key, a.status, a.filled, a.held, a.gross, a.fee],
          [1n, 1n, bidding ? 3 : 1, buys * LOT, ask, buys * GROSS, buys * MAKER]);
        if (bidding) assert.deepEqual([b.id, b.key, b.status, b.filled, b.held, b.gross, b.fee],
          [5n, 2n, sales ? FILLED : 1, sales * LOT, bid, sales * GROSS, sales * MAKER]);
      }
    }
    const book = await as(cy, 'book', BTC);
    assert.deepEqual([book.orders, book.fills], [[], []]);
    assert.deepEqual(book.asks.map(a => [a.price, a.amount]), ask ? [[PAR, ask]] : []);
    assert.deepEqual(book.bids.map(b => [b.price, b.amount]), bid ? [[PAR, LOT]] : []);
    const tape = await as(cy, 'market_data', BTC, 0n, 0n, 16, 60);
    assert.deepEqual([tape.code, tape.high_water, tape.has_more, tape.volume_24h],
      [0, BigInt(trades.length), false, BigInt(trades.length) * GROSS]);
    assert.deepEqual(tape.trades.map(t => [t.id, t.at_ns, t.amount, t.price]),
      trades.map((t, j) => [BigInt(j + 1), t.final_ns, LOT, PAR]));
    const page = await as(alice, 'stage_page', 0n, 32);
    assert.deepEqual([page.code, page.revision, page.next, page.rows],
      [0, revision, 0n, [...(held ? [held] : []), ...[...receipts].reverse()]]);
  }
  async function audit(resume = false) {
    // The audit itself must dispatch a balance read to each ledger. Only
    // run this between timing probes, with no executable stage or due alarm.
    assert.equal((await admin('set_dispatch_paused', false)).paused, false);
    for (const p of peers) {
      const k = p.asset, total = [2n * CASH, E8, 0n, 0n, 0n][k];
      const r = await admin('reserve_status', k);
      assert.deepEqual([r.valid, r.exact, r.revision, r.actual, r.liabilities, r.fees, r.locked, r.unresolved],
        [true, true, revision, total, total, k === 0 ? fees() : 0n, 0n, 0]);
      const external = [await p.balance(alice), await p.balance(bo)];
      const afterDeposit = amount => amount ? p.initial - amount - p.fee : p.initial;
      assert.deepEqual(external, [afterDeposit(k === 0 ? CASH : 0n), afterDeposit([CASH, E8][k])]);
      assert.equal(await p.reserve(), total);
      assert.equal(await p.actor.icrc1_total_supply(), total + external[0] + external[1]);
    }
    assert.deepEqual(await histories(), initial);
    if (!resume) await pauseDispatch();
  }

  async function submit(who, [name, ...args]) {
    const wire = baseline.wire[name];
    const ticket = await pic.client.submitCall({canisterId, sender: who,
      method: wire.methodName, payload: wire.encodeRequest(args)});
    return async () => wire.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  }
  async function park(key, side, sec, simultaneous = null) {
    const created = time(sec), deadline = created + 15n * SECOND;
    const cmd = stage(key, side, deadline);
    if (simultaneous) {
      // Independent senders, both messages submitted before the first tick.
      // Neither ordering within this block can make the dispatch newer.
      const a = await submit(alice, cmd), b = await submit(sender, begin(simultaneous));
      await pic.tick(1);
      assert.deepEqual([await a(), await b()], [0, 0]);
    } else await command(alice, cmd);
    ++revision;
    const h = await status(key), ordinal = BigInt(receipts.length + 1);
    assert.deepEqual([h.code, h.status, h.key, h.ordinal, h.sequence, h.asset, h.side, h.amount,
      h.price, h.epoch, h.created_ns, h.deadline_ns, h.reserved],
      [0, HELD, key, ordinal, ordinal, BTC, side, LOT, limit(side), EPOCH, created, deadline,
        side === BUY ? BUY_HOLD : LOT]);
    assert.deepEqual([h.order_id, h.final_ns, h.gross, h.fee, h.source, h.mark, h.round,
      h.dispatch_ns, h.observed_ns, h.applied_ns], [0n, 0n, 0n, 0n, 0, 0n, 0n, 0n, 0n, 0n]);
    assert.equal((await as(bo, 'stage_status', key)).code, 8);
    await check(h);
    return h;
  }
  async function wait(h) {
    await settle();
    assert.deepEqual(await status(h.key), h);
    await check(h);
  }
  async function resolve(h, sec, offset, decision) {
    await at(sec, offset);
    await settle();
    ++revision;
    const row = await status(h.key), final_ns = time(sec) + BigInt(offset);
    if (decision) {
      const {round, outcome: source, dispatch_ns, candidate_ns: observed_ns, closed_ns: applied_ns} = decision;
      assert.ok(h.created_ns < dispatch_ns && dispatch_ns <= applied_ns && applied_ns <= final_ns);
      assert.ok(final_ns < h.deadline_ns && observed_ns <= applied_ns);
      assert.deepEqual(publication(await mark()), [round, source, MARK, dispatch_ns, observed_ns, applied_ns]);
      const order_id = BigInt(trades.length + (bidding ? 3 : 2));
      assert.deepEqual({...row}, {...h, status: FILLED, final_ns, order_id, source, round,
        mark: MARK, dispatch_ns, observed_ns, applied_ns, gross: GROSS, fee: TAKER});
      trades.push(row);
    } else {
      assert.ok(final_ns >= h.deadline_ns);
      assert.deepEqual({...row}, {...h, status: EXPIRED, final_ns});
    }
    receipts.push(row);
    await check();
    await command(alice, stage(h.key, h.side, h.deadline_ns));
    await command(alice, stage(h.key, h.side, h.deadline_ns - 1n), 10);
    await command(alice, ['cancel_stage', h.key], decision ? 13 : 0);
    await settle();
    assert.deepEqual(await status(h.key), row);
    await check();
    await audit();
    return row;
  }
  await check();
  await audit();

  // A dispatch one tick before submission closes after it. Neither this
  // publication nor another market, pending jump or stale observation pays.
  await at(2, -1);
  assert.equal(await admin(...begin(1n)), 0);
  const one = await park(101n, BUY, 2);
  await at(3);
  const prior = await quorum(1n);
  assert.equal(prior.dispatch_ns, one.created_ns - 1n);
  assert.ok(prior.observed_ns > one.created_ns && prior.closed_ns > one.created_ns);
  const standing = publication(await mark());
  assert.equal(standing[0], 1n);
  await command(alice, stage(one.key, one.side, one.deadline_ns));
  await wait(one);
  await audit();
  assert.equal(await admin(...begin(1n, ICP)), 0);
  await quorum(1n, 0, MARK, PRIMARY, ICP);
  await wait(one);
  await at(4);
  assert.equal(await admin(...begin(2n)), 0);
  await at(5);
  assert.equal(await admin(...begin(3n)), 0);
  await report(3n, 0, MARK);
  await at(6);
  const pending = await quorum(2n, 0, 126n * E8, PENDING);
  await wait(one);
  await at(7);
  const stale = await quorum(3n, 1, MARK, STALE);
  assert.ok(stale.dispatch_ns > pending.dispatch_ns && stale.observed_ns < pending.observed_ns);
  assert.deepEqual(publication(await mark()), standing);
  await wait(one);

  // Late diagnostic quality after the timeout cannot authorize a trade.
  await at(8);
  assert.equal(await admin(...begin(4n)), 0);
  for (const slot of [0, 1]) await report(4n, slot, MARK);
  await at(16);
  await command(cy, ['finish_prices', BTC, EPOCH, 4n]);
  const weak = await sample(4n);
  assert.deepEqual([weak.reason, weak.outcome, weak.sealed.quality], [3, WEAK, false]);
  await report(4n, 2, MARK);
  const late = await sample(4n);
  assert.deepEqual([late.decision_mask, late.mask, late.sealed, late.outcome, late.current.quality],
    [3, 7, weak.sealed, WEAK, true]);
  assert.ok(late.arrivals[2] > weak.closed_ns);
  assert.deepEqual(publication(await mark()), standing);
  await wait(one);
  assert.equal(await admin(...begin(5n)), 0);
  const accepted = await quorum(5n);
  await check(one);
  const lastTick = await resolve(one, 17, -1, accepted);

  // Same-block equality still waits. A later dispatch seals at timeout
  // with three valid samples. Only the subsequent settlement turn trades.
  await at(20);
  const two = await park(102n, BUY, 20, 6n);
  await at(21);
  const equal = await quorum(6n);
  assert.equal(equal.dispatch_ns, two.created_ns);
  assert.equal((await mark()).published, 6n);
  await wait(two);
  await at(22);
  assert.equal(await admin(...begin(7n)), 0);
  for (const slot of [0, 1, 2]) await report(7n, slot, MARK);
  await at(30);
  await command(cy, ['finish_prices', BTC, EPOCH, 7n]);
  const timeout = await sample(7n);
  assert.deepEqual([timeout.reason, timeout.outcome, timeout.closed_ns - timeout.dispatch_ns],
    [3, PRIMARY, 8n * SECOND]);
  await check(two);
  await resolve(two, 31, 0, timeout);

  // Both anchors predate submission. A post-submission dispatch can use
  // the first at exactly 180s. The second ages out while waiting to run.
  await at(40);
  const a = await anchor(1n);
  await at(214);
  const three = await park(103n, BUY, 214);
  assert.equal(await admin(...begin(8n)), 0);
  await at(215);
  const fresh = await fallback(8n, a);
  assert.ok(a < three.created_ns);
  assert.equal(fresh.dispatch_ns, three.created_ns + 1n);
  const older = await resolve(three, 220, 0, fresh);
  await at(230);
  const b = await anchor(2n);
  await at(404);
  const four = await park(104n, BUY, 404);
  await at(405);
  assert.equal(await admin(...begin(9n)), 0);
  await at(406);
  const aged = await fallback(9n, b);
  assert.ok(b < four.created_ns && aged.closed_ns - b < 180n * SECOND);
  await at(410, 1);
  await wait(four);
  const fallbackAgesNs = [older.final_ns - older.observed_ns, (await mark()).now_ns - b];
  assert.deepEqual(fallbackAgesNs, [180n * SECOND, 180n * SECOND + 1n]);

  // Current primary evidence and ample depth are both present. Settlement
  // at or after the hard deadline must refund without assigning an ID.
  await at(411);
  assert.equal(await admin(...begin(10n)), 0);
  await quorum(10n);
  assert.equal((await mark()).published, 10n);
  const atDeadline = await resolve(four, 419, 0, null);
  await at(425);
  const five = await park(105n, BUY, 425);
  await at(426);
  assert.equal(await admin(...begin(11n)), 0);
  await quorum(11n);
  assert.equal((await mark()).published, 11n);
  const afterDeadline = await resolve(five, 440, 1, null);
  await at(441);
  await command(alice, stage(106n, SELL, time(441)), 12);
  await at(442);
  await command(alice, stage(106n, SELL, time(457) + 1n), 12);
  assert.equal((await status(106n)).code, 8);
  await check();

  // Trade back one acquired lot. The maker's bid releases its excess fee
  // hold, while the seller only reserved base and pays from gross proceeds.
  await command(bo, ['cancel', 1n]);
  await command(bo, ['order', BTC, 2n, BUY, LOT, PAR, 0, 0n]);
  revision += 2n;
  bidding = true;
  await at(450);
  const six = await park(106n, SELL, 450);
  await audit();
  await at(451);
  assert.equal(await admin(...begin(12n)), 0);
  const sale = await quorum(12n);
  await resolve(six, 452, 0, sale);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  await at(470);
  await pic.tick(12);
  await settle();
  await check();
  await audit(true);
  const dispatchOffsetsNs = [prior.dispatch_ns - one.created_ns, equal.dispatch_ns - two.created_ns,
    fresh.dispatch_ns - three.created_ns].map(Number);
  const deadlineOffsetsNs = [lastTick, atDeadline, afterDeadline].map(t => Number(t.final_ns - t.deadline_ns));
  assert.deepEqual(dispatchOffsetsNs, [-1, 0, 1]);
  assert.deepEqual(deadlineOffsetsNs, [-1, 0, 1]);
  const count = (source, side) => trades.filter(t => t.source === source && t.side === side).length;
  const result = {journey: 'P-03', dispatchOffsetsNs, staleRound: Number(stale.round),
    lateDiagnostic: late.current.quality, fallbackAgesNs: fallbackAgesNs.map(String), deadlineOffsetsNs,
    primaryBuys: count(PRIMARY, BUY), primarySells: count(PRIMARY, SELL), fallbackBuys: count(FALLBACK, BUY),
    expired: receipts.filter(t => t.status === EXPIRED).length, feeAtoms: String(fees()),
    unchangedLedgers: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
