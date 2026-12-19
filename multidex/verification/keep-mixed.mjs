// Same-image KEEP with two partially filled orders, two owners and two
// market books. Use the same isolated copy and links as keep-capacity.mjs.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ETH = 2, BUY = 0, SELL = 1;
const LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4;
const E8 = 100_000_000n, SECOND = 1_000_000_000n;
const owners = [alice, bo], cash = 250_000_000n;
const payoutKey = 50n, boDebit = 1_000_000n, aliceDebit = 28_784_000n;
const ceil = (n, d) => (n + d - 1n) / d;
const sum = values => values.reduce((a, b) => a + b, 0n);
const order = (asset, key, side, size, price, kind = LIMIT, until = 0n) =>
  ['order', asset, key, side, size, price * E8, kind, until];

function client(ctx, image, ledgers) {
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const status = who => as(who, 'transfer_status', payoutKey);
  const histories = () => Promise.all(ledgers.map(l => l.blocks()));
  const snapshots = async () => Promise.all(owners.map(async who => {
    const {now, ...wallet} = await as(who, 'wallet');
    const books = await Promise.all([BTC, ETH].map(async asset => {
      const {now_ns, ...book} = await as(who, 'book', asset);
      return book;
    }));
    return {wallet, books, transfers: await as(who, 'my_transfers')};
  }));
  return {as, admin, status, histories, snapshots, ledgers, pic: ctx.pic, canisterId: ctx.canisterId};
}

// Check each receipt against the actual ICRC-3 transfer and its external
// account delta. A successful dispatch alone does not count as settlement.
async function pay(app, who, debit) {
  const usd = app.ledgers[USD], before = await app.status(who);
  const external = await usd.balance(who), index = BigInt((await usd.blocks()).length);
  assert.deepEqual([before.status, before.kind, before.asset, before.amount, before.fee, before.attempts],
    [1, 2, USD, debit - usd.fee, usd.fee, 0]);
  assert.equal(await app.as(who, 'execute_transfer', payoutKey), 0);
  let t = await app.status(who);
  for (let i = 0; i < 50 && t.status === 2; i++) {
    await app.pic.tick(2);
    t = await app.status(who);
  }
  assert.deepEqual({...t}, {...before, status: 4, attempts: 1, block: index});
  await checkReceipt(usd, index, {from: app.canisterId, to: who, key: payoutKey,
    amount: debit - usd.fee, created: before.created, pull: false});
  assert.equal(await usd.balance(who), external + debit - usd.fee);
  assert.equal(BigInt((await usd.blocks()).length), index + 1n);
  return t;
}

// R-02. Recompute the buy ceiling and fee cap from every remaining quantity.
// The only exception to a terminal ticket having zero hold is the expired
// bid awaiting its first maintenance turn while SDK dispatch is stopped.
function checkHolds(app, rows, unserved = false) {
  const usd = app.ledgers[USD];
  for (const {wallet, books} of rows) {
    const held = app.ledgers.map(() => 0n);
    for (const book of books) for (const t of book.orders) {
      assert.equal(t.remaining, t.amount - t.filled);
      let reserve = 0n;
      if (t.status === OPEN || (unserved && t.status === EXPIRED && t.key === 12n)) {
        const base = app.ledgers[book.asset];
        const quote = ceil(t.remaining * t.price * usd.unit, base.unit * E8);
        reserve = t.side === SELL ? t.remaining : quote + ceil(quote, 1_000n);
      }
      assert.equal(t.held, reserve, 'wrong collateral for order ' + t.key);
      held[t.side === BUY ? USD : book.asset] += reserve;
    }
    assert.deepEqual(wallet.assets.map(a => a.held), held);
  }
}

// The first two trades cost Alice 100.100 and 10.005 ckUSDC. Bo receives
// 99.950 and 9.990 before withdrawing one dollar including its ledger fee.
// Compare absolute positions as well as equality of reserves and liabilities.
async function check(app, {expired = false, cancelled = false, traded = false, paid = false} = {}) {
  const rows = await app.snapshots(), [, btc, eth] = app.ledgers;
  checkHolds(app, rows);
  const reserved = (expired ? 0n : 101_101_000n) + (cancelled ? 0n : 10_010_000n);
  const expected = [
    [[111_111_000n - reserved - (traded ? 102_102_000n : 0n), reserved, paid ? 0n : aliceDebit],
      [traded ? 2n * btc.unit : btc.unit, 0n, 0n], [eth.unit / 4n, 0n, 0n]],
    [[108_940_000n + (traded ? 101_949_000n : 0n), 0n, 0n],
      [0n, traded ? 0n : btc.unit, 0n], [3n * eth.unit / 4n, 0n, 0n]],
  ];
  for (const [i, {wallet, books}] of rows.entries()) {
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      [...expected[i], [0n, 0n, 0n], [0n, 0n, 0n]]);
    const fills = books.flatMap(b => b.fills).sort((a, b) => Number(a.id - b.id));
    const expectedFills = i === 0
      ? [[1n, 12n, false, btc.unit, 100_000_000n, 100_000n], [2n, 14n, true, eth.unit / 4n, 10_000_000n, 5_000n]]
      : [[1n, 11n, true, btc.unit, 100_000_000n, 50_000n], [2n, 15n, false, eth.unit / 4n, 10_000_000n, 10_000n]];
    if (traded) expectedFills.push([3n, i ? 13n : 16n, !!i, btc.unit, 102_000_000n, i ? 51_000n : 102_000n]);
    assert.deepEqual(fills.map(f => [f.id, f.key, f.maker, f.amount, f.gross, f.fee]), expectedFills);
    for (const f of fills) assert.equal(f.side, i ? SELL : BUY);
  }
  const custody = [cash - boDebit - (paid ? aliceDebit : 0n), 2n * btc.unit, eth.unit, 0n, 0n];
  let revision;
  for (const p of app.ledgers) {
    const k = p.asset, total = custody[k], fees = k === USD ? (traded ? 318_000n : 165_000n) : 0n;
    const positions = rows.map(r => r.wallet.assets[k]);
    const locked = sum(positions.map(a => a.locked));
    assert.equal(sum(positions.map(a => a.free + a.held + a.locked)) + fees, total);
    assert.equal(await p.reserve(), total);
    const r = await app.admin('reserve_status', k);
    revision ??= r.revision;
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.floor,
      r.locked, r.fees, r.unresolved, r.in_flight_debit, r.pending_pushes],
      [revision, true, true, false, total, total, total, locked, fees, 0, 0n, 0]);
    const outside = await Promise.all(owners.map(who => p.balance(who)));
    assert.equal(sum(outside) + total, await p.actor.icrc1_total_supply());
  }
  return {rows, revision};
}

export async function seed(ctx) {
  const ledgers = await installLedgers(ctx), [usd, btc, eth] = ledgers;
  const app = client(ctx, ctx.baseline, ledgers);
  const {as, admin, pic} = app;
  for (const p of ledgers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [who, p, amount] of [[alice, usd, cash], [bo, btc, 2n * btc.unit], [bo, eth, eth.unit]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: ctx.canisterId, amount, key, pull: false});
    assert.equal(await as(who, 'claim_push', p.asset, amount, key, block), 0);
  }
  const now = await nowNs(pic), cutoff = now + 60n * SECOND, until = now + 600n * SECOND;
  const partial = order(BTC, 12n, BUY, 2n * btc.unit, 101n, LIMIT, cutoff);
  const other = order(ETH, 14n, BUY, eth.unit / 2n, 40n);
  assert.equal(await as(bo, ...order(BTC, 11n, SELL, btc.unit, 100n, POST)), 0);
  assert.equal(await as(alice, ...partial), 0);
  assert.equal(await as(bo, ...order(BTC, 13n, SELL, btc.unit, 102n, POST)), 0);
  assert.equal(await as(alice, ...other), 0);
  assert.equal(await as(bo, ...order(ETH, 15n, SELL, eth.unit / 4n, 40n, IOC)), 0);

  // Both principals use the same numeric key. One withdrawal has already
  // posted. The other locks all free quote, leaving both order holds intact.
  const prepare = (who, debit) => as(who, 'prepare_withdraw', USD, debit - usd.fee, payoutKey, until);
  assert.equal(await prepare(bo, boDebit), 0);
  const terminal = await pay(app, bo, boDebit);
  assert.equal(await prepare(alice, aliceDebit + 1n), 6);
  assert.equal(await prepare(alice, aliceDebit), 0);
  const pending = await app.status(alice);
  assert.equal(pending.status, 1);
  assert.equal(await as(alice, ...order(BTC, 16n, BUY, 1n, 100n)), 6);
  assert.equal(await admin('pause', true), 0);
  const {rows, revision} = await check(app);
  const [bid, otherBid] = rows[0].books.map(b => b.orders[0]);
  assert.deepEqual([bid.status, bid.deadline_ns, bid.filled, bid.held, otherBid.status, otherBid.filled, otherBid.held],
    [OPEN, cutoff, btc.unit, 101_101_000n, OPEN, eth.unit / 4n, 10_010_000n]);
  const blocks = await app.histories();
  const drain = await admin('set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks], [true, 0n, 0]);
  await pic.advanceTime(61_000);
  await pic.tick(2);
  const saved = await app.snapshots();
  checkHolds(app, saved, true);
  assert.deepEqual(saved.map(r => r.wallet), rows.map(r => r.wallet));
  assert.equal(saved[0].books[0].orders[0].status, EXPIRED);
  for (const r of saved) assert.deepEqual(r.books[0].bids, []);
  return {ledgers, blocks, saved, revision, terminal, pending, partial, other};
}

export async function verify(ctx) {
  const {state: s, current, previous, pic} = ctx;
  assert.equal(ctx.step, 1);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  const app = client(ctx, current, s.ledgers), old = client(ctx, previous, s.ledgers);
  const {as, admin} = app;
  const [, btc] = s.ledgers;
  // No trading ingress can trigger a sweep before these read-only snapshots.
  await pic.tick(8);
  const saved = s.saved, cashRow = saved[0].wallet.assets[USD];
  cashRow.free += 101_101_000n;
  cashRow.held -= 101_101_000n;
  saved[0].books[0].orders[0].held = 0n;
  assert.deepEqual(await app.snapshots(), saved);
  assert.deepEqual(await old.snapshots(), saved);
  assert.equal(saved[0].wallet.paused, true);
  assert.deepEqual(await app.histories(), s.blocks);
  const expired = {expired: true};
  assert.equal((await check(app, expired)).revision, s.revision + 1n);
  assert.deepEqual(await app.status(alice), s.pending);
  assert.deepEqual(await app.status(bo), s.terminal);
  assert.equal(await as(cy, 'execute_transfer', payoutKey), 4);
  assert.equal(await old.as(bo, 'execute_transfer', payoutKey), 0);
  assert.equal(await as(bo, 'reconcile', payoutKey, s.terminal.block), 0);
  assert.equal(await as(bo, 'cancel', 14n), 8);
  assert.equal(await as(alice, 'cancel', 12n), 0);
  assert.equal(await old.as(alice, ...s.partial), 0);
  assert.deepEqual(await app.snapshots(), saved);

  // Only the owner can release the live ETH bid. Repeated cancellation of
  // either old bid cannot credit cash already assigned to another trade.
  assert.equal(await as(alice, 'cancel', 14n), 0);
  assert.equal(await old.as(alice, 'cancel', 14n), 0);
  const cancelled = {...expired, cancelled: true};
  const after = await check(app, cancelled);
  assert.equal(after.revision, s.revision + 2n);
  assert.equal(after.rows[0].books[1].orders[0].status, CANCELLED);
  assert.equal(await admin('pause', false), 0);
  // The actual ask is 102. A limit of 112 still needs a 112.112 maximum
  // debit, which would consume locked payment funds and must be refused.
  const reopened = await app.snapshots();
  assert.equal(await as(alice, ...order(BTC, 16n, BUY, btc.unit, 112n, FOK)), 6);
  assert.deepEqual(await app.snapshots(), reopened);
  const next = order(BTC, 16n, BUY, btc.unit, 102n, FOK);
  assert.equal(await as(alice, ...next), 0);
  const traded = {...cancelled, traded: true};
  const resumed = await check(app, traded);
  for (const row of resumed.rows) {
    const end = row.books[0].orders.at(-1);
    assert.deepEqual([end.status, end.filled, end.remaining, end.held], [FILLED, btc.unit, 0n, 0n]);
  }
  for (const command of [s.partial, s.other, next, ['cancel', 12n], ['cancel', 14n]]) {
    assert.equal(await old.as(alice, ...command), 0);
  }
  assert.deepEqual(await app.snapshots(), resumed.rows);
  assert.deepEqual(await app.histories(), s.blocks);
  assert.deepEqual(await app.status(alice), s.pending);

  const paid = await pay(app, alice, aliceDebit);
  assert.equal(paid.created, s.pending.created);
  const final = {...traded, paid: true};
  const settled = await check(app, final), blocks = await app.histories();
  assert.deepEqual(blocks.slice(1), s.blocks.slice(1));
  assert.deepEqual(blocks[USD].slice(0, -1), s.blocks[USD]);
  for (const [who, t, wrong] of [[alice, paid, s.terminal], [bo, s.terminal, paid]]) {
    assert.equal(await old.as(who, 'execute_transfer', payoutKey), 0);
    assert.equal(await as(who, 'reconcile', payoutKey, t.block), 0);
    assert.equal(await as(who, 'reconcile', payoutKey, wrong.block), 15);
    assert.deepEqual(await app.status(who), t);
  }
  await pic.tick(8);
  assert.deepEqual(await check(app, final), settled);
  assert.deepEqual(await app.histories(), blocks);
  return 'KEEP released the expired BTC hold and retained the ETH bid and withdrawal lock. Cancellation and a new fill succeeded. Each owner received one payout despite retries.';
}
