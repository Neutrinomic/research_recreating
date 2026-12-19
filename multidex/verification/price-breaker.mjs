// P-02 and P-04. Only the local exchange clocks the simulated publishers.
// Check the recorded observations, dispatches and decisions independently.
import assert from 'node:assert/strict';
import {alice, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, ETH = 2, ICP = 3, SOL = 4;
const P = 100_000_000n, SECOND = 1_000_000_000n;
const PRIMARY = 1, FALLBACK = 2, PENDING = 3, WEAK = 4, STALE = 5;
const pending = m => [m.pending, m.first_ns, m.latest_ns];
const published = m => [m.published, m.price, m.source, m.dispatch_ns, m.observed_ns, m.applied_ns,
  m.accepted, m.fallbacks];
const evidence = m => [...published(m), ...pending(m), m.warning_bps, m.warning_ns];
const seconds = delta => {
  assert.equal(delta % SECOND, 0n);
  return Number(delta / SECOND);
};

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const as = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const publishers = Array.from({length: 9}, (_, i) => identity(20 + i));
  assert.equal(new Set([...publishers, sender, alice, canisterId].map(p => p.toText())).size, 12);

  // A funded observer gives the test a real journal revision and an order
  // whose quote hold must survive every price report and configuration.
  const [usd, btc] = await installLedgers(ctx);
  for (const p of [usd, btc]) {
    assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  }
  const key = 901n, amount = 10n * usd.unit;
  const block = await usd.push(alice, amount, key);
  await checkReceipt(usd, block, {from: alice, to: canisterId, amount, key, pull: false});
  assert.equal(await as(alice, 'claim_push', usd.asset, amount, key, block), 0);
  assert.equal(await as(alice, 'order', BTC, 902n, 0, btc.unit / 100n, 100n * P, 0, 0n), 0);
  async function custody() {
    const {revision, markets, wallet} = await as(alice, 'account_snapshot');
    return {revision, markets, assets: wallet.wallet.assets, blocks: await usd.blocks()};
  }
  const before = await custody();
  assert.ok(before.revision > 0n);
  assert.equal(before.assets[0].held, 1_001_000n);

  // Align the fixture origin to a pricing minute. Only the adapter's
  // minute is an argument. All other times below come from IC receipts.
  const start = Math.ceil((await pic.getTime() + 2000) / 60_000) * 60_000;
  const at = s => pic.setTime(start + s * 1000);
  const minute = s => BigInt(start / 1000 + s);
  const rounds = Array(5).fill(0n);
  let epoch = 0n, staleRounds = 0;
  async function configure() {
    rounds.fill(0n);
    assert.equal(await admin('configure_prices', ++epoch, publishers.map(p => p.toUint8Array())), 0);
  }
  const mark = asset => as(alice, 'market_mark', asset);
  const sample = r => as(alice, 'price_sample', r.asset, epoch, r.id);
  async function begin(asset, when) {
    await at(when);
    const id = ++rounds[asset];
    assert.equal(await admin('begin_prices', asset, epoch, id), 0);
    return {asset, id};
  }
  async function report(r, slot, price, code = 0) {
    assert.equal(await as(publishers[slot], 'report_price', r.asset, epoch, r.id, slot, price), code);
  }
  async function finish(r, outcome, primary) {
    const s = await sample(r), m = await mark(r.asset);
    assert.deepEqual([s.code, s.asset, s.epoch, s.round, s.reason, s.outcome, s.sealed.quality],
      [0, r.asset, epoch, r.id, primary ? 1 : 2, outcome, primary]);
    assert.deepEqual([m.code, m.epoch, m.asset], [0, epoch, r.asset]);
    assert.ok(s.dispatch_ns < s.observed_ns && s.observed_ns <= s.closed_ns && s.closed_ns <= m.now_ns);
    assert.equal(s.observed_ns, s.arrivals[0]);
    if (outcome === STALE || outcome === WEAK) {
      if (outcome === STALE) ++staleRounds;
      assert.deepEqual([s.candidate, s.candidate_ns], [0n, 0n]);
    } else {
      const value = primary ? s.sealed.price : m.anchor;
      const stamp = primary ? s.observed_ns : m.anchor_ns;
      assert.deepEqual([s.candidate, s.candidate_ns], [value, stamp]);
      if (outcome === PENDING) {
        assert.equal(m.latest_ns, stamp);
      } else {
        assert.deepEqual([m.published, m.price, m.source, m.dispatch_ns, m.observed_ns, m.applied_ns],
          [r.id, value, outcome, s.dispatch_ns, stamp, s.closed_ns]);
        assert.deepEqual(pending(m), [0n, 0n, 0n]);
      }
    }
    return {r, s, m};
  }
  async function quorum(r, when, price, outcome, offset = 0) {
    await at(when);
    for (let i = offset; i < offset + 5; ++i) await report(r, i, price);
    const done = await finish(r, outcome, true);
    assert.equal(done.s.sealed.price, price);
    return done;
  }
  async function primary(asset, when, price, outcome = PRIMARY) {
    return quorum(await begin(asset, when - 0.25), when, price, outcome);
  }
  async function failures(r, when, outcome) {
    for (let i = 1; i < 7; ++i) await report(r, i, 0n);
    await at(when);
    await report(r, 7, 0n);
    const done = await finish(r, outcome, false);
    assert.equal(done.s.decision_mask, 255);
    return done;
  }
  async function weak(asset, when, outcome) {
    const r = await begin(asset, when - 0.5);
    await at(when - 0.25);
    await report(r, 0, 99n * P);
    return failures(r, when, outcome);
  }
  async function anchor(asset, when, sequence, rate, decimals = 8, priced = 0n, expected = 0) {
    await at(when);
    assert.equal(await as(publishers[8], 'report_anchor', asset, epoch, sequence, rate, decimals, priced), expected);
    const m = await mark(asset);
    if (!expected) assert.equal(m.sequence, sequence);
    return m;
  }
  await configure();

  // A later dispatch has the older observation. Though the first reading
  // is trimmed, it still dates the whole sample. A second overlap reverses
  // only dispatch order, testing the two independent publication fences.
  const first = await begin(BTC, 1), later = await begin(BTC, 2);
  assert.deepEqual((await mark(BTC)).active, [1n, 2n]);
  await at(2.25);
  await report(later, 0, 500n * P);
  const base = await quorum(first, 3, 100n * P, PRIMARY);
  const trimmed = await quorum(later, 4, 101n * P, STALE, 1);
  assert.deepEqual([trimmed.s.decision_mask, trimmed.s.sealed.survivor_mask], [63, 62]);
  assert.ok(trimmed.s.dispatch_ns > base.m.dispatch_ns && trimmed.s.observed_ns < base.m.observed_ns);
  assert.deepEqual(evidence(trimmed.m), evidence(base.m));
  const older = await begin(BTC, 5), newer = await begin(BTC, 6);
  const fresh = await quorum(newer, 7, 100n * P, PRIMARY);
  const delayed = await quorum(older, 8, 102n * P, STALE);
  assert.ok(delayed.s.dispatch_ns < fresh.m.dispatch_ns && delayed.s.observed_ns > fresh.m.observed_ns);
  assert.deepEqual(evidence(delayed.m), evidence(fresh.m));

  // P-02. The 29-second observation advances the fence but cannot start
  // another waiting period. A repeated publisher slot cannot add evidence.
  const jump = await primary(BTC, 10, 103n * P, PENDING);
  const initial = jump.s.observed_ns;
  assert.deepEqual(pending(jump.m), [103n * P, initial, initial]);
  assert.deepEqual(published(jump.m), published(fresh.m));
  const early = await primary(BTC, 39, 103n * P, PENDING);
  assert.deepEqual(pending(early.m), [103n * P, initial, early.s.observed_ns]);
  assert.deepEqual(published(early.m), published(fresh.m));
  await report(early.r, 0, 103n * P);
  await report(early.r, 0, 105n * P, 10);
  assert.deepEqual(await sample(early.r), early.s);
  const confirm = await primary(BTC, 40, 1031n * P / 10n);
  assert.equal(confirm.m.price, 10_310_000_000n);
  const earlySeconds = seconds(early.s.observed_ns - initial);
  const confirmSeconds = seconds(confirm.s.observed_ns - initial);
  assert.deepEqual([earlySeconds, confirmSeconds], [29, 30]);

  // The immediate 250 bp endpoint, a single price atom beyond, a change
  // in the same direction, and a reversal that must restart the clock.
  await primary(ETH, 50, 100n * P);
  await primary(ETH, 51, 10_250_000_000n);
  await primary(ETH, 52, 100n * P);
  const above = await primary(ETH, 53, 10_250_000_001n, PENDING);
  const same = await primary(ETH, 54, 104n * P, PENDING);
  assert.deepEqual(pending(same.m), [104n * P, above.s.observed_ns, same.s.observed_ns]);
  const reverse = await primary(ETH, 55, 96n * P, PENDING);
  assert.deepEqual(pending(reverse.m), [96n * P, reverse.s.observed_ns, reverse.s.observed_ns]);
  // 96.48 is exactly 50 bps above 96, at the last admissible second.
  const inclusive = await primary(ETH, 355, 9_648_000_000n);
  const next = await primary(ETH, 356, 100n * P, PENDING);
  const restart = await primary(ETH, 657, 10_010_000_000n, PENDING);
  assert.deepEqual(pending(restart.m), [10_010_000_000n, restart.s.observed_ns, restart.s.observed_ns]);
  assert.deepEqual(published(restart.m), published(inclusive.m));
  const inclusiveSeconds = seconds(inclusive.s.observed_ns - reverse.s.observed_ns);
  const restartSeconds = seconds(restart.s.observed_ns - next.s.observed_ns);
  assert.deepEqual([inclusiveSeconds, restartSeconds], [300, 301]);
  await primary(ETH, 687, 10_010_000_000n);

  // P-04. Normalize the XRC minute, truncate the ninth decimal and keep
  // the last good anchor through duplicates, failed refreshes and older data.
  await primary(ICP, 700, 100n * P);
  const stamp = minute(720), rate = 101_000_000_009n;
  const known = await anchor(ICP, 721, 1n, rate, 9, stamp);
  assert.deepEqual([known.anchor, known.anchor_ns], [101n * P, stamp * SECOND]);
  for (const args of [
    [722, 1n, rate, 9, stamp], [723, 1n, rate + 1n, 9, stamp, 10],
    [724, 2n, 0n], [725, 3n, 1n, 9], [726, 4n, 105n * P, 8, minute(660)],
    [727, 5n, 105n * P, 8, stamp], [728, 6n, rate, 9, stamp + 1n, 5],
    [729, 6n, rate, 9, 18_446_744_100n, 5],
  ]) {
    const m = await anchor(ICP, ...args);
    assert.deepEqual([m.anchor, m.anchor_ns], [known.anchor, known.anchor_ns]);
  }
  assert.equal((await mark(ICP)).sequence, 5n);
  const used = await weak(ICP, 730, FALLBACK);
  assert.ok(used.m.observed_ns === known.anchor_ns && used.m.observed_ns < used.m.dispatch_ns);
  const current = await primary(ICP, 731, 101n * P);
  const behind = await weak(ICP, 733, STALE);
  assert.ok(behind.m.anchor_ns < current.m.observed_ns);
  assert.deepEqual(evidence(behind.m), evidence(current.m));

  // A usable new anchor is already present at close. The old primary
  // observation must fail first. A fresh round can then use that anchor.
  const winning = await begin(ICP, 734), slow = await begin(ICP, 735);
  await at(735.25);
  await report(slow, 0, 99n * P);
  const standing = await quorum(winning, 736, 101n * P, PRIMARY);
  const offered = await anchor(ICP, 736.25, 6n, 102n * P);
  const fenced = await failures(slow, 737, STALE);
  assert.ok(fenced.s.dispatch_ns > standing.m.dispatch_ns && fenced.s.observed_ns < standing.m.observed_ns);
  assert.ok(offered.anchor_ns > standing.m.observed_ns);
  assert.deepEqual(evidence(fenced.m), evidence(standing.m));
  const recovered = await weak(ICP, 738, FALLBACK);
  assert.equal(recovered.m.observed_ns, offered.anchor_ns);
  assert.equal(recovered.m.fallbacks, 2n);

  // A missing pricing minute uses receipt. Both weak rounds get strictly
  // newer evidence than the standing mark. Only freshness differs.
  const a = await anchor(SOL, 800, 1n, 100n * P);
  const limit = await weak(SOL, 980, FALLBACK);
  const b = await anchor(SOL, 981, 2n, 102n * P);
  const old = await weak(SOL, 1162, WEAK);
  const anchorAges = [seconds(limit.s.closed_ns - a.anchor_ns), seconds(old.s.closed_ns - b.anchor_ns)];
  assert.deepEqual(anchorAges, [180, 181]);
  assert.ok(b.anchor_ns > limit.m.observed_ns);
  assert.deepEqual(evidence(old.m), evidence(limit.m));
  const pendingAnchor = await anchor(SOL, 1170, 3n, 103n * P, 8, minute(1200));
  const attempt = await weak(SOL, 1171, PENDING);
  assert.deepEqual(pending(attempt.m), [103n * P, pendingAnchor.anchor_ns, pendingAnchor.anchor_ns]);
  // Same minute at a later receipt under a fresh sequence. A clamp alone
  // would turn one source observation into two exactly 30 seconds apart.
  const nextReceipt = await anchor(SOL, 1200.25, 4n, 103n * P, 8, minute(1200));
  assert.equal(nextReceipt.anchor_ns, pendingAnchor.anchor_ns);
  const repeated = await weak(SOL, 1201, STALE);
  assert.deepEqual(evidence(repeated.m), evidence(attempt.m));
  const independent = await anchor(SOL, 1202, 5n, 10_310_000_000n);
  const confirmed = await weak(SOL, 1203, FALLBACK);
  assert.deepEqual([confirmed.m.price, confirmed.m.observed_ns, confirmed.m.fallbacks],
    [10_310_000_000n, independent.anchor_ns, 2n]);

  // An epoch change gives the warning fixture its own first publication.
  // Future XRC minutes cannot move the observation beyond receipt.
  await configure();
  const future = await anchor(BTC, 1210, 1n, 100n * P, 8, minute(1260));
  assert.ok(future.anchor_ns > 0n && future.anchor_ns <= future.now_ns && future.anchor_ns < minute(1260) * SECOND);
  const warned = await primary(BTC, 1211, 103n * P + 1n);
  assert.deepEqual([warned.m.price, warned.m.warning_bps], [103n * P + 1n, 301n]);
  assert.ok(warned.m.warning_ns >= warned.s.observed_ns && warned.m.warning_ns <= warned.s.closed_ns);
  const clear = await primary(BTC, 1212, 103n * P);
  assert.equal(clear.m.warning_bps, 0n);
  const again = await primary(BTC, 1213, 103n * P + 1n);
  const noComparison = await primary(BTC, 1391, 103n * P);
  assert.deepEqual([noComparison.m.warning_bps, noComparison.m.warning_ns], [301n, again.m.warning_ns]);
  // This E8 result exceeds u64 even though the submitted rate fits it.
  const wide = await anchor(ETH, 1400, 1n, (1n << 64n) - 1n, 5);
  assert.equal(wide.anchor, 18_446_744_073_709_551_615_000n);
  const accepted = await weak(ETH, 1401, FALLBACK);
  assert.equal(accepted.m.price, wide.anchor);
  assert.equal(staleRounds, 5);
  const after = await custody();
  assert.deepEqual(after, before);
  const result = {journeys: ['P-02', 'P-04'], earlySeconds, confirmSeconds, inclusiveSeconds,
    restartSeconds, staleRounds, anchorAges, reusedAnchorConfirmed: repeated.m.price === pendingAnchor.anchor,
    warningBps: Number(warned.m.warning_bps), wideAnchor: String(accepted.m.price),
    custodyWrites: Number(after.revision - before.revision)};
  console.log(JSON.stringify(result));
  return result;
}
