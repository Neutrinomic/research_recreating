// Fresh installed R-01..03 scenario. Run like verification/paths.mjs.
// The test specifies counterparties and slices before submitting each order.
// Its accounting uses positions, independently derived holds and ledger flows.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const SEED = 0x4d445831, PRICE = 100_000_000n, SECOND = 1_000_000_000n;
const USD = 0, BTC = 1, ETH = 2, BUY = 0, SELL = 1;
const LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const LIVE = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4, KILLED = 5;
const owners = [alice, bo, cy], A = 0, B = 1, C = 2;
const sum = values => values.reduce((a, b) => a + b, 0n);
const ceil = (n, d) => (n + d - 1n) / d;
const remaining = t => t.amount - t.filled;
const input = t => t.side === BUY ? USD : t.asset;
const command = t => ['order', t.asset, t.key, t.side, t.amount, t.price, t.kind, t.deadline_ns];

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const call = (i, ...args) => ctx.callAs(owners[i], baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const peers = await installLedgers(ctx, [cy]);
  assert.deepEqual(peers.map(p => p.decimals), [6, 8, 18, 8, 9]);
  const zeros = () => peers.map(() => 0n);
  const claims = owners.map(zeros), locked = owners.map(zeros), custody = zeros();
  const external = owners.map((_, i) => peers.map(p => i === C && p.asset > BTC ? 0n : p.initial));
  const nextBlock = [], orders = [], fills = [], created = new Map();
  let vault = 0n, treasury = 0n, checks = 0, payments = 0, deposits = 0;
  let state = SEED;
  function draw(n) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return BigInt(state % n);
  }
  for (const p of peers) {
    assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
    nextBlock.push(BigInt((await p.blocks()).length));
  }

  // Use unlimited integers, then round the quote once per execution. A
  // resting buy reserves its own limit rounded up, including the 10 bp cap.
  const value = (k, n, price) => [n * price * peers[USD].unit, PRICE * peers[k].unit];
  function hold(t) {
    if (t.status !== LIVE) return 0n;
    if (t.side === SELL) return remaining(t);
    return ceil(1001n * ceil(...value(t.asset, remaining(t), t.price)), 1000n);
  }
  function balance(i, k) {
    const held = sum(orders.filter(t => t.owner === i && input(t) === k).map(hold));
    const free = claims[i][k] - held - locked[i][k];
    assert.ok(free >= 0n, 'expected holds and payouts must be fully funded');
    return [free, held, locked[i][k]];
  }
  const protocol = k => k === USD ? vault + treasury : 0n;
  async function check(label) {
    const totals = zeros();
    for (const i of owners.keys()) {
      const {assets} = await call(i, 'wallet');
      assert.deepEqual(assets.map(a => [a.free, a.held, a.locked]),
        peers.map(p => balance(i, p.asset)), label + ' owner ' + i);
      for (const a of assets) totals[a.asset] += a.free + a.held + a.locked;
    }
    assert.deepEqual(totals.map((n, k) => n + protocol(k)), custody, label + ' liabilities');
    assert.deepEqual(await Promise.all(peers.map(p => p.reserve())), custody, label + ' ledger balances');
    ++checks;
  }
  async function audit() {
    for (const p of peers) {
      const k = p.asset, expected = custody[k];
      const a = await admin('reserve_status', k);
      assert.deepEqual([a.valid, a.exact, a.frozen, a.paused, a.actual, a.liabilities, a.floor,
        a.fees, a.locked, a.in_flight_debit, a.unresolved, a.pending_pushes],
        [true, true, false, false, expected, expected, expected, protocol(k),
          sum(locked.map(row => row[k])), 0n, 0, 0], p.symbol);
      const wallets = await Promise.all(owners.map(who => p.balance(who)));
      assert.deepEqual(wallets, external.map(row => row[k]), p.symbol + ' wallet debits and credits');
      assert.equal(sum(wallets) + expected, await p.actor.icrc1_total_supply());
      assert.equal(BigInt((await p.blocks()).length), nextBlock[k], p.symbol + ' unexpected ledger effect');
    }
  }

  // Each posted pull or payout must identify one real ICRC-3 block. Replaying
  // the command after a lost reply must leave that same receipt in place.
  async function post(i, p, key, amount, pull) {
    const k = p.asset, who = owners[i];
    assert.equal(await call(i, 'execute_transfer', key), 0);
    let t = await call(i, 'transfer_status', key);
    for (let n = 0; n < 50 && t.status === 2; ++n) {
      await pic.tick(2);
      t = await call(i, 'transfer_status', key);
    }
    assert.deepEqual([t.status, t.kind, t.asset, t.amount, t.fee, t.attempts, t.block],
      [4, pull ? 1 : 2, k, amount, p.fee, 1, nextBlock[k]++]);
    await checkReceipt(p, t.block, {from: pull ? who : canisterId, to: pull ? canisterId : who,
      key, amount, pull, created: t.created});
    assert.equal(await call(i, 'execute_transfer', key), 0);
    assert.deepEqual(await call(i, 'transfer_status', key), t);
    if (pull) {
      assert.equal((await p.allowance(who, key)).allowance, 0n);
      external[i][k] -= amount + 2n * p.fee;
      claims[i][k] += amount;
      custody[k] += amount;
    } else {
      external[i][k] += amount;
      locked[i][k] -= amount + p.fee;
      claims[i][k] -= amount + p.fee;
      custody[k] -= amount + p.fee;
      ++payments;
    }
    await check(p.symbol + (pull ? ' pull' : ' payout'));
  }
  const expiry = async () => await nowNs(pic) + 600n * SECOND;
  for (const p of peers) {
    const k = p.asset, key = 500n + BigInt(k);
    for (const i of k === USD ? [A, B, C] : [A, B]) {
      const amount = k === USD ? 500n * p.unit : p.unit;
      if (i === B) {
        const until = await expiry();
        assert.equal(await call(i, 'prepare_pull', k, amount, key, until), 0);
        assert.equal(await p.approve(owners[i], amount, key, until), nextBlock[k]++);
        await post(i, p, key, amount, true);
      } else {
        const block = await p.push(owners[i], amount, key);
        assert.equal(block, nextBlock[k]++);
        await checkReceipt(p, block, {from: owners[i], to: canisterId, key, amount, pull: false});
        // Received but unclaimed tokens are not an owner's spendable balance.
        const a = await admin('reserve_status', k);
        assert.deepEqual([a.valid, a.exact, a.actual, a.liabilities], [true, false, custody[k] + amount, custody[k]]);
        const claim = ['claim_push', k, amount, key, block];
        assert.equal(await call(i, ...claim), 0);
        assert.equal(await call(i, ...claim), 0);
        assert.equal(await call(i, 'claim_push', k, amount + 1n, key, block), 10);
        external[i][k] -= amount + p.fee;
        claims[i][k] += amount;
        custody[k] += amount;
        await check(p.symbol + ' push');
      }
      ++deposits;
    }
  }
  await audit();

  async function lockFree(i, p, key) {
    const k = p.asset, [debit] = balance(i, k);
    const amount = debit - p.fee, until = await expiry();
    assert.ok(amount > 0n);
    const reserve = n => call(i, 'prepare_withdraw', k, n, key, until);
    assert.equal(await reserve(amount + 1n), 6, 'one atom beyond the free balance');
    assert.equal(await reserve(amount), 0);
    assert.equal(await reserve(amount), 0);
    assert.equal(await reserve(amount - 1n), 10);
    locked[i][k] += debit;
    await check('exact spendable balance locked');
    return amount;
  }

  // Expected slices are supplied by the scenario, never read from a quote
  // or a book. Update each owner's total claim, then derive free from holds.
  async function fill(m, t, n) {
    assert.notEqual(m.owner, t.owner);
    assert.equal(m.asset, t.asset);
    assert.equal(m.status, LIVE);
    assert.equal(m.side, 1 - t.side);
    assert.ok(n > 0n && n <= remaining(m) && n <= remaining(t));
    assert.ok(t.side === BUY ? m.price <= t.price : m.price >= t.price);
    const k = t.asset, [num, den] = value(k, n, m.price);
    const gross = num / den, maker = gross * 5n / 10_000n, taker = gross * 10n / 10_000n;
    assert.ok(gross > 0n);
    const half = (maker + taker) / 2n;
    // The quote exposes the per-slice split. The reserve API exposes only
    // the combined protocol claim, so the two stored buckets are not observable.
    const q = await admin('spot_quote', k, t.side, n, m.price);
    assert.deepEqual([q.code, q.gross, q.maker_fee, q.taker_fee, q.vault, q.treasury],
      [0, gross, maker, taker, half, maker + taker - half]);
    vault += half;
    treasury += maker + taker - half;
    for (const [o, fee] of [[m, maker], [t, taker]]) {
      const sign = o.side === BUY ? 1n : -1n;
      claims[o.owner][k] += sign * n;
      claims[o.owner][USD] -= sign * gross + fee;
      o.filled += n;
      o.gross += gross;
      o.fee += fee;
      if (!remaining(o)) o.status = FILLED;
    }
    fills.push({id: BigInt(fills.length + 1), asset: k, m, t, amount: n, price: m.price, gross, maker, taker});
  }
  async function order(owner, asset, side, amount, price, opts = {}) {
    const id = BigInt(orders.length + 1);
    const t = {owner, asset, id, key: opts.key ?? id, side, amount, price, kind: opts.kind ?? LIMIT,
      deadline_ns: opts.until ?? 0n, status: LIVE, gross: 0n, fee: 0n, filled: 0n, route_peer: 0n};
    assert.ok(balance(owner, input(t))[0] >= hold(t));
    assert.equal(await call(owner, ...command(t)), 0, 'order ' + id);
    orders.push(t);
    for (const [maker, n] of opts.hits ?? []) await fill(maker, t, n);
    for (const old of opts.drop ?? []) old.status = CANCELLED;
    if (remaining(t)) t.status = opts.end ?? LIVE;
    await check('order ' + id);
    return t;
  }
  async function cancel(t) {
    assert.equal(await call(t.owner, 'cancel', t.key), t.status === FILLED ? 13 : 0);
    if (t.status === LIVE) t.status = CANCELLED;
    await check('cancel ' + t.id);
  }
  async function retry(t) {
    assert.equal(await call(t.owner, ...command(t)), 0);
    assert.equal(await call(t.owner, ...command({...t, amount: t.amount + 1n})), 10);
    await check('replay ' + t.id);
  }

  // Bind the immutable global execution ID, both private receipts and the
  // public tape to one taker timestamp. Re-read old receipts after refunds.
  async function book(k) {
    const market = orders.filter(t => t.asset === k), tape = fills.filter(f => f.asset === k);
    const books = [];
    for (const i of owners.keys()) {
      const b = await call(i, 'book', k);
      books.push(b);
      const own = market.filter(t => t.owner === i);
      assert.deepEqual(b.orders.map(({created_ns, ...o}) => o), own.map(t => {
        const {owner, asset, ...o} = t;
        return {...o, held: hold(t), remaining: remaining(t)};
      }), 'receipts for owner ' + i);
      for (const o of b.orders) {
        if (!created.has(o.id)) created.set(o.id, o.created_ns);
        assert.equal(o.created_ns, created.get(o.id));
      }
      for (const [side, levels] of [[BUY, b.bids], [SELL, b.asks]]) {
        const depth = new Map();
        for (const t of market.filter(t => t.side === side && t.status === LIVE)) {
          depth.set(t.price, (depth.get(t.price) ?? 0n) + remaining(t));
        }
        assert.deepEqual(levels.map(l => [l.price, l.amount]),
          [...depth].sort(([x], [y]) => Number(side === BUY ? y - x : x - y)));
      }
    }
    for (const [i, b] of books.entries()) {
      const own = tape.filter(f => f.m.owner === i || f.t.owner === i);
      assert.deepEqual(b.fills.map(f => ({...f})), own.map(f => {
        const maker = f.m.owner === i, o = maker ? f.m : f.t;
        return {id: f.id, key: o.key, side: o.side, maker, amount: f.amount, price: f.price,
          gross: f.gross, fee: maker ? f.maker : f.taker, at_ns: created.get(f.t.id)};
      }));
    }
    const publicData = await admin('market_data', k, 0n, 0n, 100, 60);
    assert.equal(publicData.code, 0);
    assert.deepEqual(publicData.trades.map(f => ({...f})), tape.map(f =>
      ({id: f.id, amount: f.amount, price: f.price, at_ns: created.get(f.t.id)})));
    assert.equal(publicData.volume_24h, sum(tape.map(f => f.gross)));
    for (const {m, t} of tape) {
      assert.ok(created.get(m.id) <= created.get(t.id));
      if (m.deadline_ns) assert.ok(created.get(t.id) < m.deadline_ns);
    }
  }

  // One odd fee atom. Then a trade leaving a one-atom ckETH tail worth
  // less than one quote atom. Only the unpayable tail should be released.
  for (const [k, n, tail] of [[BTC, 1001n, 0n], [ETH, 10_000_000_000n, 1n]]) {
    const price = 100n * PRICE;
    if (tail) assert.equal(await call(A, 'order', k, 99n, SELL, tail, price, LIMIT, 0n), 5);
    const maker = await order(A, k, SELL, n + tail, price);
    await order(B, k, BUY, n, price, {kind: FOK, hits: [[maker, n]], drop: tail ? [maker] : []});
    await book(k);
  }
  assert.deepEqual([vault, treasury], [0n, 1n]);

  for (const p of peers.slice(1)) {
    const k = p.asset, lot = p.unit / (24n + draw(16)) + draw(997);
    const slice = lot / (3n + draw(9)) + draw(23);
    const mid = (80n + draw(130)) * PRICE + draw(100_000_000);
    const step = PRICE + draw(10_000_000);
    // Worse price first, then equal prices from different owners, then a
    // better late quote. The first two owners deliberately share a key.
    const worse = await order(A, k, SELL, 2n * lot, mid + step);
    const first = await order(B, k, SELL, 2n * lot, mid, {kind: POST, key: worse.key});
    const second = await order(A, k, SELL, 3n * lot, mid);
    const best = await order(B, k, SELL, lot, mid - step);
    const key = 600n + BigInt(k);
    const amount = await lockFree(A, p, key);
    assert.equal(await call(A, 'order', k, 400n, SELL, lot, mid, LIMIT, 0n), 6);
    await audit();
    if (k === BTC) {
      await post(A, p, key, amount, false);
    } else {
      assert.equal(await call(A, 'cancel_transfer', key), 0);
      assert.equal(await call(A, 'cancel_transfer', key), 0);
      locked[A][k] -= amount + p.fee;
      await check('cancel payout');
    }
    await order(C, k, BUY, lot, mid, {kind: POST, end: KILLED});
    await order(C, k, BUY, 6n * lot + 1n, mid, {kind: FOK, end: KILLED});
    await book(k);
    const buy = await order(C, k, BUY, 4n * lot + slice, mid, {
      kind: IOC, hits: [[best, lot], [first, 2n * lot], [second, lot + slice]],
    });
    await retry(buy);
    await cancel(first);
    assert.equal(await call(B, 'cancel', second.key), 8);
    await cancel(second);
    const reused = await order(A, k, SELL, remaining(second), mid + 2n * step);
    await cancel(second);
    // An unfillable FOK cannot remove self quotes. A successful IOC
    // skips both of them and pays only the independent counterparty.
    await order(A, k, BUY, lot, mid + 2n * step, {kind: FOK, end: KILLED});
    await book(k);
    const other = await order(B, k, SELL, lot, mid + 2n * step);
    await order(A, k, BUY, lot + 1n, mid + 2n * step, {
      kind: IOC, hits: [[other, lot]], drop: [worse, reused], end: CANCELLED,
    });

    // Reverse the direction. At four seconds a timed buy partially fills.
    // The remaining hold must disappear once, before a later sell can trade.
    const lower = await order(A, k, BUY, 2n * lot, mid - step);
    const earlier = await order(B, k, BUY, lot, mid);
    const until = await nowNs(pic) + 5n * SECOND;
    const timed = await order(A, k, BUY, 2n * lot, mid, {until});
    const higher = await order(B, k, BUY, lot, mid + step);
    await pic.advanceTime(4000);
    const sell = await order(C, k, SELL, 2n * lot + slice, mid, {
      kind: FOK, hits: [[higher, lot], [earlier, lot], [timed, slice]],
    });
    await cancel(lower);
    await book(k);
    await pic.advanceTime(2000);
    timed.status = EXPIRED;
    await order(C, k, SELL, lot, mid, {kind: IOC, end: CANCELLED});
    await cancel(timed);
    await retry(timed);
    await retry(sell);
    await book(k);
    await audit();
  }
  assert.equal(orders.filter(t => t.status === LIVE).length, 0);
  // Fixed totals for this seed, calculated separately from the seven
  // prescribed slices per market and the two small-quantity fixtures.
  assert.deepEqual([orders.length, fills.length, vault, treasury], [72, 30, 85_187n, 85_200n]);
  assert.deepEqual(claims.map(row => row[USD]), [499_738_758n, 530_120_781n, 469_970_074n]);

  // Drain all three owners, including proceeds on ledgers where the third
  // owner never deposited. No subsequent retry may restore a spent claim.
  for (const p of peers) {
    const key = 700n + BigInt(p.asset);
    for (const i of owners.keys()) {
      const amount = await lockFree(i, p, key);
      await post(i, p, key, amount, false);
    }
    assert.equal(custody[p.asset], protocol(p.asset));
  }
  for (const t of orders.filter(t => t.status === CANCELLED || t.status === EXPIRED)) {
    assert.equal(await call(t.owner, 'cancel', t.key), 0);
  }
  for (const p of peers.slice(1)) await book(p.asset);
  await check('all claims paid and cancellations replayed');
  await audit();
  assert.deepEqual(claims, owners.map(zeros));
  assert.deepEqual([deposits, payments], [11, 16]);
  const result = {seed: SEED, owners: owners.length, ledgers: peers.length, deposits, payments,
    checks, orders: orders.length, fills: fills.length, vaultAtoms: String(vault),
    treasuryAtoms: String(treasury), remainingCustomerClaims: 0};
  console.log(JSON.stringify(result));
  return result;
}
