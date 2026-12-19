// T-03. A later price, a poll and a cancellation compete around the stall
// boundary. Dispatch pause controls the serial schedules. One final order
// must be serviced with no ingress at all after the clock reaches +15 s.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, BUY = 0, SELL = 1, LIMIT = 0, IOC = 1, FILLED = 2;
const WAIT = 49, RELEASE = 50, CANCEL = 52, EXPIRE = 53, LEASE = 54, PAUSE = 55, RESET = 56, STALE = 57;
const SECOND = 1_000_000_000n, E8 = 100_000_000n, CASH = 100_000_000n;
const LOT = 1_000_000n, MARK = 100n * E8, CAP = 120n * E8, CLAMP = 102n * E8;
const HOLD = 1_201_200n, GROSS = 1_000_000n, TAKER = 1_000n, MAKER = 500n;
const offsets = [-1, 0, 1];

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const run = async (who, cmd, code = 0) => assert.equal(await call(who, ...cmd), code, cmd.join(' '));
  const settle = () => run(cy, ['settle_stages']);
  const status = key => call(alice, 'stage_status', key);
  const account = who => call(who, 'account_snapshot');
  const control = () => call(alice, 'maker_state');
  const mark = () => call(cy, 'market_mark', BTC);
  const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));
  const roles = [sender, canisterId, alice, bo, cy, ...publishers];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) await run(sender, ['configure', p.asset, p.canisterId.toUint8Array()]);
  for (const [from, p, amount] of [[alice, usd, CASH], [bo, btc, E8]]) {
    const key = 900n, block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, key, amount, pull: false});
    await run(from, ['claim_push', p.asset, amount, key, block]);
  }
  const history = await Promise.all(peers.map(p => p.blocks()));

  let epoch = 0n, round = 0n;
  async function rotate() {
    await run(sender, ['configure_prices', ++epoch, publishers.map(p => p.toUint8Array())]);
    round = 0n;
  }
  await rotate();
  let pause = await ctx.call(baseline, 'set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    pause = await ctx.call(baseline, 'set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_call_callbacks, pause.pending_timer_callbacks], [true, 0n, 0]);

  // Calibrate the exact IC time of the next update. Queries observe the
  // preceding update's timestamp and must not advance any of these races.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  async function at(sec, offset = 0) {
    await pic.setTime(start + sec * 1000);
    if (offset >= 0) await pic.tick(1 + offset);
  }
  await at(0);
  await run(bo, ['order', BTC, 11n, SELL, E8, MARK, LIMIT, 0n]);
  const first = await account(bo);
  let revision = first.revision;
  const origin = first.markets[0].orders[0].created_ns;
  const time = sec => origin + BigInt(sec) * SECOND;
  const rows = [], fills = [];

  async function open(sec) {
    await at(sec);
    await run(sender, ['begin_prices', BTC, epoch, ++round]);
    const sample = await call(cy, 'price_sample', BTC, epoch, round);
    assert.equal(sample.dispatch_ns, time(sec));
  }
  const report = slot => run(publishers[slot], ['report_price', BTC, epoch, round, slot, MARK]);
  async function publish(from = 0) {
    for (let i = from; i < 5; ++i) await report(i);
    const m = await mark();
    assert.deepEqual([m.epoch, m.published, m.price, m.source, m.active], [epoch, round, MARK, 1, []]);
    return m;
  }

  // Each crossed order takes exactly one lot at the maker price. Every
  // waiting ticket reserves the original (higher) limit and no other cash.
  async function check() {
    const n = BigInt(fills.length);
    const held = BigInt(rows.filter(t => !t.final).length) * HOLD;
    const sold = n * LOT;
    for (const [i, owner] of [alice, bo].entries()) {
      const {revision: seen, wallet, markets} = await account(owner);
      assert.equal(seen, revision);
      const expected = i ? [[n * (GROSS - MAKER), 0n], [0n, E8 - sold]]
        : [[CASH - n * (GROSS + TAKER) - held, held], [sold, 0n]];
      assert.deepEqual(wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
        peers.map(p => [...(expected[p.asset] ?? [0n, 0n]), 0n]));
      assert.deepEqual(markets.flatMap(m => m.fills).map(f =>
        [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]),
        fills.map((r, j) => [BigInt(j + 1), i ? 11n : r.key, i ? SELL : BUY, !!i,
          LOT, MARK, GROSS, i ? MAKER : TAKER, r.final_ns]));
      assert.equal(markets.flatMap(m => m.orders).length, i ? 1 : fills.length);
    }
    const book = await call(cy, 'book', BTC);
    assert.deepEqual([book.bids, book.asks.map(a => [a.price, a.amount])], [[], [[MARK, E8 - sold]]]);
    assert.equal((await control()).through, n + 1n);
    const page = await call(alice, 'stage_page', 0n, 32);
    assert.deepEqual([page.code, page.next, page.revision, page.rows],
      [0, 0n, revision, rows.map(t => t.final ?? t.initial).reverse()]);
  }
  async function park(sec, duration = 20, legacy = false) {
    await at(sec);
    const ordinal = BigInt(rows.length + 1), key = 100n + ordinal;
    const cmd = [legacy ? 'stage_limit' : 'stage_stall_limit',
      BTC, key, BUY, LOT, CAP, epoch, time(sec + duration)];
    await run(alice, cmd);
    ++revision;
    const initial = await status(key);
    assert.deepEqual([initial.code, initial.status, initial.asset, initial.key, initial.side, initial.amount,
      initial.price, initial.epoch, initial.deadline_ns, initial.created_ns, initial.ordinal, initial.sequence,
      initial.reserved, initial.final_ns, initial.source, initial.order_id],
      [0, legacy ? 17 : WAIT, ...cmd.slice(1), time(sec), ordinal, ordinal, HOLD, 0n, 0, 0n]);
    const t = {sec, key, cmd, initial, legacy};
    rows.push(t);
    await check();
    return t;
  }
  async function finish(t, statusCode, final_ns, m = null) {
    ++revision;
    const r = await status(t.key);
    const expected = {...t.initial, status: statusCode, final_ns};
    const detail = await call(alice, 'stage_detail', t.key);
    assert.deepEqual(detail.receipt, r);
    if (statusCode === RELEASE) {
      const fresh = m.dispatch_ns > t.initial.created_ns;
      assert.ok(final_ns < t.initial.deadline_ns && m.applied_ns <= final_ns);
      if (!fresh) assert.ok(final_ns >= time(t.sec + 15) && final_ns - m.observed_ns <= 180n * SECOND);
      Object.assign(expected, {order_id: 2n + BigInt(fills.length), gross: GROSS, fee: TAKER, mark: MARK,
        round: m.published, source: fresh ? 1 : 3, dispatch_ns: m.dispatch_ns, observed_ns: m.observed_ns,
        applied_ns: m.applied_ns});
      const o = detail.order.some;
      assert.deepEqual([o.id, o.key, o.status, o.kind, o.side, o.price, o.held, o.amount, o.filled,
        o.gross, o.fee, o.created_ns, o.deadline_ns], [expected.order_id, t.key, FILLED, LIMIT, BUY,
        fresh ? CAP : CLAMP, 0n, LOT, LOT, GROSS, TAKER, final_ns, t.initial.deadline_ns]);
      fills.push(r);
    } else {
      if (statusCode === STALE) expected.source = 5;
      assert.equal(detail.order, null);
      assert.deepEqual(await call(alice, 'order_status', [t.key]), [null]);
    }
    assert.deepEqual({...r}, expected);
    t.final = r;
    // Replaying the same terms is harmless after every outcome. Neither
    // another policy nor a one-nanosecond edit may occupy the original key.
    await run(alice, t.cmd);
    await run(alice, t.cmd.with(0, t.legacy ? 'stage_stall_limit' : 'stage_limit'), 10);
    await run(alice, t.cmd.with(-1, t.cmd.at(-1) + 1n), 10);
    await run(alice, ['cancel_stage', t.key], m ? 13 : 0);
    await check();
    return r;
  }

  await open(1);
  await publish();
  // P seals a later-dispatched quorum, S services one stage, C cancels.
  // Each row is an independent expected winner at stall -1 ns, +0, +1.
  // Subsequent turns are one nanosecond apart. A C before quorum at -1
  // must be refused. An S at -1 with no quorum must leave the hold intact.
  const outcomes = {
    PSC: ['fresh', 'fresh', 'fresh'],
    PCS: ['cancel', 'cancel', 'cancel'],
    SPC: ['cancel', 'stall', 'stall'],
    SCP: ['cancel', 'stall', 'stall'],
    CPS: ['fresh', 'cancel', 'cancel'],
    CSP: ['stall', 'cancel', 'cancel'],
  };
  const wins = {fresh: 0, stall: 0, cancel: 0};
  let activeRefusals = 0;
  for (const [path, outcomesByOffset] of Object.entries(outcomes)) {
    for (const [i, offset] of offsets.entries()) {
      const sec = 10 + 20 * rows.length, t = await park(sec);
      const previous = await mark();
      await open(sec + 14);
      for (let j = 0; j < 4; ++j) await report(j);
      assert.deepEqual((await mark()).active, [round]);
      const winner = outcomesByOffset[i];
      await at(sec + 15, offset);
      const firstNs = time(sec + 15) + BigInt(offset);
      let accepted;
      for (const [j, action] of [...path].entries()) {
        if (action === 'P') accepted = await publish(4);
        else if (action === 'S') await settle();
        else {
          const denied = j === 0 && offset === -1;
          if (denied) ++activeRefusals;
          const sold = path.indexOf('S') < j && winner !== 'cancel';
          await run(alice, [i === 0 ? 'cancel' : 'cancel_stage', t.key], denied ? 14 : sold ? 13 : 0);
        }
        assert.equal((await control()).now_ns, firstNs + BigInt(j), path);
        if (j === 0 && offset === -1) {
          assert.deepEqual(await status(t.key), t.initial);
          assert.equal((await account(alice)).revision, revision);
        }
      }
      const final_ns = firstNs + BigInt(path.indexOf(winner === 'cancel' ? 'C' : 'S'));
      const m = {fresh: accepted, stall: previous, cancel: null}[winner];
      const r = await finish(t, m ? RELEASE : CANCEL, final_ns, m);
      ++wins[winner];
      await settle();
      assert.deepEqual(await status(t.key), r);
    }
  }
  assert.deepEqual([wins, activeRefusals], [{fresh: 4, stall: 5, cancel: 9}, 2]);

  // Even an applied fresh price and deep book cannot extend the hard
  // deadline. A legacy stage at equality never gains stall permission.
  const deadlineOffsetsNs = [];
  for (const offset of offsets) {
    const sec = 390 + 30 * deadlineOffsetsNs.length, t = await park(sec);
    await open(sec + 18);
    const fresh = await publish();
    await at(sec + 20, offset);
    await settle();
    const r = await finish(t, offset < 0 ? RELEASE : EXPIRE, t.initial.deadline_ns + BigInt(offset),
      offset < 0 ? fresh : null);
    deadlineOffsetsNs.push(Number(r.final_ns - r.deadline_ns));
  }
  const legacy = await park(480, 15, true);
  await at(495);
  await settle();
  await finish(legacy, 21, time(495));

  // A placement renews the lease. A refused attempt or a worker cannot.
  await at(500);
  await run(alice, ['cancel_after', 0n, {some: 15}]);
  ++revision;
  const lease = await park(501);
  await open(515);
  await publish();
  await run(alice, lease.cmd.with(4, LOT + 1n), 10);
  assert.equal((await control()).cutoff_ns, time(516));
  await at(516);
  await settle();
  const disconnected = await finish(lease, LEASE, time(516));
  assert.equal((await control()).fired_ns, time(516));

  const paused = await park(520);
  await at(535);
  await run(sender, ['pause', true]);
  const stopped = await finish(paused, PAUSE, time(535));
  await run(sender, ['pause', false]);
  ++revision;
  const reset = await park(540);
  await at(555);
  await rotate();
  await settle();
  const rotated = await finish(reset, RESET, time(555) + 1n);

  // An old primary is usable only through 180 s measured from the first
  // sample, even though its actual publication is four nanoseconds newer.
  const ageOffsetsNs = [];
  for (const offset of offsets) {
    const sec = 560 + 190 * ageOffsetsNs.length;
    await open(sec - 1);
    await at(sec);
    const prior = await publish();
    assert.equal(prior.observed_ns, time(sec));
    const t = await park(sec + 164);
    await at(sec + 180, offset);
    await settle();
    const r = await finish(t, offset > 0 ? STALE : RELEASE, time(sec + 180) + BigInt(offset),
      offset > 0 ? null : prior);
    ageOffsetsNs.push(Number(r.final_ns - prior.observed_ns - 180n * SECOND));
  }
  assert.deepEqual(ageOffsetsNs, offsets);

  // The due head blocks a competing immediate order and preview, without
  // performing a phantom expiry. The next stage remains held, even though
  // there is enough depth to execute both on one pass.
  await open(1128);
  const prior = await publish();
  const head = await park(1130), tail = await park(1131);
  await at(1145, -1);
  await settle();
  await check();
  await pic.tick();
  const preview = () => call(alice, 'direct_quote', BTC, BUY, false, HOLD, CAP, 1n, time(1149));
  assert.equal((await preview()).code, 7);
  await run(alice, ['order', BTC, 200n, BUY, LOT, CAP, IOC, 0n], 7);
  assert.deepEqual(await call(alice, 'order_status', [200n]), [null]);
  await check();
  await settle();
  await finish(head, RELEASE, time(1145) + 2n, prior);
  assert.deepEqual(await status(tail.key), tail.initial);
  assert.equal((await preview()).code, 0);
  await at(1146);
  await settle();
  await finish(tail, RELEASE, time(1146), prior);

  // Unpause the SDK before creating the final stage. No publication,
  // cancellation, or manual settlement is allowed to wake this one.
  assert.equal((await ctx.call(baseline, 'set_dispatch_paused', false)).paused, false);
  await pic.tick(12);
  await at(1159);
  await run(alice, ['cancel_after', 2n, {some: 25}]);
  ++revision;
  const timer = await park(1160, 60);
  await at(1174);
  await pic.tick(12);
  assert.deepEqual(await status(timer.key), timer.initial);
  await at(1175);
  await pic.tick(24);
  const auto = await status(timer.key);
  assert.ok(auto.final_ns >= time(1175) && auto.final_ns < time(1176));
  await finish(timer, RELEASE, auto.final_ns, prior);
  assert.equal((await control()).cutoff_ns, time(1185));
  await at(1185);
  await pic.tick(24);
  ++revision;
  const fired = await control();
  assert.equal(fired.cutoff_ns, 0n);
  assert.ok(fired.fired_ns >= time(1185));
  await check();

  for (const p of peers) {
    const total = p === usd ? CASH : p === btc ? E8 : 0n;
    const fees = p === usd ? BigInt(fills.length) * (TAKER + MAKER) : 0n;
    const r = await ctx.call(baseline, 'reserve_status', p.asset);
    assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities,
      r.fees, r.locked, r.unresolved], [true, true, false, revision, total, total, fees, 0n, 0]);
    assert.equal(await p.reserve(), total);
    const outside = await p.balance(alice) + await p.balance(bo);
    assert.equal(await p.actor.icrc1_total_supply(), total + outside);
    assert.deepEqual(await p.blocks(), history[p.asset]);
  }
  const result = {journey: 'T-03', staged: rows.length, serialSchedules: Object.values(wins).reduce((a,b) => a+b),
    startOffsetsNs: offsets, serialFresh: wins.fresh, serialStall: wins.stall, serialCancelled: wins.cancel,
    activeRefusals, deadlineOffsetsNs, terminalCodes: [disconnected.status, stopped.status, rotated.status],
    ageOffsetsNs, barrier: true, tailPreserved: true, timer: true, unchangedLedgers: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
