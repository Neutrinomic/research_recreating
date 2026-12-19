// Installed J-13, T-06 and R-02. The continuous book accepts crossing
// orders directly. The staged oracle fetch and its 3 s / 15 s cancellation
// rules belong to the play venue and are not simulated here.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4;
const SECOND = 1_000_000_000n, E8 = 100_000_000n;
const sum = list => list.reduce((a, b) => a + b, 0n);
const ceil = (n, d) => (n + d - 1n) / d;

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const [usd, btc] = await installLedgers(ctx), peers = [usd, btc];
  const owners = [alice, bo];
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const book = who => as(who, 'book', btc.asset);
  const ticket = async (who, key) => (await book(who)).orders.find(o => o.key === key);
  const order = (key, side, n, kind, expiry = 0n, price = 100n * E8) =>
    ['order', btc.asset, key, side, n, price, kind, expiry];
  const command = async (who, args, code = 0) =>
    assert.equal(await as(who, ...args), code, args.join(' '));
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const revision = async () => (await admin('reserve_status', usd.asset)).revision;
  const accounts = () => Promise.all(owners.map(async who => {
    const {now, ...wallet} = await as(who, 'wallet');
    const {now_ns, ...market} = await book(who);
    return {wallet, market, transfers: await as(who, 'my_transfers')};
  }));
  const cash = 200n * usd.unit, coins = 2n * btc.unit, lot = btc.unit / 10n;
  assert.deepEqual([usd.unit, btc.unit, lot], [1_000_000n, E8, 10_000_000n]);
  for (const [p, who, amount] of [[usd, alice, cash], [btc, bo, coins]]) {
    assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
    const key = 901n, block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, amount, key, pull: false});
    await command(who, ['claim_push', p.asset, amount, key, block]);
  }
  const initial = await histories();

  // Every expected match settles one tenth of a coin at 100. Track the
  // debits independently of queries. The resting buyer pays 5 bp and the
  // seller 10 bp. They swap roles when spending released quote.
  const trades = [], cases = [];
  let spent = 0n, proceeds = 0n, locked = 0n, withdrawn = 0n;
  function match(bid, ask, buyerMaker, at) {
    const buyFee = buyerMaker ? 5_000n : 10_000n;
    const sellFee = 15_000n - buyFee;
    spent += 10_000_000n + buyFee;
    proceeds += 10_000_000n - sellFee;
    trades.push({bid, ask, buyerMaker, buyFee, sellFee, at});
  }
  const standby = 8_008_000n, perLot = 10_010_000n;
  async function check(hold, delayedKey = null) {
    const rows = await accounts();
    const quantity = lot * BigInt(trades.length);
    const expected = [
      [[cash - spent - withdrawn - locked - hold, hold, locked], [quantity, 0n, 0n]],
      [[proceeds, 0n, 0n], [coins - quantity, 0n, 0n]],
    ];
    for (const [i, {wallet, market}] of rows.entries()) {
      assert.deepEqual(wallet.assets.slice(0, 2).map(a => [a.free, a.held, a.locked]), expected[i]);
      const byAsset = [0n, 0n];
      for (const t of market.orders) {
        assert.equal(t.remaining, t.amount - t.filled);
        const due = t.key === delayedKey && i === 0;
        if (due) assert.equal(t.status, EXPIRED);
        const gross = ceil(t.remaining * t.price * usd.unit, btc.unit * E8);
        const reserve = t.side === SELL ? t.remaining : gross + ceil(gross, 1_000n);
        assert.equal(t.held, (t.status === OPEN || due) ? reserve : 0n);
        byAsset[t.side === BUY ? 0 : 1] += t.held;
      }
      assert.deepEqual(wallet.assets.slice(0, 2).map(a => a.held), byAsset);
      assert.equal(market.fills.length, trades.length);
      for (const [j, f] of market.fills.entries()) {
        const {bid, ask, buyerMaker, buyFee, sellFee, at} = trades[j];
        assert.deepEqual([f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns],
          [BigInt(j + 1), i ? ask : bid, i ? SELL : BUY, i ? !buyerMaker : buyerMaker,
            lot, 100n * E8, 10_000_000n, i ? sellFee : buyFee, at]);
        const own = market.orders.find(t => t.key === f.key);
        assert.ok(f.at_ns >= own.created_ns && (!own.deadline_ns || f.at_ns < own.deadline_ns));
      }
    }
    return rows;
  }
  async function audit() {
    const rows = await accounts();
    for (const [i, p] of peers.entries()) {
      const total = i ? coins : cash - withdrawn, fees = i ? 0n : spent - proceeds;
      const positions = rows.map(r => r.wallet.assets[p.asset]);
      assert.equal(sum(positions.map(a => a.free + a.held + a.locked)) + fees, total);
      assert.equal(await p.reserve(), total);
      const report = await admin('reserve_status', p.asset);
      assert.deepEqual([report.valid, report.exact, report.frozen, report.actual, report.floor,
        report.liabilities, report.fees, report.locked, report.unresolved, report.in_flight_debit],
        [true, true, false, total, total, total, fees, i ? 0n : locked, 0, 0n]);
      const external = await Promise.all(owners.map(who => p.balance(who)));
      const net = withdrawn ? withdrawn - usd.fee : 0n;
      assert.deepEqual(external, i ? [p.initial, p.initial - coins - p.fee]
        : [p.initial - cash - p.fee + net, p.initial]);
      assert.equal(sum(external) + total, await p.actor.icrc1_total_supply());
    }
  }

  // Calibrate against an on-chain creation timestamp. This unrelated lower
  // bid must retain its own reservation through all the expiry sweeps.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  await command(alice, order(1n, BUY, lot, POST, 0n, 80n * E8));
  const anchor = (await ticket(alice, 1n)).created_ns;
  await check(standby);
  const schedules = ['before', 'equal', 'delayed', 'timer'];
  for (const schedule of schedules) for (const cancelFirst of [true, false]) {
    const n = cases.length, key = BigInt(10 * (n + 1));
    const startSec = 20 * (n + 1);
    // The pinned simulator advances a nanosecond per tick. One spare tick
    // at placement lets the first competing message land at cutoff - 1 ns.
    async function at(sec, ticks = 1) {
      await pic.setTime(start + 1000 * (startSec + sec));
      if (ticks) await pic.tick(ticks);
    }
    const began = anchor + BigInt(startSec) * SECOND + 1n, cutoff = began + 5n * SECOND;
    const place = order(key, BUY, 2n * lot, LIMIT, cutoff);
    const early = order(key + 1n, SELL, lot, IOC);
    const cross = order(key + 2n, SELL, lot, IOC);
    const cancel = ['cancel', key];
    await at(0);
    await command(alice, place);
    const bid = await ticket(alice, key);
    assert.deepEqual([bid.created_ns, bid.deadline_ns, bid.held], [began, cutoff, 2n * perLot]);
    // Reserve all remaining cash for a withdrawal. The extra atom must
    // not be borrowed from this order or the standby order.
    const debit = cash - spent - standby - 2n * perLot;
    const payment = key + 3n, until = began + 600n * SECOND;
    const prepare = amount => ['prepare_withdraw', usd.asset, amount, payment, until];
    await command(alice, prepare(debit - usd.fee + 1n), 6);
    await command(alice, prepare(debit - usd.fee));
    locked = debit;
    await check(standby + 2n * perLot);
    await at(1);
    const receipt = await as(alice, 'order_status', [key]);
    assert.deepEqual(receipt[0].some.order, bid);
    await at(3);
    await command(bo, cancel, 8);
    await command(alice, place);
    await command(alice, order(key, BUY, 2n * lot, LIMIT, cutoff + SECOND), 10);
    assert.deepEqual(await ticket(alice, key), bid);
    await at(4);
    await command(bo, early);
    match(key, key + 1n, true, began + 4n * SECOND);
    await check(standby + perLot);
    const before = await revision();
    let pause = await admin('set_dispatch_paused', true);
    // Let a timer callback already submitted before the pause drain.
    for (let i = 0; i < 10 && pause.pending_timer_callbacks; i++) {
      await pic.tick(2);
      pause = await admin('set_dispatch_paused', true);
    }
    assert.deepEqual([pause.paused, pause.pending_call_callbacks, pause.pending_timer_callbacks],
      [true, 0n, 0]);

    // At the deadline the remainder disappears from depth even when its
    // cash has not been released. Compare service by ingress and by Reactor.
    const late = schedule === 'delayed' || schedule === 'timer';
    if (late) {
      await at(5, 2);
      const hidden = await book(alice);
      assert.equal(hidden.now_ns, cutoff);
      assert.deepEqual(hidden.bids.map(b => [b.price, b.amount]), [[80n * E8, lot]]);
      await check(standby + perLot, key);
      if (schedule === 'timer') {
        await at(14, 2);
        await check(standby + perLot, key);
        assert.equal((await admin('set_dispatch_paused', false)).paused, false);
        await pic.tick(8);
        await check(standby);
        assert.equal(await revision(), before + 1n);
      }
    }
    const beforeCutoff = schedule === 'before';
    const firstAt = late ? began + 15n * SECOND : cutoff - BigInt(beforeCutoff);
    await at(late ? 15 : 5, beforeCutoff ? 0 : 1);
    const filled = beforeCutoff && !cancelFirst;
    const terminal = filled ? FILLED : beforeCutoff ? CANCELLED : EXPIRED;
    const cancelCode = filled ? 13 : 0;
    // Admit the two turns separately. Check the first committed result and
    // both timestamps rather than assuming a same-block submission order.
    const cancelNow = () => command(alice, cancel, cancelCode);
    const sellNow = () => command(bo, cross);
    await (cancelFirst ? cancelNow() : sellNow());
    const middle = await book(alice);
    assert.equal(middle.now_ns, firstAt);
    const closed = middle.orders.find(t => t.key === key);
    assert.deepEqual([closed.status, closed.held, closed.filled, closed.remaining],
      [terminal, 0n, filled ? 2n * lot : lot, filled ? 0n : lot]);
    await (cancelFirst ? sellNow() : cancelNow());
    const second = await book(alice), seller = await ticket(bo, key + 2n);
    assert.equal(second.now_ns, firstAt + 1n);
    assert.equal(seller.created_ns, firstAt + BigInt(cancelFirst));
    assert.deepEqual([seller.status, seller.filled, seller.held],
      [filled ? FILLED : CANCELLED, filled ? lot : 0n, 0n]);
    assert.deepEqual(second.orders.find(t => t.key === key), closed);
    if (filled) match(key, key + 2n, true, firstAt);
    await check(standby);
    if (schedule !== 'timer') assert.equal((await admin('set_dispatch_paused', false)).paused, false);
    await pic.tick(8);
    assert.equal(await revision(), before + (filled ? 1n : 2n));

    // Spend the entire released 10.010 ckUSDC on an independent fill.
    // Retrying either side, or arriving late with a timer, cannot refund it.
    if (!filled) {
      await command(bo, order(key + 4n, SELL, lot, POST));
      await command(alice, order(key + 5n, BUY, lot, FOK));
      const fresh = await ticket(alice, key + 5n);
      match(key + 5n, key + 4n, false, fresh.created_ns);
    }
    const saved = await check(standby), checkpoint = await revision();
    assert.equal(saved[0].wallet.assets[0].free, filled ? 10_000n : 5_000n);
    await command(alice, place);
    await command(bo, early);
    await command(bo, cross);
    await cancelNow();
    await cancelNow();
    await command(alice, prepare(debit - usd.fee));
    await command(alice, order(key + 6n, BUY, lot, LIMIT), 6);
    await pic.tick(8);
    assert.deepEqual(await accounts(), saved);
    assert.equal(await revision(), checkpoint);
    await audit();
    assert.deepEqual(await histories(), initial);
    cases.push({schedule, first: cancelFirst ? 'cancel' : 'cross',
      firstOffsetNs: String(firstAt - cutoff), crossOffsetNs: String(seller.created_ns - cutoff),
      status: terminal, cancelCode, filledAtoms: String(closed.filled), reused: !filled});

    if (cases.length < 2 * schedules.length) {
      await command(alice, ['cancel_transfer', payment]);
      await command(alice, ['cancel_transfer', payment]);
      assert.equal((await as(alice, 'transfer_status', payment)).status, 6);
    } else {
      // One real payout from the final competing reservation, including
      // its original fee. Verify its block independently before replay.
      await command(alice, ['execute_transfer', payment]);
      let t = await as(alice, 'transfer_status', payment);
      for (let i = 0; i < 50 && t.status === 2; i++) {
        await pic.tick(2);
        t = await as(alice, 'transfer_status', payment);
      }
      assert.deepEqual([t.status, t.attempts, t.block, t.amount, t.fee],
        [4, 1, BigInt(initial[0].length), debit - usd.fee, usd.fee]);
      await checkReceipt(usd, t.block, {from: canisterId, to: alice, amount: t.amount,
        key: payment, created: t.created, pull: false});
      await command(alice, ['execute_transfer', payment]);
      await command(alice, ['reconcile', payment, t.block]);
      await cancelNow();
      await pic.tick(8);
      assert.deepEqual(await as(alice, 'transfer_status', payment), t);
      withdrawn = debit;
    }
    locked = 0n;
    await check(standby);
  }
  await command(alice, ['cancel', 1n]);
  await command(alice, ['cancel', 1n]);
  const end = await check(0n);
  await audit();
  const blocks = await histories();
  assert.deepEqual([blocks[0].slice(0, -1), blocks[1]], initial);
  const publicView = await book(cy);
  assert.deepEqual([publicView.bids, publicView.asks, publicView.orders, publicView.fills], [[], [], [], []]);
  assert.deepEqual([trades.length, spent - proceeds], [16, 240_000n]);
  const result = {deadlineNs: String(5n * SECOND), firstFillNs: String(4n * SECOND), cases,
    fills: trades.length, quoteFeeAtoms: String(spent - proceeds), payoutDebitAtoms: String(withdrawn),
    releasedAndSpent: cases.filter(c => c.reused).length, addedLedgerBlocks: [1, 0],
    finalFreeQuoteAtoms: String(end[0].wallet.assets[0].free)};
  console.log(JSON.stringify(result));
  return result;
}
