// T-06, J-13. A real crossing ask remains available for the entire test.
// The price gate and a delayed worker must never spend a refunded hold.
import assert from 'node:assert/strict';
import {account as destination, alice, bo, cy, checkReceipt, identity, installLedgers, memo}
  from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ICP = 3, BUY = 0, SELL = 1;
const S = 1_000_000_000n, E8 = 100_000_000n;
const lot = E8, cap = 100n * E8 + 1n, floor = 80n * E8;
const ceil = (x, y) => (x + y - 1n) / y;
const gross = ceil(lot * cap, 100n * E8);
const reserve = gross + ceil(gross, 1000n), standby = 800_800n;
const cash = reserve + standby, coins = 2n * lot;
const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const check = async (who, cmd, code = 0) =>
    assert.equal(await call(who, ...cmd), code, cmd.join(' '));
  const admin = (...cmd) => check(ctx.sender, cmd);
  const dispatch = async paused =>
    assert.equal((await ctx.call(baseline, 'set_dispatch_paused', paused)).paused, paused);
  const settle = () => check(cy, ['settle_stages']);
  const control = () => call(alice, 'maker_state');
  const account = who => call(who, 'account_snapshot');
  const revision = async () => (await account(alice)).revision;
  const status = (who, key) => call(who, 'stage_status', key);
  const configure = epoch => admin('configure_prices', epoch, publishers.map(p => p.toUint8Array()));
  const begin = (epoch, id, asset = BTC) => admin('begin_prices', asset, epoch, id);
  const publish = async id => {
    for (let i = 0; i < 5; ++i) {
      await check(publishers[i], ['report_price', BTC, 2n, id, i, 100n * E8]);
    }
    const m = await call(cy, 'market_mark', BTC);
    assert.deepEqual([m.epoch, m.published, m.price], [2n, id, 100n * E8]);
    return m;
  };
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) await admin('configure', p.asset, p.canisterId.toUint8Array());
  const topup = 50_000n;
  for (const [from, p, amount] of [[alice, usd, cash - topup], [bo, btc, coins]]) {
    const key = 901n, block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, key, amount, pull: false});
    await check(from, ['claim_push', p.asset, amount, key, block]);
  }
  await configure(1n);

  // Calibrate from the installed clock. PocketIC advances one nanosecond
  // per tick after setTime. Leave one tick spare to hit t - 1 ns exactly.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  async function at(sec, ticks = 1) {
    await pic.setTime(start + sec * 1000);
    if (ticks) await pic.tick(ticks);
  }
  await at(0, 0);
  await check(alice, ['order', BTC, 11n, BUY, lot / 100n, floor, 0, 0n]);
  await check(bo, ['order', BTC, 21n, SELL, lot, 100n * E8, 0, 0n]);
  const book = who => call(who, 'book', BTC);
  const bid = (await book(alice)).orders[0], ask = (await book(bo)).orders[0];
  assert.deepEqual([bid.id, bid.held, ask.id, ask.held], [1n, standby, 2n, lot]);
  const clock = sec => bid.created_ns + BigInt(sec) * S + 1n;
  const transferUntil = clock(600);
  const stage = (who, key, epoch, until) => ['stage_fok', BTC, key, who === alice ? BUY : SELL,
    lot, who === alice ? cap : floor, epoch, until];
  let ordinary = standby;
  const rows = [];
  const transfers = new Map();
  // A prepared push owns its key before any block exists. Nothing may
  // displace the customer's right to claim that transfer later.
  await check(alice, ['prepare_push', USD, topup, 902n, transferUntil]);
  const pending = await call(alice, 'transfer_status', 902n);
  assert.equal(pending.status, 1);
  await check(alice, stage(alice, 902n, 1n, clock(10)), 10);
  assert.deepEqual(await call(alice, 'transfer_status', 902n), pending);
  assert.equal((await status(alice, 902n)).code, 8);
  const sent = await usd.as(alice).icrc1_transfer({
    from_subaccount: [], to: destination(canisterId), amount: topup, fee: [usd.fee],
    memo: [memo(902n)], created_at_time: [pending.created],
  });
  assert.ok('Ok' in sent);
  await checkReceipt(usd, sent.Ok, {from: alice, to: canisterId, key: 902n, amount: topup,
    created: pending.created, pull: false});
  await check(alice, ['claim_push', USD, topup, 902n, sent.Ok]);
  assert.equal((await call(alice, 'transfer_status', 902n)).status, 4);
  const history = await Promise.all(peers.map(p => p.blocks()));
  await dispatch(true);
  for (const who of [alice, bo]) transfers.set(who, await call(who, 'my_transfers'));
  async function balances(heldBy = null) {
    const liveBid = ordinary === 0n ? [] : [[floor, lot / 100n]];
    const levels = list => list.map(l => [l.price, l.amount]);
    const tape = await book(cy);
    assert.deepEqual([levels(tape.bids), levels(tape.asks)], [liveBid, [[100n * E8, lot]]]);
    assert.equal((await control()).through, 2n);
    for (const who of [alice, bo]) {
      const head = await account(who);
      const held = who === alice ? ordinary + (heldBy === alice ? reserve : 0n)
        : lot + (heldBy === bo ? lot : 0n);
      const expected = peers.map(p => p.asset === (who === alice ? USD : BTC)
        ? [(who === alice ? cash : coins) - held, held, 0n] : [0n, 0n, 0n]);
      assert.deepEqual(head.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]), expected);
      assert.deepEqual(head.markets.flatMap(m => m.fills), []);
      const orders = head.markets.flatMap(m => m.orders);
      if (who === bo) assert.deepEqual(orders, [ask]);
      else if (ordinary) assert.deepEqual(orders, [bid]);
      else assert.deepEqual(orders.map(o => [o.id, o.key, o.status, o.held]), [[1n, 11n, 3, 0n]]);
      assert.deepEqual(await call(who, 'my_transfers'), transfers.get(who));
    }
  }
  async function park(who, key, epoch, sec, duration = 15) {
    await at(sec);
    const cmd = stage(who, key, epoch, clock(sec + duration));
    await check(who, cmd);
    const row = await status(who, key);
    const ordinal = 1n + BigInt(rows.filter(r => r.who === who).length);
    assert.deepEqual([row.code, row.status, row.asset, row.key, row.side, row.amount, row.price,
      row.epoch, row.deadline_ns, row.created_ns, row.sequence, row.ordinal, row.reserved],
      [0, 1, ...cmd.slice(1), clock(sec), BigInt(rows.length + 1), ordinal, who === alice ? reserve : lot]);
    assert.deepEqual([row.order_id, row.final_ns, row.gross, row.fee, row.source], [0n, 0n, 0n, 0n, 0]);
    assert.equal((await status(who === alice ? bo : alice, key)).code, 8);
    assert.deepEqual(await call(who, 'order_status', [key]), [null]);
    await balances(who);
    const entry = {who, key, cmd, row};
    rows.push(entry);
    return entry;
  }
  async function refunded(entry, outcome, when) {
    const {who, key, cmd, row} = entry;
    const final = await status(who, key);
    assert.ok(final.final_ns >= row.created_ns);
    if (when !== undefined) assert.equal(final.final_ns, when);
    assert.deepEqual({...final}, {...row, status: outcome, final_ns: final.final_ns});
    entry.final = final;
    const rev = await revision();
    await check(who, cmd);
    await check(who, ['cancel_stage', key]);
    await settle();
    assert.equal(await revision(), rev);
    assert.deepEqual(await status(who, key), final);
    assert.deepEqual(await call(who, 'order_status', [key]), [null]);
    await balances();
  }
  async function occupied(entry) {
    const {who, key, cmd} = entry;
    const before = await revision();
    const limit = {asset: BTC, key, side: BUY, amount: lot, price: cap, post_only: true, deadline_ns: 0n};
    assert.deepEqual([...await call(who, 'maker_batch', [limit])], [10]);
    assert.deepEqual({...await call(who, 'replace_order', 11n, key, lot, floor, 0n)},
      {code: 10, cancelled: false, placed: false});
    for (const action of [
      ['order', BTC, key, BUY, lot, cap, 2, 0n],
      ['direct_swap', BTC, BUY, true, key, reserve, cap, lot, cmd.at(-1)],
      ['prepare_push', USD, 50_000n, key, transferUntil],
      ['prepare_pull', USD, 50_000n, key, transferUntil],
      ['prepare_withdraw', USD, 50_000n, key, transferUntil],
      // An unused block ID must not take precedence over a known key.
      ['claim_push', USD, 50_000n, key, 1000n],
      ...[[key, 71n], [72n, key]].flatMap(keys => [
        ['cross_swap', BTC, ICP, ...keys, lot, floor, lot / 2n, cap, cmd.at(-1)],
        ['partial_swap', BTC, ICP, ...keys, lot, floor, cap, 1n, lot / 2n, cmd.at(-1)],
      ]),
    ]) await check(who, action, 10);
    assert.equal(await revision(), before);
    assert.deepEqual((await book(who)).orders, [bid]);
  }

  // Requests one nanosecond too long or exactly due cannot bind the key.
  await at(1);
  await check(alice, stage(alice, 31n, 1n, clock(16) + 1n), 12);
  await check(alice, stage(alice, 31n, 1n, clock(1) + 1n), 12);
  assert.equal((await status(alice, 31n)).code, 8);
  await begin(1n, 1n);
  await at(2);
  await check(alice, ['cancel_after', 0n, {some: 5}]);
  assert.equal((await control()).cutoff_ns, clock(7));
  const first = await park(alice, 31n, 1n, 3);
  await occupied(first);
  for (const key of [11n, 901n]) await check(alice, stage(alice, key, 1n, clock(18)), 10);
  await check(alice, ['prepare_withdraw', USD, 50_000n, 903n, transferUntil], 6);
  await check(bo, ['cancel_stage', first.key], 8);
  await check(alice, ['cancel', first.key], 14);
  await check(alice, first.cmd);
  await check(alice, first.cmd.with(4, lot - 1n), 10);
  assert.equal((await control()).cutoff_ns, clock(8));
  await at(6, 0);
  await check(alice, ['cancel_stage', first.key], 14);
  assert.equal((await control()).now_ns, clock(6) - 1n);
  assert.deepEqual(await status(alice, first.key), first.row);
  // The earlier BTC dispatch cannot extend the commitment.
  await check(alice, ['cancel', first.key]);
  await refunded(first, 4, clock(6));
  await occupied(first);
  assert.equal((await control()).cutoff_ns, clock(11));
  await check(alice, ['cancel_after', 1n, null]);
  await at(11);
  await check(cy, ['finish_prices', BTC, 1n, 1n]);

  // A later BTC dispatch blocks both exits, even after three seconds.
  // Once it ends, the still-active ICP dispatch is irrelevant.
  const sale = await park(bo, 32n, 1n, 12);
  await at(13);
  await begin(1n, 2n);
  await at(14);
  await begin(1n, 1n, ICP);
  await at(15);
  await check(bo, ['cancel_stage', sale.key], 14);
  await check(bo, ['cancel', sale.key], 14);
  assert.deepEqual(await status(bo, sale.key), sale.row);
  await balances(bo);
  await at(21);
  await check(cy, ['finish_prices', BTC, 1n, 2n]);
  assert.deepEqual((await call(cy, 'market_mark', ICP)).active, [1n]);
  await check(bo, ['cancel_stage', sale.key]);
  await refunded(sale, 4);

  const reset = await park(alice, 33n, 1n, 24);
  await at(25);
  await begin(1n, 3n);
  // The public watermark cancels only the ordinary bid. It cannot grant
  // an early exit from the commitment or release the private reservation.
  assert.deepEqual({...await call(alice, 'cancel_orders', 0, 2n)}, {code: 0, count: 1});
  ordinary = 0n;
  assert.deepEqual(await status(alice, reset.key), reset.row);
  await balances(alice);
  await configure(2n);
  await settle();
  await refunded(reset, 8);
  await check(alice, stage(alice, 99n, 1n, clock(35)), 10);

  const stopped = await park(bo, 34n, 2n, 30);
  await at(31);
  await begin(2n, 1n);
  await admin('pause', true);
  await check(bo, stage(bo, 99n, 2n, clock(40)), 3);
  await admin('pause', false);
  await publish(1n);
  await settle();
  await refunded(stopped, 7);

  await at(36);
  await check(alice, ['cancel_after', 2n, {some: 5}]);
  const disconnected = await park(alice, 35n, 2n, 37);
  await at(38);
  await begin(2n, 2n);
  await at(40);
  await check(alice, ['cancel_stage', disconnected.key], 14);
  await check(alice, disconnected.cmd);
  await settle();
  assert.equal((await control()).cutoff_ns, clock(42));
  await at(42);
  await settle();
  await refunded(disconnected, 6, clock(42));
  const fired = await control();
  assert.deepEqual([fired.generation, fired.fired_ns, fired.cutoff_ns], [4n, clock(42), 0n]);
  await at(47);
  await check(cy, ['finish_prices', BTC, 2n, 2n]);

  // Evidence and a full crossing ask exist before expiry. The actual
  // settlement turn lands at equality and may only refund the reservation.
  const expired = await park(alice, 36n, 2n, 50);
  await at(63);
  await begin(2n, 3n);
  const accepted = await publish(3n);
  assert.ok(expired.row.created_ns < accepted.dispatch_ns && accepted.applied_ns < expired.row.deadline_ns);
  await at(64);
  await begin(2n, 4n);
  assert.deepEqual((await call(cy, 'market_mark', BTC)).active, [4n]);
  assert.deepEqual(await status(alice, expired.key), expired.row);
  await balances(alice);
  await at(65);
  await settle();
  await refunded(expired, 5, expired.row.deadline_ns);

  // Automatic release during a live lease is passive. It cannot count as
  // customer activity or keep the session open any longer.
  await at(70);
  await check(alice, ['cancel_after', 4n, {some: 5}]);
  const idle = await park(alice, 37n, 2n, 71, 2);
  await dispatch(false);
  await at(73, 8);
  const automatic = await status(alice, idle.key);
  assert.ok(automatic.final_ns >= idle.row.deadline_ns);
  await refunded(idle, 5);
  assert.equal((await control()).cutoff_ns, clock(76));
  for (const who of [alice, bo]) {
    const page = await call(who, 'stage_page', 0n, 32);
    const expected = rows.filter(r => r.who === who).reverse().map(r => r.final);
    assert.deepEqual([page.code, page.next, page.rows], [0, 0n, expected]);
  }
  for (const p of peers) {
    const total = p === usd ? cash : p === btc ? coins : 0n;
    const audit = await ctx.call(baseline, 'reserve_status', p.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.actual, audit.liabilities, audit.fees,
      audit.locked, audit.unresolved], [true, true, false, total, total, 0n, 0n, 0]);
    assert.equal(await p.reserve(), total);
    assert.equal(await p.actor.icrc1_total_supply(), total + await p.balance(alice) + await p.balance(bo));
    assert.deepEqual(await p.blocks(), history[p.asset]);
  }
  const count = code => rows.filter(r => r.final.status === code).length;
  const result = {staged: rows.length, cancelled: count(4), expired: count(5), disconnected: count(6),
    paused: count(7), epochReset: count(8), buyReserve: String(first.final.reserved),
    sellReserve: String(sale.final.reserved), fills: (await book(alice)).fills.length,
    unchangedLedgers: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
