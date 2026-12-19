// D-06. One continuous local installation. Compare price decisions with
// independently calculated limits, wallet atoms and the five ledger histories.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1;
const S = 1_000_000_000n, LOT = 100_000_000n, TEN = 10n * LOT, NINE = 9n * LOT;
const LOWER = 990_000_000n, CAP = 1_050_000_000n, WIDE = 1_060_000_000n;
const POOL = 15_000_000n, LOCK = 501_000n, CASH = 20_019_999n + POOL + LOCK;
const BID = 9_009_000n, GROSS = 10_000_000n, TAKER = GROSS / 1000n, MAKER = GROSS / 2000n;
const owners = [alice, bo], reporters = Array.from({length: 9}, (_, i) => identity(40 + i));

// Use unbounded products, unlike the bounded Rust comparisons. The wide
// interval applies to both sides even before any opposite quote exists.
function band({side, price, mark, touch}) {
  if (price > mark * 100n) return 24;
  if (price * 100n < mark) return 25;
  const crosses = touch !== 0n && (side === BUY ? price >= touch : price <= touch);
  return crosses && (price * 20n < mark * 19n || price * 20n > mark * 21n) ? 26 : 0;
}

function request(r, legacy = false) {
  const {old_key, parent_id, waiting, key, asset, side, amount, price, epoch,
    deadline_ns, extended, round, mark, touch} = r;
  if (parent_id) {
    const terms = [old_key, parent_id, waiting, key, asset, side, amount, price, epoch, deadline_ns, extended];
    return legacy ? ['replace_with_stage', ...terms] :
      ['replace_with_stage_guarded', ...terms, round, mark, touch];
  }
  return legacy ? ['replace_order', old_key, key, amount, price, deadline_ns] :
    ['replace_guarded', old_key, key, asset, side, amount, price, deadline_ns, epoch, round, mark, touch];
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const roles = [sender, canisterId, ...owners, ...reporters, Principal.anonymous()];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0, cmd.join(' '));
  const snapshot = who => call(who, 'account_snapshot');
  const revision = async () => (await snapshot(alice)).revision;
  const ticket = async (who, key) => (await call(who, 'order_status', [key]))[0]?.some.order ?? null;
  const stage = (who, key) => call(who, 'stage_status', key);
  const evidence = async (who, key) => ({...await call(who, 'guard_evidence', key)});
  const receipt = async (who, r) =>
    ({...await call(who, r.parent_id ? 'stage_replacement' : 'replacement_receipt', r.key)});
  const order = (who, key, side, price, until = 0n) => ok(who, 'order', BTC, key, side, LOT, price, 0, until);
  const peers = await installLedgers(ctx), [usd] = peers;
  assert.equal(peers.length, 5);
  const deposits = peers.map(p => p.asset === USD ? CASH : p.asset === BTC ? 2n * LOT : p.unit);
  for (const p of peers) {
    await ok(sender, 'configure', p.asset, p.canisterId.toUint8Array());
    for (const who of owners) {
      const key = BigInt(900 + p.asset), amount = deposits[p.asset];
      const block = await p.push(who, amount, key);
      await checkReceipt(p, block, {from: who, to: canisterId, amount, key, pull: false});
      await ok(who, 'claim_push', p.asset, amount, key, block);
    }
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await histories();
  await ok(alice, 'prepare_withdraw', USD, LOCK - usd.fee, 910n, await nowNs(pic) + 600n * S);
  const payment = await call(alice, 'transfer_status', 910n);
  assert.deepEqual([payment.status, payment.attempts, payment.amount + payment.fee], [1, 0, LOCK]);
  assert.equal((await call(alice, 'create_pool', 911n, 'Guard', false)).pool_id, 1n);
  assert.equal((await call(alice, 'fund_pool', 912n, 1n, POOL)).code, 0);
  let cash = POOL, traded = false;

  async function wallets(bid = 0n, ask = 0n) {
    for (const who of owners) {
      const assets = deposits.map(n => [n, 0n, 0n]);
      if (who === alice) {
        assets[USD] = [CASH - cash - LOCK - bid - (traded ? GROSS + TAKER : 0n), bid, LOCK];
        if (traded) assets[BTC][0] += LOT;
        const pool = await call(who, 'pool_account');
        assert.deepEqual([pool.cash, pool.free, pool.held, pool.locked], [cash, ...assets[USD]]);
        assert.deepEqual(await call(who, 'transfer_status', 910n), payment);
      } else {
        assets[BTC] = [deposits[BTC] - ask - (traded ? LOT : 0n), ask, 0n];
        if (traded) assets[USD][0] += GROSS - MAKER;
      }
      const account = await snapshot(who);
      assert.deepEqual(account.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]), assets);
      const tape = (await call(who, 'my_fills', 0n, 10)).map(({fill: f}) =>
        [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee]);
      const fill = who === alice ? [1n, 21n, BUY, false, LOT, TEN, GROSS, TAKER] :
        [1n, 14n, SELL, true, LOT, TEN, GROSS, MAKER];
      assert.deepEqual(tape, traded ? [fill] : []);
    }
  }

  // State changes in timed cases come from explicit updates. A delayed
  // worker must never be needed to make a past quote disappear from review.
  let pause = await call(sender, 'set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; i++) {
    await pic.tick(2);
    pause = await call(sender, 'set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks, pause.pending_call_callbacks], [true, 0, 0n]);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  const time = sec => BigInt(start + sec * 1000) * 1_000_000n;
  // A tick makes the new time visible to queries. Skip that tick for
  // the first observation update to land on the exact boundary itself.
  const at = async sec => { await pic.setTime(start + sec * 1000); await pic.tick(1); };
  const publish = async (asset, round, price, observeAt = null) => {
    await ok(sender, 'begin_prices', asset, 1n, round);
    if (observeAt !== null) await pic.setTime(start + observeAt * 1000);
    for (let slot = 0; slot < 5; slot++) {
      await ok(reporters[slot], 'report_price', asset, 1n, round, slot, price);
    }
    const m = await call(alice, 'market_mark', asset);
    const sample = await call(bo, 'price_sample', asset, 1n, round);
    assert.deepEqual([m.epoch, m.published, m.source, m.price, m.observed_ns, m.applied_ns],
      [1n, round, 1, price, sample.arrivals[0], sample.closed_ns]);
    assert.ok(m.dispatch_ns < m.observed_ns && m.observed_ns <= m.applied_ns);
    return m;
  };
  const configure = epoch => ok(sender, 'configure_prices', epoch, reporters.map(p => p.toUint8Array()));
  const enable = (who, epoch = 1n) => call(who, 'enable_test_price_guard', epoch);
  const quote = async (side, price) => ({...await call(alice, 'price_guard', BTC, side, price)});
  let market;
  async function review(side, price, touch) {
    const q = await quote(side, price);
    const expected = {rule: 2, asset: BTC, side, price, epoch: 1n, round: market.published,
      mark: market.price, touch, observed_ns: market.observed_ns, applied_ns: market.applied_ns,
      source: 1, now_ns: q.now_ns, conversion: 1};
    assert.deepEqual(q, {...expected, code: band(expected)});
    assert.ok(q.applied_ns <= q.now_ns && q.now_ns - q.observed_ns <= 180n * S);
    return q;
  }
  const immediate = (old_key, key, q) => ({old_key, key, amount: LOT, deadline_ns: 0n, ...q});
  const staged = (old_key, key, q, waiting, parent_id, deadline_ns) =>
    ({...immediate(old_key, key, q), waiting, parent_id, deadline_ns, extended: false});

  async function reject(who, r, code, legacy = false, sweeps = 0n) {
    const before = await revision();
    const result = await call(who, ...request(r, legacy));
    assert.deepEqual([result.code, result.cancelled, r.parent_id ? result.parked : result.placed],
      [code, false, false]);
    assert.equal((await receipt(who, r)).cancelled, false);
    assert.equal((await evidence(who, r.key)).rule, 0);
    assert.equal(await revision(), before + sweeps);
    return result.code;
  }

  const decisions = [];
  async function decide(who, r, code) {
    const before = await revision();
    const {old_key, key, asset, side, amount, price, deadline_ns, waiting, parent_id, epoch, extended} = r;
    const result = {...await call(who, ...request(r))};
    const stored = await receipt(who, r);
    const {when_ns} = stored;
    assert.ok(when_ns >= r.now_ns);
    const common = {code, key, rule: 2, old_key, asset, side, amount, price, deadline_ns,
      cancelled: true, revision: before + 1n, when_ns};
    if (parent_id) {
      const successor = await stage(who, key);
      const sequence = code ? 0n : successor.sequence;
      assert.deepEqual(stored, {...common, parent_id, waiting, parked: !code, epoch, extended, sequence});
      assert.deepEqual(result, stored);
      assert.equal(await ticket(who, key), null);
      if (code) assert.equal(successor.code, 8);
      else {
        assert.ok(sequence > parent_id);
        assert.deepEqual([successor.status, successor.created_ns, successor.price, successor.reserved],
          [17, when_ns, CAP, 10_510_500n]);
      }
    } else {
      assert.deepEqual(stored, {...common, placed: !code});
      assert.deepEqual(result, {code, cancelled: true, placed: !code});
      if (code) assert.equal(await ticket(who, key), null);
    }
    if (waiting) {
      const old = await stage(who, old_key);
      assert.deepEqual([old.status, old.final_ns], [20, when_ns]);
    } else {
      const old = await ticket(who, old_key);
      assert.deepEqual([old.status, old.held], [3, 0n]);
    }
    // The guard records the band result only. A passing price may still
    // have a refused funding decision under the same request key.
    const expected = {code: band(r), rule: 2, asset, side, price, epoch, round: r.round,
      mark: r.mark, touch: r.touch, observed_ns: r.observed_ns, applied_ns: r.applied_ns,
      source: r.source, now_ns: when_ns, conversion: 1};
    assert.deepEqual(await evidence(who, key), expected);
    assert.equal((await evidence(who === alice ? bo : alice, key)).rule, 0);
    assert.equal((await evidence(sender, key)).code, 1);
    assert.equal((await evidence(Principal.anonymous(), key)).code, 1);
    assert.equal(await revision(), before + 1n);
    decisions.push({who, r, result, stored, expected});
    return code;
  }
  async function replay({who, r, result, stored, expected}, checkTerms = false) {
    const before = await revision();
    assert.deepEqual({...await call(who, ...request(r))}, result);
    if (checkTerms) {
      for (const field of ['amount', 'price', 'deadline_ns', 'epoch', 'round', 'mark', 'touch']) {
        const conflict = await call(who, ...request({...r, [field]: r[field] + 1n}));
        assert.deepEqual([conflict.code, conflict.cancelled], [10, false], field);
      }
      const wrongMethod = await call(who, ...request(r, true));
      assert.deepEqual([wrongMethod.code, wrongMethod.cancelled], [10, false]);
    }
    assert.deepEqual(await receipt(who, r), stored);
    assert.deepEqual(await evidence(who, r.key), expected);
    assert.equal(await revision(), before);
  }

  await configure(1n);
  await order(alice, 10n, BUY, 8n * LOT);
  const legacyCall = ['replace_order', 10n, 11n, LOT, NINE, 0n];
  const oldDecision = {...await call(alice, ...legacyCall)};
  assert.deepEqual(oldDecision, {code: 0, cancelled: true, placed: true});
  const oldReceipt = await receipt(alice, {key: 11n});
  assert.equal(oldReceipt.rule, 1);
  const parent = await ticket(alice, 11n);
  await wallets(BID);
  const base = await revision();
  await at(0);
  market = await publish(BTC, 1n, TEN);
  await publish(2, 1n, 11n * LOT);
  await publish(3, 1n, 12n * LOT);
  assert.equal(await enable(sender), 22);
  await publish(4, 1n, 13n * LOT);
  assert.equal(await enable(alice), 1);
  assert.equal(await enable(sender, 2n), 22);
  assert.equal((await quote(BUY, TEN)).rule, 0);
  const pending = {asset: BTC, side: BUY, price: TEN, epoch: 1n, round: 1n, mark: TEN, touch: 0n};
  await reject(alice, immediate(11n, 12n, pending), 23);
  await reject(alice, staged(11n, 12n, pending, false, parent.id, time(14)), 23);
  assert.deepEqual(await ticket(alice, 11n), parent);
  assert.equal(await revision(), base);
  assert.equal(await enable(sender), 0);
  assert.equal(await enable(sender), 0);
  assert.deepEqual({...await call(alice, ...legacyCall)}, oldDecision);
  const oldTerms = immediate(10n, 11n, {...pending, price: NINE});
  assert.deepEqual({...await call(alice, ...request(oldTerms))}, {code: 10, cancelled: false, placed: false});
  assert.equal((await evidence(alice, 11n)).rule, 0);
  assert.equal(await revision(), base + 1n);

  // The original review remains in band with no seller. A new ask changes
  // it to crossing. A later round with the same mark also needs consent.
  const proposal = staged(11n, 12n, await review(BUY, WIDE, 0n), false, parent.id, time(14));
  const legacy = [await reject(alice, {...proposal, parent_id: 0n}, 23, true),
    await reject(alice, proposal, 23, true)];
  await order(bo, 14n, SELL, TEN);
  await reject(alice, proposal, 23);
  const crossing = {...proposal, ...await review(BUY, WIDE, TEN)};
  assert.equal(crossing.code, 26);
  await at(3);
  market = await publish(BTC, 2n, TEN);
  await reject(alice, crossing, 23);
  const accepted = {...crossing, ...await review(BUY, WIDE, TEN), amount: 2n * LOT};
  await reject(alice, {...accepted, mark: TEN + 1n}, 23);
  assert.deepEqual(await ticket(alice, 11n), parent);
  await wallets(BID, LOT);
  // Even the released wallet cannot cover this quantity. Price wins first.
  assert.ok(accepted.amount * WIDE / (100n * LOT) > CASH - LOCK - cash);
  const outside = await decide(alice, accepted, 26);
  await wallets(0n, LOT);

  // At the inclusive 5% boundary, replace a waiting bid. A subsequent
  // publication makes this submitted limit out of band for new orders.
  // Release must still use the already approved terms and maker price.
  await ok(alice, 'stage_limit', BTC, 20n, BUY, LOT, NINE, 1n, time(16));
  const waiting = await stage(alice, 20n);
  const limit = staged(20n, 21n, await review(BUY, CAP, TEN), true, waiting.sequence, time(18));
  assert.equal(limit.code, 0);
  await reject(alice, limit, 14);
  await wallets(BID, LOT);
  await at(7);
  await decide(alice, limit, 0);
  await wallets(10_510_500n, LOT);
  await at(8);
  market = await publish(BTC, 3n, LOWER, 9);
  assert.equal(market.observed_ns, time(9));
  assert.equal((await review(BUY, CAP, TEN)).code, 26);
  await ok(alice, 'settle_stages');
  const released = await stage(alice, 21n);
  assert.deepEqual([released.status, released.round, released.mark, released.gross, released.fee],
    [18, 3n, LOWER, GROSS, TAKER]);
  traded = true;
  await wallets();
  await replay(decisions[1]);

  // Reject both passive sides of the wide interval, a single price tick
  // past each endpoint. Each cancelled seller gets the whole lot back.
  await order(bo, 30n, SELL, TEN);
  await wallets(0n, LOT);
  assert.equal((await review(SELL, LOWER * 100n, 0n)).code, 0);
  const high = await decide(bo, immediate(30n, 31n, await review(SELL, LOWER * 100n + 1n, 0n)), 24);
  await wallets();
  await ok(bo, 'stage_limit', BTC, 32n, SELL, LOT, TEN, 1n, time(22));
  const offer = await stage(bo, 32n);
  await wallets(0n, LOT);
  assert.equal((await review(SELL, LOWER / 100n, 0n)).code, 0);
  const lowLimit = staged(32n, 33n, await review(SELL, LOWER / 100n - 1n, 0n), true, offer.sequence, time(24));
  await at(13);
  const low = await decide(bo, lowLimit, 25);
  await wallets();

  // The new bid needs exactly one atom beyond the returned cash. Releasing
  // a separate pool afterwards cannot resurrect this refused successor.
  await order(alice, 40n, BUY, NINE);
  await wallets(BID);
  assert.equal(CASH - LOCK - cash - GROSS - TAKER, GROSS + TAKER - 1n);
  const purchase = immediate(40n, 41n, await review(BUY, TEN, 0n));
  const funding = await decide(alice, purchase, 6);
  await wallets();
  assert.equal((await call(alice, 'return_pool_cash', 913n, 1n, POOL)).code, 0);
  cash = 0n;
  await replay(decisions[4]);
  assert.equal(await ticket(alice, 41n), null);
  await wallets();

  // At equality the expired quote still owns an on-book hold but no
  // longer participates in preview. An outdated review can only trigger
  // that independent sweep. Its key is free for an approved resubmission.
  await order(alice, 50n, BUY, NINE);
  await order(bo, 52n, SELL, TEN, time(16));
  const current = await ticket(alice, 50n);
  const staleTouch = immediate(50n, 51n, await review(BUY, WIDE, TEN));
  assert.equal(staleTouch.code, 26);
  await at(16);
  const renewed = immediate(50n, 51n, await review(BUY, WIDE, 0n));
  assert.equal(renewed.now_ns, time(16));
  await wallets(BID, LOT);
  await reject(alice, staleTouch, 23, false, 1n);
  assert.deepEqual(await ticket(alice, 50n), current);
  const expired = await ticket(bo, 52n);
  assert.deepEqual([expired.status, expired.held], [4, 0n]);
  await wallets(BID);
  await decide(alice, renewed, 0);
  const successor = await ticket(alice, 51n);
  const hold = 10_610_600n;
  assert.deepEqual([successor.status, successor.price, successor.held], [1, WIDE, hold]);
  await wallets(hold);

  // The oldest accepted observation controls freshness. Both customers
  // can still cancel directly when a fresh replacement would be refused.
  await at(185);
  await ok(bo, 'stage_limit', BTC, 60n, SELL, LOT, 11n * LOT, 1n, time(198));
  const remaining = await stage(bo, 60n);
  await at(189);
  const bid = immediate(51n, 53n, await review(BUY, TEN, 0n));
  const ask = staged(60n, 61n, await review(SELL, 11n * LOT, WIDE), true, remaining.sequence, time(200));
  assert.equal(ask.now_ns, bid.now_ns);
  assert.equal(bid.now_ns - market.observed_ns, 180n * S);
  await pic.tick(1);
  const justPast = await quote(BUY, TEN);
  assert.deepEqual([justPast.code, justPast.now_ns - market.observed_ns], [22, 180n * S + 1n]);
  assert.ok(justPast.now_ns - market.applied_ns < 180n * S);
  await at(190);
  const stale = await quote(BUY, TEN);
  assert.deepEqual([stale.code, stale.rule, stale.now_ns - market.observed_ns], [22, 2, 181n * S]);
  const ageSeconds = [bid, stale].map(q => Number((q.now_ns - market.observed_ns) / S));
  await reject(alice, bid, 22);
  await reject(bo, ask, 22);
  assert.deepEqual(await ticket(alice, 51n), successor);
  assert.deepEqual(await stage(bo, 60n), remaining);
  await wallets(hold, LOT);
  await ok(alice, 'cancel', 51n);
  await ok(bo, 'cancel_stage', 60n);
  await wallets();
  await configure(2n);
  const missing = await quote(BUY, TEN);
  assert.deepEqual([missing.code, missing.rule], [22, 2]);
  assert.equal(await call(alice, 'order', BTC, 70n, BUY, LOT, TEN, 0, 0n), 22);
  for (const decision of decisions) await replay(decision, true);
  assert.equal(decisions.length, 6);
  assert.deepEqual({...await call(alice, ...legacyCall)}, oldDecision);
  assert.deepEqual(await receipt(alice, {key: 11n}), oldReceipt);
  await wallets();

  // The reserve audit may use maintenance calls. Verify the actual ledger
  // balances, supply and unmodified block histories independently.
  assert.equal((await call(sender, 'set_dispatch_paused', false)).paused, false);
  const fees = TAKER + MAKER;
  for (const p of peers) {
    const amount = deposits[p.asset], total = 2n * amount;
    const row = await call(sender, 'reserve_status', p.asset);
    assert.deepEqual([row.valid, row.exact, row.actual, row.liabilities, row.floor,
      row.fees, row.locked, row.unresolved], [true, true, total, total, total,
      p === usd ? fees : 0n, p === usd ? LOCK : 0n, 0]);
    assert.equal(await p.reserve(), total);
    const balance = p.initial - amount - p.fee;
    for (const who of owners) assert.equal(await p.balance(who), balance);
    assert.equal(await p.actor.icrc1_total_supply(), total + 2n * balance);
  }
  assert.deepEqual(await histories(), initial);
  const summary = {journey: 'D-06', rule: renewed.rule, conversion: renewed.conversion, legacy,
    priceRefusals: [high, low, outside], funding, ageSeconds, replayed: decisions.length,
    fees: String(fees), ledgers: peers.length};
  console.log(JSON.stringify(summary));
  return summary;
}
