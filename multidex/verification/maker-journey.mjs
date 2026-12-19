// Fresh installed scenario. All balances originate on local ICRC ledgers.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const P = 100_000_000n, SECOND = 1_000_000_000n, LOT = 100_000n;
const USD = 0, BTC = 1, SOL = 4;
const bid = (key, extra = {}) => ({
  key, asset: BTC, side: 0, amount: LOT, price: 90n * P, post_only: false, deadline_ns: 0n, ...extra,
});

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const book = (who, asset = BTC) => as(who, 'book', asset);
  const ticket = async (who, key, asset) => (await book(who, asset)).orders.find(t => t.key === key);
  const balance = async (who, asset) => {
    const {free, held, locked} = (await as(who, 'wallet')).assets[asset];
    return [free, held, locked];
  };
  const control = async (who = alice) => {
    const {now_ns, ...state} = await as(who, 'maker_state');
    return state;
  };
  const batch = async (rows, who = alice) => [...await as(who, 'maker_batch', rows)];
  const replace = async (who, old, key, amount) =>
    ({...await as(who, 'replace_order', old, key, amount, 99n * P, 0n)});
  const cancel = async (asset, through, count) =>
    assert.deepEqual({...await as(alice, 'cancel_orders', asset, through)}, {code: 0, count});
  const advance = async ms => { await pic.advanceTime(ms); await pic.tick(4); };
  const [usd, btc,,, sol] = await installLedgers(ctx);
  const peers = [usd, btc, sol];
  const histories = () => Promise.all(peers.map(l => l.blocks()));
  for (const l of peers) assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  const dollars = 250n * usd.unit, coins = 2n * btc.unit;
  for (const [who, l, amount] of [[alice, usd, dollars], [bo, btc, coins]]) {
    const key = 901n, block = await l.push(who, amount, key);
    assert.equal(await as(who, 'claim_push', l.asset, amount, key, block), 0);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, amount, key, pull: false});
  }
  const before = await histories();
  const lock = usd.unit;
  assert.equal(await as(alice, 'prepare_withdraw', USD, lock - usd.fee, 902n,
    await nowNs(pic) + 600n * SECOND), 0);
  const payout = await as(alice, 'transfer_status', 902n);
  const initial = {generation: 0n, seconds: 0, cutoff_ns: 0n, fired_ns: 0n, through: 0n};
  assert.deepEqual(await control(), initial);
  assert.deepEqual(await batch([]), []);

  // A killed post-only ticket and a partially filled limit both have durable
  // acknowledgements. Refused rows must consume neither a slot nor collateral.
  assert.deepEqual(await batch([bid(10n, {side: 1, price: 100n * P})], bo), [0]);
  const rows = [
    bid(10n), bid(11n, {amount: 0n}), bid(12n, {price: 100n * P, post_only: true}),
    bid(13n, {amount: 2n * LOT, price: 101n * P}), bid(10n), bid(10n, {amount: LOT + 1n}),
    bid(14n, {amount: 100n * btc.unit}), bid(15n, {deadline_ns: 1n}),
  ];
  const codes = [0, 5, 0, 0, 0, 10, 6, 12];
  assert.deepEqual(await batch(rows), codes);
  assert.deepEqual(await batch(rows), codes);
  const {orders, fills} = await book(alice);
  assert.deepEqual(orders.map(t => [t.id, t.key, t.status, t.held, t.filled, t.fee]), [
    [2n, 10n, 1, 90_090n, 0n, 0n], [3n, 12n, 5, 0n, 0n, 0n], [4n, 13n, 1, 101_101n, LOT, 100n],
  ]);
  assert.deepEqual(fills.map(f => [f.key, f.gross, f.maker]), [[13n, 100_000n, false]]);
  const cash = dollars - lock - 100_100n;
  assert.deepEqual(await balance(alice, USD), [cash - 191_191n, 191_191n, lock]);
  assert.deepEqual(await replace(bo, 13n, 20n, LOT), {code: 8, cancelled: false, placed: false});
  const success = {code: 0, cancelled: true, placed: true};
  const conflict = {code: 10, cancelled: false, placed: false};
  assert.deepEqual(await replace(alice, 13n, 902n, LOT), conflict, 'payout key already in use');
  assert.deepEqual(await replace(alice, 13n, 20n, LOT), success);
  const after = await book(alice);
  const next = await ticket(alice, 20n);
  assert.deepEqual([next.id, next.held, next.price], [5n, 99_099n, 99n * P]);
  const closed = {code: 13, cancelled: false, placed: false};
  assert.deepEqual(await replace(alice, 13n, 20n, LOT), success);
  assert.deepEqual(await replace(alice, 13n, 20n, LOT + 1n), conflict);
  assert.deepEqual(await replace(alice, 13n, 21n, LOT), closed);
  assert.deepEqual((await book(alice)).orders, after.orders);
  assert.deepEqual(await balance(alice, USD), [cash - 189_189n, 189_189n, lock]);
  assert.deepEqual(await replace(alice, 20n, 21n, 100n * btc.unit),
    {code: 6, cancelled: true, placed: false});
  const refusedReceipt = await as(alice, "replacement_receipt", 21n);
  assert.deepEqual([refusedReceipt.code, refusedReceipt.cancelled, refusedReceipt.placed, refusedReceipt.old_key], [6, true, false, 20n]);
  assert.deepEqual(await replace(alice, 20n, 21n, 100n * btc.unit), {code: 6, cancelled: true, placed: false});
  assert.deepEqual(await as(alice, "replacement_receipt", 21n), refusedReceipt);
  assert.equal(await ticket(alice, 21n), undefined);
  assert.equal(await admin('pause', true), 0);
  assert.deepEqual(await replace(alice, 10n, 22n, LOT), {code: 3, cancelled: true, placed: false});
  assert.deepEqual(await batch([bid(10n), bid(23n)]), [0, 3]);
  assert.deepEqual((await book(alice)).fills, fills);
  assert.deepEqual(await balance(alice, USD), [cash, 0n, lock]);
  assert.equal(await admin('pause', false), 0);

  // The 33rd entry invalidates the entire invocation. A valid 32-row call
  // queues equal bids in input order. Another owner reuses the first key.
  const ask = bid(100n, {side: 1, price: 110n * P, post_only: true});
  assert.deepEqual(await batch([ask], bo), [0]);
  const ladder = Array.from({length: 31}, (_, i) =>
    bid(100n + BigInt(i), {price: 85n * P, post_only: true}));
  ladder.push(bid(131n, {asset: SOL, amount: sol.unit, price: P}));
  const previous = await control();
  assert.deepEqual(await batch([...ladder, bid(132n)]), Array(33).fill(5));
  assert.deepEqual(await control(), previous);
  assert.deepEqual(await balance(alice, USD), [cash, 0n, lock]);
  assert.deepEqual(await batch(ladder), Array(32).fill(0));
  const through = (await control()).through;
  assert.equal(through, previous.through + 32n);
  assert.equal((await ticket(alice, 131n, SOL)).id, through);
  assert.deepEqual({...await as(alice, 'cancel_orders', 0, through + 1n)}, {code: 5, count: 0});
  const held = 31n * 85_085n + 1_001_000n;
  assert.deepEqual(await balance(alice, USD), [cash - held, held, lock]);
  const sell = (key, price) => as(bo, 'order', BTC, key, 1, LOT, price * P, 1, 0n);
  assert.equal(await sell(101n, 85n), 0);
  assert.deepEqual((await book(alice)).fills.map(f => f.key), [13n, 100n]);
  assert.equal((await ticket(alice, 101n)).status, 1);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  assert.equal(await as(alice, 'order', BTC, 132n, 0, LOT, 85n * P, 0, 0n), 0);
  const anchor = await ticket(alice, 132n);
  assert.ok(anchor.id > through);
  await cancel(BTC, through, 30);
  await cancel(BTC, through, 0);
  assert.equal((await ticket(alice, 131n, SOL)).held, 1_001_000n);
  await cancel(0, through, 1);
  await cancel(0, through, 0);
  assert.equal((await ticket(alice, 132n)).held, 85_085n);
  assert.equal((await ticket(bo, 100n)).held, LOT);
  assert.equal(await as(alice, 'cancel', 132n), 0);

  // At four seconds the maker fills once. At the exact hard deadline a
  // second IOC sees no liquidity. Use IC receipt timestamps to prove equality.
  const cutoff = anchor.created_ns + 5n * SECOND;
  assert.deepEqual(await batch([bid(200n, {amount: 2n * LOT, deadline_ns: cutoff})]), [0]);
  await pic.setTime(start + 4000);
  assert.equal(await sell(102n, 90n), 0);
  assert.equal((await ticket(alice, 200n)).held, 90_090n);
  await pic.setTime(start + 5000);
  assert.equal(await sell(103n, 90n), 0);
  const miss = await ticket(bo, 103n), old = await ticket(alice, 200n);
  assert.deepEqual([miss.created_ns, miss.filled, old.status, old.filled, old.held],
    [cutoff, 0n, 4, LOT, 0n]);
  const remaining = cash - 85_042n - 90_045n;
  assert.deepEqual(await balance(alice, USD), [remaining, 0n, lock]);

  // The key list preserves duplicates and holes across markets. A matching
  // numeric key on a different seat must return that seat's own order.
  const statuses = (who, keys) => as(who, 'order_status', keys);
  const keys = [131n, 100n, 13n, 100n, 999n];
  const receipts = await statuses(alice, keys);
  const own = [await ticket(alice, 131n, SOL), await ticket(alice, 100n), await ticket(alice, 13n)];
  assert.deepEqual(receipts.map(r => r && [r.some.asset, r.some.order]), [
    [SOL, own[0]], [BTC, own[1]], [BTC, own[2]], [BTC, own[1]], null,
  ]);
  const seller = await statuses(bo, [13n, 100n, 131n]);
  assert.deepEqual(seller.map(r => r && r.some.order), [null, await ticket(bo, 100n), null]);
  assert.deepEqual(await statuses(cy, keys), keys.map(() => null));
  assert.deepEqual(await statuses(alice, Array(129).fill(100n)), []);
  const page = async (who, after, limit) => (await as(who, 'my_fills', after, limit))
    .map(row => [row.asset, row.fill]);
  const one = await page(alice, 0n, 1);
  const rest = await page(alice, one[0][1].id, 200);
  assert.deepEqual([one.length, rest.length], [1, 2]);
  assert.deepEqual([...one, ...rest], (await book(alice)).fills.map(f => [BTC, f]));
  assert.deepEqual(await page(alice, rest.at(-1)[1].id, 1), []);
  assert.deepEqual(await page(bo, 0n, 0), []);
  assert.deepEqual(await page(bo, 0n, 65535), (await book(bo)).fills.map(f => [BTC, f]));
  assert.deepEqual(await page(cy, 0n, 200), []);

  // Switch controls consume a generation. Replays, stale controls and
  // refusals cannot keep an unattended account open.
  const set = (generation, seconds) => as(alice, 'cancel_after', generation, seconds);
  assert.equal(await set(0n, {some: 86_401}), 0);
  const wide = await control();
  assert.deepEqual([wide.generation, wide.seconds], [1n, 86_400]);
  assert.equal(await set(0n, null), 10);
  assert.deepEqual(await control(), wide);
  assert.equal(await set(1n, null), 0);
  assert.deepEqual(await control(), {...initial, through: wide.through, generation: 2n});
  assert.equal(await admin('pause', true), 0);
  assert.equal(await set(2n, {some: 0}), 0);
  const armed = await control();
  assert.deepEqual([armed.generation, armed.seconds], [3n, 5]);
  assert.equal(await admin('pause', false), 0);
  await advance(1000);
  const active = [bid(300n), bid(301n), bid(302n, {asset: SOL, amount: sol.unit, price: P})];
  assert.deepEqual(await batch(active), [0, 0, 0]);
  const placed = await control();
  assert.ok(placed.cutoff_ns > armed.cutoff_ns);
  assert.equal(placed.cutoff_ns, (await ticket(alice, 300n)).created_ns + 5n * SECOND);
  await advance(1000);
  assert.equal(await as(alice, 'cancel', 300n), 0);
  const refreshed = await control();
  assert.ok(refreshed.cutoff_ns > placed.cutoff_ns);
  assert.equal(refreshed.generation, 3n);
  await advance(1000);
  assert.deepEqual(await batch([...active, bid(303n, {amount: 0n})]), [0, 0, 0, 5]);
  assert.equal(await as(alice, 'cancel', 300n), 0);
  assert.deepEqual(await replace(alice, 13n, 20n, LOT), success, 'settled replacement is a replay');
  assert.equal(await set(2n, null), 10);
  assert.deepEqual(await control(), refreshed);
  assert.deepEqual(await control(bo), {...initial, through: refreshed.through});
  assert.equal(await admin('pause', true), 0);
  await advance(3200);
  assert.equal((await ticket(alice, 301n)).status, 1, 'a stale callback cannot fire early');
  await advance(1000);
  const fired = await control();
  assert.ok(fired.fired_ns >= refreshed.cutoff_ns);
  assert.deepEqual(fired, {...initial, through: refreshed.through, generation: 4n, fired_ns: fired.fired_ns});
  for (const [asset, key] of [[BTC, 301n], [SOL, 302n]]) {
    const t = await ticket(alice, key, asset);
    assert.deepEqual([t.status, t.held, t.filled], [4, 0n, 0n]);
    const view = await book(cy, asset);
    assert.deepEqual([view.orders, view.fills, view.bids], [[], [], []]);
  }
  assert.deepEqual(await balance(alice, USD), [remaining, 0n, lock]);
  assert.deepEqual(await balance(alice, BTC), [3n * LOT, 0n, 0n]);
  assert.deepEqual(await balance(bo, BTC), [coins - 4n * LOT, LOT, 0n]);
  assert.deepEqual(await balance(bo, USD), [99_950n + 84_915n + 89_910n, 0n, 0n]);
  assert.deepEqual(await as(alice, 'transfer_status', 902n), payout);
  assert.equal(await set(3n, {some: 5}), 10);
  assert.equal(await admin('pause', false), 0);
  assert.deepEqual(await batch([bid(304n)]), [0]);
  await advance(6000);
  const live = await ticket(alice, 304n);
  assert.equal(live.status, 1);
  assert.deepEqual(await control(), {...fired, through: live.id});

  // Bo's ask and Alice's bid are the only two live orders. Keep both
  // across a rollover, then compete for the last of 128 resting slots.
  const padding = Array.from({length: 125}, (_, i) => bid(1000n + BigInt(i)));
  for (let offset = 0; offset < padding.length; offset += 32) {
    const chunk = padding.slice(offset, offset + 32);
    assert.deepEqual(await batch(chunk), chunk.map(() => 0));
  }
  const fullThrough = live.id + BigInt(padding.length) + 1n;
  assert.ok(fullThrough > 128n);
  assert.equal((await control()).through, fullThrough - 1n);
  assert.deepEqual(await ticket(alice, 304n), live);
  assert.deepEqual(await statuses(alice, keys), receipts);
  assert.deepEqual(await statuses(bo, [13n, 100n, 131n]), seller);
  assert.deepEqual(await statuses(cy, keys), keys.map(() => null));
  assert.deepEqual(await page(alice, 0n, 200), [...one, ...rest]);
  // Historical successful replacements and conflicts stay distinguishable.
  // Refusing an archived destination key must not cancel the live order.
  assert.deepEqual(await replace(alice, 13n, 20n, LOT), success);
  assert.deepEqual(await replace(alice, 13n, 20n, LOT + 1n), conflict);
  assert.deepEqual(await replace(alice, 304n, 20n, LOT), conflict);
  assert.deepEqual(await ticket(alice, 304n), live);
  assert.deepEqual(await batch([bid(10n), bid(10n, {amount: LOT + 1n})]), [0, 10]);
  const last = [bid(2000n), bid(2001n)];
  assert.deepEqual(await batch(last), [0, 7]);
  assert.deepEqual(await batch(last), [0, 7]);
  assert.equal((await control()).through, fullThrough);
  const [accepted, refused] = await statuses(alice, [2000n, 2001n]);
  assert.equal(accepted.some.order.id, fullThrough);
  assert.equal(refused, null);
  const openCount = padding.length + 2;
  const finalHold = BigInt(openCount) * 90_090n;
  assert.deepEqual(await balance(alice, USD), [remaining - finalHold, finalHold, lock]);
  // Replay a watermark captured before the first compaction. Only Alice's
  // original bid closes. A new bid can now reuse the refused key.
  await cancel(0, live.id, 1);
  await cancel(0, live.id, 0);
  assert.deepEqual(await batch(last), [0, 0]);
  assert.equal((await ticket(alice, 2001n)).id, fullThrough + 1n);
  assert.deepEqual(await balance(alice, USD), [remaining - finalHold, finalHold, lock]);
  await cancel(0, fullThrough, openCount - 1);
  await cancel(0, fullThrough, 0);
  assert.deepEqual(await balance(alice, USD), [remaining - 90_090n, 90_090n, lock]);
  await cancel(0, fullThrough + 1n, 1);
  assert.deepEqual(await balance(alice, USD), [remaining, 0n, lock]);
  assert.equal((await ticket(bo, 100n)).held, LOT);
  assert.equal(await as(bo, 'cancel', 100n), 0);
  assert.equal(await as(alice, 'cancel_transfer', 902n), 0);
  assert.deepEqual(await balance(alice, USD), [remaining + lock, 0n, 0n]);
  assert.deepEqual(await balance(bo, BTC), [coins - 3n * LOT, 0n, 0n]);
  for (const [l, amount, fees] of [[usd, dollars, 412n], [btc, coins, 0n], [sol, 0n, 0n]]) {
    const a = await admin('reserves', l.asset);
    assert.deepEqual([a.valid, a.exact, a.actual, a.liabilities, a.fees, a.locked],
      [true, true, amount, amount, fees, 0n]);
    assert.equal(await l.reserve(), amount);
  }
  assert.deepEqual(await histories(), before, 'maker updates must not send ledger transfers');
  const result = {maxBatch: ladder.length, fills: (await page(alice, 0n, 200)).length,
    quoteFeeAtoms: 412, firedNs: String(fired.fired_ns), deadlineNs: String(cutoff)};
  console.log(JSON.stringify(result));
  return result;
}
