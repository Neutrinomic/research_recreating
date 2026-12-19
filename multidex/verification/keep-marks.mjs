// Installed local v6 paired → v7 marks → v7 marks. Feed clocks are distinct
// from both the exchange journal and the timestamps in a prepared payout.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ETH = 2, ICP = 3, SOL = 4;
const P = 100_000_000n, SECOND = 1_000_000_000n, lock = 10_000n;
const owners = [alice, bo], reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const publishers = reporters.map(p => p.toUint8Array());
const deposits = [
  [1_000_000n, 100_000n, 0n, 0n, 100_000_000n],
  [1_000_000n, 0n, 10n ** 15n, 50_000n, 0n],
];
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const direct = deadline => ['direct_swap', BTC, 1, true, 50n, 2_000n, 200n * P, 3_996n, deadline];
const partial = deadline => ['partial_swap', BTC, ICP, 60n, 61n, 10_000n, 200n * P, 100n * P, 7_001n, 19_000n, deadline];
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));

async function accounts(ctx, image, paid = false) {
  const as = client(ctx, image), rows = [];
  const expected = [
    [[1_003_997n, 0n, 0n], [79_492n, 5_000n, paid ? 0n : lock], [0n, 0n, 0n],
      [7_001n, 0n, 0n], [deposits[0][SOL], 0n, 0n]],
    [[966_964n, 29_013n, 0n], [5_508n, 0n, 0n], [deposits[1][ETH], 0n, 0n],
      [42_999n, 0n, 0n], [0n, 0n, 0n]],
  ];
  for (const [i, who] of owners.entries()) {
    const snapshot = await as(who, 'account_snapshot');
    const {now, ...wallet} = snapshot.wallet.wallet;
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), expected[i]);
    const fills = await as(who, 'my_fills', 0n, 10);
    assert.deepEqual(fills.map(({asset, fill: f}) => [asset, f.id, f.maker, f.amount, f.gross, f.fee]), [
      [BTC, 1n, i === 1, 2_000n, 4_000n, i ? 2n : 4n],
      [BTC, 2n, i === 1, 3_508n, 7_016n, i ? 3n : 7n],
      [ICP, 3n, i === 1, 7_001n, 7_001n, i ? 3n : 7n],
    ]);
    const d = await as(who, 'direct_status', 50n), p = await as(who, 'partial_status', 60n);
    if (i === 0) {
      assert.deepEqual([d.code, d.status, d.spent, d.received, d.first_fill, d.last_fill],
        [0, 2, 2_000n, 3_996n, 1n, 1n]);
      assert.deepEqual([p.code, p.status, p.sold, p.received, p.residual, p.first_fill, p.last_sale, p.last_fill],
        [0, 2, 3_508n, 7_001n, 1n, 2n, 2n, 3n]);
    } else assert.deepEqual([d.code, p.code], [8, 8]);
    for (const [name, receipt] of [['direct_page', d], ['partial_page', p]]) {
      const page = await as(who, name, 0n, 10);
      assert.deepEqual([page.revision, page.items, page.more], [snapshot.revision, i ? [] : [receipt], false]);
    }
    const orders = await as(who, 'order_status', [30n, 31n, 32n, 50n, 60n, 61n]);
    assert.deepEqual(orders.filter(Boolean).map(r => [r.some.order.key, r.some.order.held]),
      i ? [[31n, 29_013n], [32n, 0n]] : [[30n, 5_000n], [50n, 0n], [60n, 0n], [61n, 0n]]);
    rows.push({...snapshot, wallet: {...snapshot.wallet, wallet}, orders, fills, d, p});
  }
  assert.equal(rows[0].revision, rows[1].revision);
  return rows;
}

async function audit(ctx, image, s, paid = false) {
  const rows = await accounts(ctx, image, paid);
  if (image !== ctx.baseline) assert.deepEqual(await accounts(ctx, ctx.baseline, paid), rows);
  const blocks = await histories(s.ledgers);
  for (const l of s.ledgers) {
    const k = l.asset, sent = paid && k === BTC;
    const total = deposits[0][k] + deposits[1][k] - (sent ? lock : 0n);
    const r = await ctx.call(image, 'reserve_status', k);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [rows[0].revision, true, true, false, total, total, k === USD ? 26n : 0n, !paid && k === BTC ? lock : 0n]);
    assert.equal(await l.reserve(), total);
    let supply = total;
    for (const [i, who] of owners.entries()) {
      const n = deposits[i][k], balance = l.initial - n - (n ? l.fee : 0n) + (sent && !i ? lock - l.fee : 0n);
      assert.equal(await l.balance(who), balance);
      supply += balance;
    }
    assert.equal(await l.actor.icrc1_total_supply(), supply);
    assert.deepEqual(sent ? blocks[k].slice(0, -1) : blocks[k], s.blocks[k]);
  }
  return rows;
}

async function pause(ctx, image) {
  const r = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([r.paused, r.pending_call_callbacks, r.pending_timer_callbacks], [true, 0n, 0]);
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.partial_swap && !baseline.wire.market_mark);
  const ledgers = await installLedgers(ctx);
  for (const l of ledgers) {
    assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
    for (const [i, who] of owners.entries()) {
      const amount = deposits[i][l.asset], key = BigInt(901 + l.asset);
      if (!amount) continue;
      const block = await l.push(who, amount, key);
      await checkReceipt(l, block, {from: who, to: ctx.canisterId, key, amount});
      assert.equal(await as(who, 'claim_push', l.asset, amount, key, block), 0);
    }
  }
  const now = await nowNs(ctx.pic), deadline = now + 60n * SECOND;
  assert.equal(await as(alice, 'prepare_withdraw', BTC, lock - ledgers[BTC].fee, 910n, now + 600n * SECOND), 0);
  const pending = await as(alice, 'transfer_status', 910n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, lock]);
  assert.equal(await as(alice, 'order', BTC, 30n, 1, 5_000n, 300n * P, 0, 0n), 0);
  assert.equal(await as(bo, 'order', BTC, 31n, 0, 20_000n, 200n * P, 0, 0n), 0);
  assert.equal(await as(bo, 'order', ICP, 32n, 1, 7_001n, 100n * P, 0, 0n), 0);
  assert.equal(await as(alice, ...direct(deadline)), 0);
  assert.equal(await as(alice, ...partial(deadline)), 0);
  const s = {ledgers, deadline, pending, blocks: await histories(ledgers)};
  s.saved = await audit(ctx, baseline, s);
  await pause(ctx, baseline);
  return s;
}

function feed(ctx) {
  const as = client(ctx, ctx.current);
  const mark = async asset => {
    const {now_ns, active, ...fields} = await as(cy, 'market_mark', asset);
    assert.ok(now_ns > 0n);
    return {...fields, active: [...active]};
  };
  const sample = (asset, round) => as(cy, 'price_sample', asset, 1n, round);
  const snapshot = async () => ({
    btc: await mark(BTC), icp: await mark(ICP), timeout: await sample(ICP, 1n),
    rounds: await Promise.all([1n, 2n, 3n, 4n].map(id => sample(BTC, id))),
  });
  const configure = () => ctx.call(ctx.current, 'configure_prices', 1n, publishers);
  const begin = (asset, id) => ctx.call(ctx.current, 'begin_prices', asset, 1n, id);
  const anchor = rate => as(reporters[8], 'report_anchor', ICP, 1n, 1n, rate, 2, 0n);
  const report = (asset, id, slot, price) => as(reporters[slot], 'report_price', asset, 1n, id, slot, price);
  const votes = async (id, price, start, end) => {
    for (let i = start; i < end; i++) assert.equal(await report(BTC, id, i, price * P), 0);
  };
  const advance = async ms => {
    await ctx.pic.advanceTime(ms);
    await ctx.pic.tick(10);
  };
  return {as, mark, sample, snapshot, configure, begin, anchor, report, votes, advance};
}

async function configureFeed(ctx) {
  const f = feed(ctx);
  for (const k of [BTC, ETH, ICP, SOL]) {
    const m = await f.mark(k);
    assert.deepEqual([m.code, m.asset, m.epoch, m.latest, m.active, m.price, m.pending, m.anchor, m.publishers],
      [0, k, 0n, 0n, [], 0n, 0n, 0n, []]);
  }
  assert.equal(await f.configure(), 0);
  assert.equal(await f.anchor(9950n), 0);
  assert.equal(await f.begin(ICP, 1n), 0);
  assert.equal(await f.report(ICP, 1n, 0, 0n), 0);
  assert.equal(await f.begin(BTC, 1n), 0);
  await f.votes(1n, 100n, 0, 5);
  await f.advance(1_200);
  assert.equal(await f.begin(BTC, 2n), 0);
  await f.votes(2n, 110n, 0, 5);

  // Stagger the timers. Only ICP will be due after the next KEEP.
  await f.advance(3_800);
  assert.equal(await f.begin(BTC, 3n), 0);
  assert.equal(await f.report(BTC, 3n, 0, 0n), 0);
  await f.advance(1_200);
  assert.equal(await f.begin(BTC, 4n), 0);
  await f.votes(4n, 101n, 0, 4);
  assert.equal(await f.as(cy, 'finish_prices', BTC, 1n, 3n), 12);
  const snapshot = await f.snapshot(), {btc, icp, timeout, rounds} = snapshot;
  for (const m of [btc, icp]) assert.deepEqual(m.publishers.map(p => [...p]), publishers.map(p => [...p]));
  assert.deepEqual([btc.epoch, btc.latest, btc.active, btc.published, btc.price, btc.accepted, btc.pending],
    [1n, 4n, [3n, 4n], 1n, 100n * P, 1n, 110n * P]);
  assert.deepEqual([btc.first_ns, btc.latest_ns], [rounds[1].observed_ns, rounds[1].observed_ns]);
  assert.ok(btc.latest_ns > btc.observed_ns);
  assert.deepEqual(rounds.map(r => [r.code, r.round, r.mask, r.decision_mask, r.reason, r.outcome]), [
    [0, 1n, 31, 31, 1, 1], [0, 2n, 31, 31, 1, 3], [0, 3n, 1, 0, 0, 0], [0, 4n, 15, 0, 0, 0],
  ]);
  assert.deepEqual([icp.active, icp.sequence, icp.anchor, icp.price, timeout.mask, timeout.prices[0]],
    [[1n], 1n, 9_950_000_000n, 0n, 1, 0n]);
  assert.ok(icp.anchor_ns > 0n && timeout.arrivals[0] > 0n && timeout.arrivals[1] === 0n);
  return snapshot;
}

async function resumeFeed(ctx, saved) {
  const f = feed(ctx);
  assert.deepEqual(await f.snapshot(), saved);
  // No update (including reserve_status) or manual timeout may rearm the
  // alarm here. The restored driver alone has to publish the fallback.
  await f.advance(3_000);
  const {btc, icp, timeout, rounds} = await f.snapshot();
  assert.deepEqual([btc, rounds], [saved.btc, saved.rounds]);
  assert.deepEqual([timeout.reason, timeout.outcome, timeout.decision_mask, timeout.candidate, timeout.candidate_ns],
    [3, 2, 1, saved.icp.anchor, saved.icp.anchor_ns]);
  assert.ok(timeout.closed_ns >= timeout.dispatch_ns + 8n * SECOND && timeout.closed_ns < timeout.dispatch_ns + 16n * SECOND);
  assert.deepEqual([icp.active, icp.price, icp.source, icp.accepted, icp.fallbacks, icp.published,
    icp.dispatch_ns, icp.observed_ns, icp.applied_ns],
    [[], saved.icp.anchor, 2, 1n, 1n, 1n, timeout.dispatch_ns, saved.icp.anchor_ns, timeout.closed_ns]);
  assert.equal(await f.configure(), 0);
  assert.equal(await f.begin(BTC, 4n), 0);
  assert.equal(await f.anchor(9950n), 0);
  assert.equal(await f.anchor(9951n), 10);
  assert.equal(await f.report(BTC, 4n, 0, 101n * P), 0);
  assert.equal(await f.report(BTC, 4n, 0, 102n * P), 10);
  assert.equal(await f.as(alice, 'report_price', BTC, 1n, 4n, 4, 101n * P), 1);
  assert.deepEqual(await f.snapshot(), {btc, icp, timeout, rounds});
  await f.votes(4n, 101n, 4, 5);
  const current = await f.mark(BTC), newer = await f.sample(BTC, 4n);
  assert.deepEqual([current.active, current.price, current.source, current.accepted, current.published,
    current.pending, current.first_ns, current.latest_ns, current.dispatch_ns, current.observed_ns],
    [[3n], 101n * P, 1, 2n, 4n, 0n, 0n, 0n, newer.dispatch_ns, rounds[3].arrivals[0]]);
  // Round 3 has only a failure before KEEP. Its first valid observations
  // are newer than round 4, so only the dispatch fence protects the mark.
  await f.advance(200);
  await f.votes(3n, 99n, 1, 6);
  const older = await f.sample(BTC, 3n);
  assert.ok(older.observed_ns > current.observed_ns && older.dispatch_ns < current.dispatch_ns);
  assert.deepEqual([older.reason, older.outcome, older.decision_mask, older.sealed.price, older.candidate],
    [1, 5, 63, 99n * P, 0n]);
  assert.deepEqual(await f.mark(BTC), {...current, active: []});
  // The three remaining slots can complete diagnostics after sealing
  // without republishing, even on receipt of the eighth reply.
  await f.votes(4n, 101n, 5, 8);
  const late = await f.sample(BTC, 4n);
  assert.deepEqual([late.mask, late.current.survivors, late.reason, late.decision_mask, late.sealed, late.closed_ns],
    [255, 8, 1, 31, newer.sealed, newer.closed_ns]);
  assert.ok(late.arrivals[5] > newer.closed_ns);
  assert.equal(await f.as(cy, 'finish_prices', ICP, 1n, 1n), 0);
  assert.deepEqual(await f.mark(ICP), icp);
  assert.deepEqual(await f.mark(BTC), {...current, active: []});
  return f.snapshot();
}

async function payout(ctx, s) {
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  assert.deepEqual(await as(alice, 'transfer_status', 910n), s.pending);
  assert.equal(await old(alice, 'execute_transfer', 910n), 0);
  let t = await as(alice, 'transfer_status', 910n);
  for (let i = 0; i < 50 && t.status === 2; i++) {
    await ctx.pic.tick(2);
    t = await as(alice, 'transfer_status', 910n);
  }
  const block = BigInt(s.blocks[BTC].length);
  assert.deepEqual({...t}, {...s.pending, status: 4, attempts: 1, block});
  await checkReceipt(s.ledgers[BTC], block, {from: ctx.canisterId, to: alice, key: 910n, amount: t.amount, created: t.created});
  assert.equal(await as(alice, 'execute_transfer', 910n), 0);
  assert.equal(await old(alice, 'reconcile', 910n, block), 0);
  await ctx.pic.tick(8);
  assert.deepEqual(await old(alice, 'transfer_status', 910n), t);
  const after = await audit(ctx, ctx.current, s, true);
  for (const [i, row] of after.entries()) {
    for (const k of ['orders', 'markets', 'fills', 'd', 'p']) assert.deepEqual(row[k], s.saved[i][k]);
  }
  return after;
}

export async function verify(ctx) {
  const {step, current, previous, state: s} = ctx;
  assert.ok(current.wire.market_mark && current.wire.price_sample && current.wire.report_anchor);
  const old = client(ctx, ctx.baseline), as = client(ctx, current);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual(await audit(ctx, current, s), s.saved);
    s.feed = await configureFeed(ctx);
    assert.deepEqual(await audit(ctx, current, s), s.saved);
    await pause(ctx, current);
    return 'Changed-image KEEP retained direct and partial swaps, a resting order and a payout lock across five ledgers. The empty feed accepted nine reporters, a pending jump and overlapping rounds.';
  }
  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  const end = await resumeFeed(ctx, s.feed);
  assert.equal(await old(alice, ...direct(s.deadline)), 0);
  assert.equal(await as(alice, ...partial(s.deadline)), 0);
  assert.deepEqual(await audit(ctx, current, s), s.saved);
  const paid = await payout(ctx, s);
  assert.deepEqual(await feed(ctx).snapshot(), end);
  // Reuse a round number after rotation. Epoch-one reports must not fill
  // an empty epoch-two slot or restore the previous anchor.
  const f = feed(ctx);
  assert.equal(await ctx.call(current, 'configure_prices', 2n, publishers), 0);
  assert.equal(await ctx.call(current, 'begin_prices', BTC, 2n, 1n), 0);
  assert.equal(await f.report(BTC, 1n, 0, 100n * P), 10);
  assert.equal(await f.anchor(9950n), 10);
  const fresh = await as(cy, 'price_sample', BTC, 2n, 1n);
  assert.deepEqual([fresh.code, fresh.mask, fresh.reason, (await f.mark(ICP)).anchor], [0, 0, 0, 0n]);
  await f.advance(9_000);
  const expired = await as(cy, 'price_sample', BTC, 2n, 1n);
  assert.deepEqual([expired.reason, expired.outcome, (await f.mark(BTC)).price], [3, 4, 0n]);
  assert.deepEqual(await audit(ctx, current, s, true), paid);
  return 'Same-image KEEP preserved the rounds and anchor. The timer published the fallback, a newer primary fenced an old reply, and the original payout settled once.';
}
