// Local handles -> stall -> stall. All customers see the same mark and asks.
// The predecessor's authorization must never acquire fallback permissions.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, P = 100_000_000n, SECOND = 1_000_000_000n;
const lot = 100_000_000n, cash = 250_000_000n, coins = 250_000_000n, locked = lot / 4n;
const owners = [alice, bo, cy], reader = identity(9);
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const revision = async as => (await as(alice, 'account_snapshot')).revision;
const terms = r => [r.asset, r.key, r.side, r.amount, r.price, r.epoch, r.deadline_ns];
const method = (stall, fok) => 'stage_' + (stall ? 'stall_' : '') + (fok ? 'fok' : 'limit');

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const r = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([r.paused, r.pending_call_callbacks, r.pending_timer_callbacks], [true, 0n, 0]);
}

async function park(as, s, who, key, side, amount, price, deadline_ns, reserved, stall, fok) {
  const t = {asset: BTC, epoch: 1n, key, side, amount, price: price * P, deadline_ns};
  const status = (stall ? 32 : 0) + (fok ? 1 : 17);
  const ordinal = BigInt(s.rows.filter(e => e.who === who).length + 1);
  assert.equal(await as(who, method(stall, fok), ...terms(t)), 0);
  const row = await as(who, 'stage_status', key);
  assert.ok(row.created_ns > 0n && row.created_ns < deadline_ns);
  assert.equal(deadline_ns - row.created_ns > 15n * SECOND, stall);
  assert.deepEqual({...row}, {code: 0, ...t, sequence: BigInt(s.rows.length + 1), ordinal, reserved,
    status, source: 0, created_ns: row.created_ns, final_ns: 0n, order_id: 0n,
    round: 0n, dispatch_ns: 0n, observed_ns: 0n, applied_ns: 0n, mark: 0n, gross: 0n, fee: 0n});
  const entry = {who, stall, fok, row};
  s.rows.push(entry);
  return entry;
}

async function finish(as, s, entry, status, source, order_id = 0n, gross = 0n, fee = 0n) {
  const {who, row: r} = entry;
  const row = await as(who, 'stage_status', r.key);
  const {final_ns} = row;
  if (!source) assert.ok(final_ns >= r.deadline_ns);
  else {
    assert.ok(final_ns < r.deadline_ns && final_ns >= s.mark.applied_ns);
    if (source === 1) assert.ok(s.mark.dispatch_ns > r.created_ns);
    else {
      assert.ok(s.mark.dispatch_ns <= r.created_ns);
      assert.ok(final_ns >= r.created_ns + 15n * SECOND);
    }
  }
  const {dispatch_ns, observed_ns, applied_ns} = s.mark;
  const evidence = source === 1 || source === 3 ?
    {mark: 10n * P, round: 1n, dispatch_ns, observed_ns, applied_ns} : {};
  assert.deepEqual({...row}, {...r, status, source, order_id, gross, fee, final_ns, ...evidence});
  entry.row = row;
}

// Each pair gives [free, held] for quote and base respectively. The separate
// payout lock stays unavailable throughout both upgrades and both executions.
const positions = {
  legacy: [[225_175_200n, 24_824_800n, 0n, 0n], [0n, 0n, lot, 125_000_000n], [237_988_000n, 12_012_000n]],
  expired: [[cash, 0n, 0n, 0n], [0n, 0n, lot, 125_000_000n], [cash, 0n]],
  waiting: [[229_629_650n, 10_210_200n, lot, 0n], [10_144_925n, 0n, lot / 4n, lot], [cash, 0n]],
  filled: [[229_632_200n, 5_105_100n, 150_000_000n, 0n], [15_239_825n, 0n, lot / 2n, lot / 4n], [cash, 0n]],
  closed: [[234_737_300n, 0n, 150_000_000n, 0n], [15_239_825n, 0n, lot / 2n, lot / 4n], [cash, 0n]],
};

// Query-only so the first read after KEEP cannot repair a missing timer.
async function observe(ctx, image, s, phase) {
  const as = client(ctx, image), old = client(ctx, ctx.baseline);
  const rev = await revision(as), accounts = [], tickets = new Map();
  const {now_ns, ...mark} = await as(reader, 'market_mark', BTC);
  assert.deepEqual(mark, s.mark);
  for (const [i, who] of owners.entries()) {
    const snapshot = await as(who, 'account_snapshot');
    assert.equal(snapshot.revision, rev);
    assert.deepEqual(await old(who, 'account_snapshot'), snapshot);
    const {now, ...wallet} = snapshot.wallet.wallet;
    const [free, held, base = 0n, reserved = 0n] = positions[phase][i];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), [
      [free, held, 0n], [base, reserved, who === bo ? locked : 0n],
      ...s.ledgers.slice(2).map(() => [0n, 0n, 0n]),
    ]);
    const expected = s.rows.filter(e => e.who === who).reverse().map(e => e.row);
    const page = await old(who, 'stage_list', 0n, 32);
    assert.deepEqual([page.code, page.revision, page.next, page.rows.map(d => d.receipt)], [0, rev, 0n, expected]);
    accounts.push({...snapshot, wallet: {...snapshot.wallet, wallet}, stages: page.rows});
    for (const d of page.rows) {
      const r = d.receipt;
      assert.deepEqual(await as(who, 'stage_detail', r.key), d);
      const [row] = await old(who, 'order_status', [r.key]);
      if (!r.order_id) {
        assert.deepEqual([d.order, row], [null, null]);
        continue;
      }
      const t = d.order.some;
      assert.deepEqual(row.some.order, t);
      const effective = {3: 8n * P, 4: 1_020_000_000n, 5: 980_000_000n}[r.order_id];
      assert.deepEqual([t.id, t.key, t.kind, t.side, t.amount, t.price, t.created_ns, t.deadline_ns],
        [r.order_id, r.key, 0, r.side, r.amount, effective, r.final_ns, r.deadline_ns]);
      tickets.set(t.id, t);
    }
  }
  assert.equal(tickets.get(3n).status, phase === 'legacy' ? 1 : 3);
  const partial = phase === 'waiting', second = phase === 'filled' || phase === 'closed';
  if (partial || second) {
    const t = tickets.get(4n);
    assert.deepEqual([t.status, t.held, t.filled, t.remaining, t.gross, t.fee], [
      phase === 'closed' ? 3 : 1, positions[phase][0][1], partial ? lot : 150_000_000n,
      partial ? lot : lot / 2n, partial ? 10_150_000n : 15_250_000n, partial ? 10_150n : 12_700n,
    ]);
  }
  if (second) {
    const t = tickets.get(5n);
    assert.deepEqual([t.status, t.held, t.filled, t.remaining, t.gross, t.fee],
      [2, 0n, lot / 2n, 0n, 5_100_000n, 5_100n]);
  }
  const fills = async who => (await old(who, 'my_fills', 0n, 10)).map(({fill: f}) =>
    [f.id, f.key, f.at_ns, f.maker, f.price, f.amount, f.fee]);
  const firstTime = s.bid?.row.final_ns, nextTime = s.sale?.row.final_ns;
  assert.deepEqual(await fills(alice), [
    ...(partial || second ? [[1n, 42n, firstTime, false, 1_015_000_000n, lot, 10_150n]] : []),
    ...(second ? [[2n, 42n, nextTime, true, 1_020_000_000n, lot / 2n, 2_550n]] : []),
  ]);
  assert.deepEqual(await fills(bo), [
    ...(partial || second ? [[1n, 10n, firstTime, true, 1_015_000_000n, lot, 5_075n]] : []),
    ...(second ? [[2n, 42n, nextTime, false, 1_020_000_000n, lot / 2n, 5_100n]] : []),
  ]);
  assert.deepEqual(await fills(cy), []);
  assert.deepEqual(await old(bo, 'transfer_status', 910n), s.pending);
  const [outsideCap] = await old(bo, 'order_status', [11n]);
  const ask = outsideCap.some.order;
  assert.deepEqual([ask.id, ask.price, ask.status, ask.held, ask.filled], [2n, 11n * P, 1, locked, 0n]);
  return {rev, accounts};
}

async function audit(ctx, image, s, phase) {
  const {rev, accounts} = await observe(ctx, image, s, phase);
  const fees = {legacy: 0n, expired: 0n, waiting: 15_225n, filled: 22_875n, closed: 22_875n}[phase];
  for (const l of s.ledgers) {
    const k = l.asset, total = [2n * cash, coins, 0n, 0n, 0n][k];
    const r = await ctx.call(image, 'reserve_status', k);
    assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities, r.fees, r.locked],
      [true, true, false, rev, total, total, k === USD ? fees : 0n, k === BTC ? locked : 0n]);
    assert.equal(await l.reserve(), total);
    const outside = await l.balance(alice) + await l.balance(bo) + await l.balance(cy);
    assert.equal(await l.actor.icrc1_total_supply(), outside + total);
  }
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  return {rev, accounts};
}

// The policy belongs to the original request, even after expiry or archival.
async function replay(ctx, s) {
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  const rev = await revision(as);
  for (const {who, stall, fok, row} of s.rows) {
    assert.equal(await (stall ? as : old)(who, method(stall, fok), ...terms(row)), 0);
    assert.equal(await (stall ? old : as)(who, method(!stall, fok), ...terms(row)), 10);
    assert.equal(await as(who, method(stall, !fok), ...terms(row)), 10);
    assert.equal(await as(who, method(stall, fok), ...terms({...row, deadline_ns: row.deadline_ns + 1n})), 10);
    assert.deepEqual(await old(who, 'stage_status', row.key), row);
  }
  assert.deepEqual((await old(reader, 'stage_list', 0n, 32)).rows, []);
  assert.equal(await revision(as), rev);
}

export async function seed(ctx) {
  const {baseline, pic} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.cancel_released && !baseline.wire.stage_stall_fok && !baseline.wire.stage_stall_limit);
  const roles = [ctx.sender, reader, ...owners, ...reporters];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const ledgers = await installLedgers(ctx, [cy]);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, asset, amount] of [[alice, USD, cash], [cy, USD, cash], [bo, BTC, coins]]) {
    const key = 900n, l = ledgers[asset], block = await l.push(who, amount, key);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, key, amount});
    assert.equal(await as(who, 'claim_push', asset, amount, key, block), 0);
  }
  const now = await nowNs(pic);
  assert.equal(await as(bo, 'prepare_withdraw', BTC, locked - ledgers[BTC].fee, 910n, now + 600n * SECOND), 0);
  const pending = await as(bo, 'transfer_status', 910n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, locked]);
  assert.equal(await as(bo, 'order', BTC, 10n, SELL, lot, 1_015_000_000n, 0, 0n), 0);
  assert.equal(await as(bo, 'order', BTC, 11n, SELL, locked, 11n * P, 0, 0n), 0);
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  const s = {ledgers, pending, blocks: await histories(ledgers), rows: []};
  const legacy = await park(as, s, alice, 40n, BUY, lot / 10n, 8n, now + 14n * SECOND, 800_800n, false, false);
  await pic.advanceTime(1_200);
  assert.equal(await ctx.call(baseline, 'begin_prices', BTC, 1n, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await as(reporters[i], 'report_price', BTC, 1n, 1n, i, 10n * P), 0);
  }
  await pic.tick(20);
  const {now_ns, ...mark} = await as(reader, 'market_mark', BTC);
  assert.deepEqual([mark.epoch, mark.source, mark.published, mark.price], [1n, 1, 1n, 10n * P]);
  s.mark = mark;
  await finish(as, s, legacy, 18, 1, 3n);
  const cut = await nowNs(pic) + 14n * SECOND;
  s.shortFok = await park(as, s, cy, 41n, BUY, lot, 12n, cut, 12_012_000n, false, true);
  s.shortBid = await park(as, s, alice, 41n, BUY, 2n * lot, 12n, cut, 24_024_000n, false, false);
  s.saved = await audit(ctx, baseline, s, 'legacy');
  await drain(ctx, baseline);
  return s;
}

export async function verify(ctx) {
  const {step, state: s, current, previous, baseline, pic} = ctx;
  const as = client(ctx, current), old = client(ctx, baseline);
  assert.ok(current.wire.stage_stall_limit && current.wire.stage_stall_fok);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual(await audit(ctx, current, s, 'legacy'), s.saved);
    await replay(ctx, s);
    assert.equal(await old(alice, 'cancel_released', 3n), 0);
    await pic.advanceTime(15_200);
    await pic.tick(20);
    await finish(as, s, s.shortFok, 5, 0);
    await finish(as, s, s.shortBid, 21, 0);
    const expired = await audit(ctx, current, s, 'expired');
    assert.equal(expired.rev, s.saved.rev + 2n); // One cancel and one shared sweep.
    await replay(ctx, s);

    // The second ask at 11 crosses the submitted price but exceeds the
    // authorized fallback ceiling. It must remain available to its owner.
    const cut = await nowNs(pic) + 55n * SECOND;
    s.bid = await park(as, s, alice, 42n, BUY, 2n * lot, 12n, cut, 24_024_000n, true, false);
    await pic.advanceTime(15_200);
    await pic.tick(20);
    await finish(as, s, s.bid, 50, 3, 4n, 10_150_000n, 10_150n);
    const sellCut = await nowNs(pic) + 50n * SECOND;
    s.fok = await park(as, s, bo, 41n, SELL, lot / 4n, 8n, sellCut, lot / 4n, true, true);
    s.sale = await park(as, s, bo, 42n, SELL, lot / 2n, 8n, sellCut, lot / 2n, true, false);
    await replay(ctx, s);
    s.saved = await audit(ctx, current, s, 'waiting');
    assert.equal(s.saved.rev, expired.rev + 4n);
    await drain(ctx, current);
    return 'Changed-image KEEP preserved the legacy bid, two short holds and a payout lock. Both short orders expired. A new bid capped at 12 filled one at 10.15 and rested at 10.20.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  assert.deepEqual(await observe(ctx, current, s, 'waiting'), s.saved);
  // Neither sales cutoff nor the bid expiry is due. No ingress drives
  // settlement here. The reinstalled Reactor must arm the 15-second wake.
  await pic.advanceTime(14_800);
  await pic.tick(20);
  assert.deepEqual(await old(bo, 'stage_status', 41n), s.fok.row);
  assert.deepEqual(await old(bo, 'stage_status', 42n), s.sale.row);
  assert.equal(await revision(as), s.saved.rev);
  await pic.advanceTime(400);
  await pic.tick(20);
  await finish(old, s, s.fok, 35, 5);
  await finish(old, s, s.sale, 50, 3, 5n, 5_100_000n, 5_100n);
  const filled = await audit(ctx, current, s, 'filled');
  assert.equal(filled.rev, s.saved.rev + 2n);
  await replay(ctx, s);
  assert.equal(await as(bo, 'cancel_released', 4n), 8);
  assert.equal(await old(bo, 'cancel_released', 5n), 13);
  assert.equal(await old(alice, 'cancel_released', 4n), 0);
  assert.equal(await as(alice, 'cancel_stage', 42n), 0);
  const closed = await audit(ctx, current, s, 'closed');
  assert.equal(closed.rev, filled.rev + 1n);
  const free = audit => audit.accounts[0].wallet.wallet.assets[USD].free;
  assert.equal(free(closed) - free(filled), 5_105_100n);

  // Force the repriced bid and sale into the archive. The held ask at 11
  // kills every post-only submission without a further execution.
  for (let start = 5; start < 129; start += 32) {
    const items = Array.from({length: Math.min(32, 129 - start)}, (_, i) => ({
      asset: BTC, key: BigInt(1000 + start + i), side: BUY, amount: 100n, price: 11n * P,
      deadline_ns: 0n, post_only: true,
    }));
    assert.deepEqual([...await old(cy, 'maker_batch', items)], items.map(() => 0));
  }
  const rev = await revision(as);
  assert.equal(rev, closed.rev + 124n);
  for (const [who, id] of [[alice, 4n], [bo, 5n]]) {
    const archive = await old(who, 'account_archive', rev, 0n, 0n);
    assert.equal(archive.code, 0);
    const {order} = await as(who, 'stage_detail', 42n);
    assert.deepEqual(archive.orders.find(r => r.order.id === id).order, order.some);
  }
  await pic.advanceTime(51_000);
  await pic.tick(20);
  await replay(ctx, s);
  assert.equal(await as(alice, 'cancel_released', 4n), 0);
  assert.equal(await old(bo, 'cancel_released', 5n), 13);
  assert.equal((await audit(ctx, current, s, 'closed')).rev, rev);
  return 'Same-image KEEP preserved the repriced bid and two waiting sales. The timer killed the FOK and sold 0.5 at 10.20. Closing the bid released 5.1051. All five ledger histories matched.';
}
