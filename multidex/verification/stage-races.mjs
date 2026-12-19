// Installed T-06 and J-13. Pause automatic delivery to choose which
// independent ingress commits first. All customer claims come from ICRC.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, ICP = 3, BUY = 0, SELL = 1, PRIMARY = 1, FALLBACK = 2;
const E8 = 100_000_000n, S = 1_000_000_000n, LOT = E8 / 10n;
const ASK = 100n * E8, CAP = 101n * E8, BID = 90n * E8, MARK = 95n * E8;
const HOLD = 10_110_100n, GROSS = 10_000_000n, MAKER = 5_000n, TAKER = 10_000n;
const CASH = 100_000_000n, STANDBY = 800_800n, BOTH_BIDS = 18_018_000n;
const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));

export async function seed(ctx) {
  const {baseline, pic, canisterId, sender} = ctx;
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const command = async (who, cmd, code = 0) =>
    assert.equal(await call(who, ...cmd), code, cmd.join(' '));
  const settle = () => command(cy, ['settle_stages']);
  const status = key => call(alice, 'stage_status', key);
  const mark = () => call(cy, 'market_mark', BTC);
  const head = who => call(who, 'account_snapshot');
  const tickets = keys => call(alice, 'order_status', keys);
  const ledgers = await installLedgers(ctx), [usd, btc, , icp] = ledgers;
  for (const p of ledgers) await command(sender, ['configure', p.asset, p.canisterId.toUint8Array()]);
  for (const from of [alice, bo]) for (const p of [usd, btc, icp]) {
    const key = 900n + BigInt(p.asset), amount = p === usd ? CASH : E8;
    const block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    await command(from, ['claim_push', p.asset, amount, key, block]);
  }
  const history = await Promise.all(ledgers.map(p => p.blocks()));
  await command(sender, ['configure_prices', 1n, publishers.map(p => p.toUint8Array())]);
  const pause = await ctx.call(baseline, 'set_dispatch_paused', true);
  assert.equal(pause.paused, true);

  // Calibrate an actual creation timestamp. The preceding tick leaves room
  // for two separate messages exactly one nanosecond apart at a boundary.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  async function at(sec, offset = 0) {
    await pic.setTime(start + sec * 1000);
    if (offset >= 0) await pic.tick(1 + offset);
  }
  await at(0);
  await command(alice, ['order', BTC, 11n, BUY, LOT / 10n, 80n * E8, 0, 0n]);
  const original = (await tickets([11n]))[0].some.order;
  const time = sec => original.created_ns + BigInt(sec) * S;
  for (const asset of [BTC, ICP]) {
    await command(bo, ['order', asset, BigInt(asset + 20), SELL, E8, ASK, 0, 0n]);
    await command(bo, ['order', asset, BigInt(asset + 30), BUY, LOT, BID, 0, 0n]);
  }
  let revision = (await head(alice)).revision;
  let sequence = 0n, routeBarriers = 0, replacementBarriers = 0;
  const rows = [], fills = [];
  async function check(held = false) {
    const n = BigInt(fills.length), hold = held ? HOLD : 0n;
    const balances = [
      [[CASH - n * (GROSS + TAKER) - STANDBY - hold, STANDBY + hold], [E8 + n * LOT, 0n], [E8, 0n]],
      [[CASH + n * (GROSS - MAKER) - BOTH_BIDS, BOTH_BIDS], [0n, E8 - n * LOT], [0n, E8]],
    ];
    for (const [i, owner] of [alice, bo].entries()) {
      const a = await head(owner);
      assert.equal(a.revision, revision);
      const [quote, coin, other] = balances[i];
      assert.deepEqual(a.wallet.wallet.assets.map(w => [w.free, w.held, w.locked]),
        [quote, coin, [0n, 0n], other, [0n, 0n]].map(pair => [...pair, 0n]));
      assert.deepEqual(a.markets.flatMap(m => m.fills).map(f =>
        [f.id, f.key, f.price, f.amount, f.gross, f.fee, f.at_ns]), fills.map((r, j) =>
        [BigInt(j + 1), i ? 21n : r.key, ASK, LOT, GROSS, i ? MAKER : TAKER, r.final_ns]));
      assert.equal(a.markets.flatMap(m => m.orders).length, i ? 4 : 1 + fills.length);
    }
    assert.deepEqual((await tickets([11n]))[0].some.order, original);
    const book = await call(cy, 'book', BTC);
    assert.deepEqual(book.asks.map(a => [a.price, a.amount]), [[ASK, E8 - n * LOT]]);
    assert.equal((await call(alice, 'maker_state')).through, 5n + n);
  }
  async function park(sec, duration) {
    await at(sec);
    const round = BigInt(rows.length + 1), key = 100n + round;
    const cmd = ['stage_fok', BTC, key, BUY, LOT, CAP, 1n, time(sec + duration)];
    await command(alice, cmd);
    ++revision;
    const row = await status(key);
    assert.deepEqual([row.status, row.reserved, row.sequence, row.created_ns, row.deadline_ns, row.order_id],
      [1, HOLD, round, time(sec), time(sec + duration), 0n]);
    await check(true);
    return {row, cmd, round, key, sec};
  }
  async function dispatch(t, age) {
    await at(t.sec + age);
    await command(sender, ['begin_prices', BTC, 1n, t.round]);
    const sample = await call(cy, 'price_sample', BTC, 1n, t.round);
    assert.equal(sample.dispatch_ns, time(t.sec + age));
    assert.ok(sample.dispatch_ns > t.row.created_ns);
  }
  async function publish(t, source) {
    if (source === FALLBACK) {
      await command(publishers[8], ['report_anchor', BTC, 1n, ++sequence, MARK, 8, 0n]);
    }
    for (let i = 0; i < (source === PRIMARY ? 5 : 8); ++i) {
      await command(publishers[i], ['report_price', BTC, 1n, t.round, i, source === PRIMARY ? MARK : 0n]);
    }
    const m = await mark();
    assert.deepEqual([m.published, m.source, m.price, m.active], [t.round, source, MARK, []]);
    return m;
  }
  async function finish(t, statusCode, final_ns, m) {
    ++revision;
    const row = await status(t.key);
    const expected = {...t.row, status: statusCode, final_ns};
    if (statusCode === 2) {
      assert.ok(t.row.created_ns < m.dispatch_ns && m.dispatch_ns <= m.applied_ns &&
        m.applied_ns <= final_ns && final_ns < t.row.deadline_ns);
      Object.assign(expected, {order_id: 6n + BigInt(fills.length), gross: GROSS, fee: TAKER,
        round: t.round, source: m.source, mark: MARK, dispatch_ns: m.dispatch_ns,
        observed_ns: m.observed_ns, applied_ns: m.applied_ns});
      fills.push(row);
    } else assert.deepEqual(await tickets([t.key]), [null]);
    assert.deepEqual({...row}, expected);
    rows.push(row);
    await check();
    await command(alice, t.cmd);
    for (const method of ['cancel_stage', 'cancel']) {
      await command(alice, [method, t.key], statusCode === 2 ? 13 : 0);
    }
    await settle();
    assert.deepEqual(await status(t.key), row);
    await check();
  }
  async function quotes(t, busy) {
    // Both quote requests remain valid throughout the five-second case.
    // Vary which leg touches the waiting market for a paired preview.
    const until = time(t.sec + 10);
    const direct = await call(alice, 'direct_quote', BTC, BUY, false, HOLD, CAP, 1n, until);
    const free = CASH - STANDBY - BigInt(fills.length) * (GROSS + TAKER);
    assert.equal(direct.code, busy ? 7 : 0);
    if (!busy) assert.equal(direct.free_input, free);
    for (const [from, to] of [[BTC, ICP], [ICP, BTC]]) {
      const pair = await call(alice, 'partial_quote', from, to, LOT, BID, CAP, 1n, LOT / 2n, until);
      assert.equal(pair.code, busy ? 7 : 0);
      if (!busy) assert.equal(pair.free_quote, free);
    }
  }
  async function barriers(t) {
    await quotes(t, true);
    // Both sides have real depth and the customer owns both source assets.
    // The waiting market is first and then second in each type of route.
    for (const method of ['cross_swap', 'partial_swap']) {
      for (const [from, to] of [[BTC, ICP], [ICP, BTC]]) {
        const key = 200n + 2n * BigInt(routeBarriers);
        const terms = method === 'cross_swap' ? [LOT / 2n, CAP] : [CAP, 1n, LOT / 2n];
        await command(alice, [method, from, to, key, key + 1n, LOT, BID, ...terms, t.row.deadline_ns], 7);
        assert.deepEqual(await tickets([key, key + 1n]), [null, null]);
        assert.equal((await call(alice, 'partial_status', key)).code, 8);
        ++routeBarriers;
      }
    }
    const change = await call(alice, 'replace_order', 11n, 300n, LOT, CAP, 0n);
    assert.deepEqual({...change}, {code: 7, cancelled: false, placed: false});
    // The barrier covers new placements even when the quote cannot cross.
    const away = {asset: BTC, key: 301n, side: BUY, amount: LOT, price: 70n * E8,
      post_only: true, deadline_ns: 0n};
    assert.deepEqual([...await call(alice, 'maker_batch', [away])], [7]);
    assert.deepEqual(await tickets([300n, 301n]), [null, null]);
    ++replacementBarriers;
    assert.deepEqual(await status(t.key), t.row);
    await check(true);
  }

  // The fetch is one second old at the hard limit. Both methods must
  // refuse at 15s - 1ns and return the single safety refund at equality.
  const cancels = ['cancel_stage', 'cancel'];
  for (const method of cancels) {
    const t = await park(20 * (rows.length + 1), 15);
    await dispatch(t, 14);
    await at(t.sec + 15, -1);
    await command(alice, [method, t.key], 14);
    const live = await mark();
    assert.deepEqual([live.now_ns, live.active], [t.row.deadline_ns - 1n, [t.round]]);
    assert.deepEqual(await status(t.key), t.row);
    await command(alice, [method, t.key]);
    assert.deepEqual((await mark()).active, [t.round]);
    await publish(t, PRIMARY);
    await finish(t, 5, t.row.deadline_ns);
  }

  // An accepted publication and an executable ask exist in both schedules.
  // Only the first committing update can change the customer's reservation.
  const orders = ['cancel-first', 'settle-first'];
  for (const order of orders) {
    const t = await park(20 * (rows.length + 1), 15);
    await dispatch(t, 1);
    const m = await publish(t, PRIMARY);
    if (order === 'cancel-first') await barriers(t);
    await at(t.sec + 3, 1);
    const cancelled = order === 'cancel-first';
    const cancel = () => command(alice, ['cancel_stage', t.key], cancelled ? 0 : 13);
    await (cancelled ? cancel() : settle());
    const won = await status(t.key);
    await (cancelled ? settle() : cancel());
    assert.deepEqual(await status(t.key), won);
    await finish(t, cancelled ? 4 : 2, time(t.sec + 3) + 1n, m);
  }

  // J-13. Submit at zero, dispatch at one, refuse at three, and compare
  // matching at four with matching at five and delayed cleanup at nine.
  let fiveSecondCases = 0, delayed = 0;
  for (const source of [PRIMARY, FALLBACK]) for (const age of [4, 5, 9]) {
    const t = await park(20 * (rows.length + 1), 5);
    await dispatch(t, 1);
    await at(t.sec + 3);
    await command(alice, ['cancel_stage', t.key], 14);
    assert.equal((await mark()).now_ns, time(t.sec + 3));
    assert.deepEqual(await status(t.key), t.row);
    const m = await publish(t, source);
    assert.ok(m.applied_ns < time(t.sec + 4));
    if (age !== 4) {
      await at(t.sec + 4, 1);
      assert.equal((await mark()).now_ns, time(t.sec + 4));
      await check(true);
    }
    if (age === 9) {
      await at(t.sec + 5, 1);
      assert.equal((await mark()).now_ns, t.row.deadline_ns);
      assert.deepEqual(await status(t.key), t.row);
      await check(true);
      // The quotes project a due refund, but the committed wallet and
      // receipt must still show the hold until an update releases it.
      await quotes(t, false);
      assert.deepEqual(await status(t.key), t.row);
      await check(true);
      ++delayed;
    }
    await at(t.sec + age);
    await settle();
    await finish(t, age === 4 ? 2 : 5, time(t.sec + age), m);
    ++fiveSecondCases;
  }
  const page = await call(alice, 'stage_page', 0n, 32);
  assert.deepEqual([page.revision, page.rows], [revision, [...rows].reverse()]);
  // The controller audit dispatches a real balance read to each ledger.
  assert.equal((await ctx.call(baseline, 'set_dispatch_paused', false)).paused, false);
  for (const p of ledgers) {
    const total = [usd, btc, icp].includes(p) ? 2n * E8 : 0n;
    const audit = await ctx.call(baseline, 'reserve_status', p.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.revision, audit.actual, audit.liabilities, audit.fees],
      [true, true, revision, total, total, p === usd ? BigInt(fills.length) * (MAKER + TAKER) : 0n]);
    assert.equal(await p.reserve(), total);
    assert.deepEqual(await p.blocks(), history[p.asset]);
  }
  const result = {staged: rows.length, deadlineCancels: cancels.length, serialOrders: orders.length,
    fiveSecondCases, delayed, routeBarriers, replacementBarriers, filled: fills.length,
    cancelled: rows.filter(r => r.status === 4).length, expired: rows.filter(r => r.status === 5).length,
    unchangedLedgers: ledgers.length};
  console.log(JSON.stringify(result));
  return result;
}
