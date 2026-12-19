// Stages v8 -> limits v9 -> limits v9 on five local PocketIC ledgers.
// Both buyers authorize the same quantity and cap under private key 41.
// The v8 FOK must leave a single eligible lot untouched for the v9 limit.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, P = 100_000_000n, SECOND = 1_000_000_000n;
const lot = 100_000_000n, cash = 250_000_000n, coins = 250_000_000n, locked = lot / 4n;
const owners = [alice, bo, cy], reader = identity(9);
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const terms = t => [t.asset, t.key, t.side, t.amount, t.price, t.epoch, t.deadline_ns];
const revision = async as => (await as(alice, 'account_snapshot')).revision;

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const r = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([r.paused, r.pending_call_callbacks, r.pending_timer_callbacks], [true, 0n, 0]);
}

async function publish(ctx, id) {
  const old = client(ctx, ctx.baseline);
  assert.equal(await ctx.call(ctx.baseline, 'begin_prices', BTC, 1n, id), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await old(reporters[i], 'report_price', BTC, 1n, id, i, 93n * P), 0);
  }
  await ctx.pic.tick(20);
  const m = await old(reader, 'market_mark', BTC);
  assert.deepEqual([m.epoch, m.source, m.published, m.price], [1n, 1, id, 93n * P]);
  return m;
}

// Each pair gives [free, held] for quote and base respectively. The
// independent withdrawal lock is never counted towards a sale.
const positions = {
  v8: [[cash, 0n, 0n, 0n], [0n, 0n, lot, 125_000_000n], [47_798_000n, 202_202_000n, 0n, 0n]],
  second: [[48_799_000n, 101_101_000n, 80_000_000n, 20_000_000n],
    [99_950_000n, 0n, 50_000_000n, 75_000_000n], [cash, 0n, 0n, 0n]],
  expired: [[48_799_000n, 101_101_000n, lot, 0n],
    [99_950_000n, 0n, 50_000_000n, 75_000_000n], [cash, 0n, 0n, 0n]],
  maker: [[48_824_250n, 50_550_500n, 150_000_000n, 0n],
    [150_399_500n, 0n, 50_000_000n, 25_000_000n], [cash, 0n, 0n, 0n]],
  closed: [[99_374_750n, 0n, 150_000_000n, 0n],
    [150_399_500n, 0n, 50_000_000n, 25_000_000n], [cash, 0n, 0n, 0n]],
};

async function audit(ctx, image, s, phase) {
  const as = client(ctx, image), old = client(ctx, ctx.baseline);
  const rev = await revision(as), snapshots = [];
  for (const [i, who] of owners.entries()) {
    const snapshot = await as(who, 'account_snapshot');
    assert.deepEqual(await old(who, 'account_snapshot'), snapshot);
    const {now, ...wallet} = snapshot.wallet.wallet;
    const [free, held, base, reserved] = positions[phase][i];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), [
      [free, held, 0n], [base, reserved, who === bo ? locked : 0n],
      ...s.ledgers.slice(2).map(() => [0n, 0n, 0n]),
    ]);
    assert.equal(snapshot.revision, rev);
    const expected = s.rows.filter(e => e.who === who).reverse().map(e => e.row);
    const page = await old(who, 'stage_page', 0n, 32);
    assert.deepEqual([page.code, page.revision, page.next, page.rows], [0, rev, 0n, expected]);
    snapshots.push({...snapshot, wallet: {...snapshot.wallet, wallet}, stages: page.rows});
  }
  assert.deepEqual(await old(bo, 'transfer_status', 910n), s.pending);
  const fees = {v8: 0n, second: 150_000n, expired: 150_000n, maker: 225_750n, closed: 225_750n}[phase];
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
  return snapshots;
}

async function park(as, s, who, side, key, amount, price, deadline_ns, reserved, fok = false) {
  const t = {asset: BTC, epoch: 1n, key, side, amount, price: price * P, deadline_ns};
  const ordinal = BigInt(s.rows.filter(e => e.who === who).length + 1);
  assert.equal(await as(who, fok ? 'stage_fok' : 'stage_limit', ...terms(t)), 0);
  const row = await as(who, 'stage_status', key);
  assert.ok(row.created_ns > 0n && row.created_ns < deadline_ns);
  assert.deepEqual({...row}, {code: 0, ...t, sequence: BigInt(s.rows.length + 1), ordinal, reserved,
    status: fok ? 1 : 17, source: 0, created_ns: row.created_ns, final_ns: 0n, order_id: 0n,
    round: 0n, dispatch_ns: 0n, observed_ns: 0n, applied_ns: 0n, mark: 0n, gross: 0n, fee: 0n});
  const e = {who, row, fok};
  s.rows.push(e);
  return e;
}

async function release(as, entry, m, order_id, gross, fee) {
  const {who, row} = entry;
  const receipt = await as(who, 'stage_status', row.key);
  const {final_ns} = receipt;
  assert.ok(row.created_ns < m.dispatch_ns && m.dispatch_ns <= m.applied_ns &&
    m.applied_ns <= final_ns && final_ns < row.deadline_ns);
  assert.deepEqual({...receipt}, {...row, status: entry.fok ? 3 : 18, order_id, gross, fee, final_ns,
    mark: m.price, source: m.source, round: m.published, dispatch_ns: m.dispatch_ns,
    observed_ns: m.observed_ns, applied_ns: m.applied_ns});
  entry.row = receipt;
}

// Check owner ordinals and both sets of clients at one committed revision.
// The stage receipt freezes the release totals. A second maker execution
// changes the nested ticket and private fills only.
async function replay(ctx, s) {
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  const rev = await revision(as);
  for (const {who, row: r, fok} of s.rows) {
    const send = fok ? 'stage_fok' : 'stage_limit';
    assert.equal(await (fok ? old : as)(who, send, ...terms(r)), 0);
    assert.equal(await as(who, send, ...terms({...r, amount: r.amount + 1n})), 10);
    assert.equal(await as(who, fok ? 'stage_limit' : 'stage_fok', ...terms(r)), 10);
    assert.equal(await old(who, 'order', BTC, r.key, r.side, r.amount, r.price, fok ? 2 : 0, r.deadline_ns), 10);
    assert.deepEqual(await old(who, 'stage_status', r.key), r);
    const [order] = await old(who, 'order_status', [r.key]);
    assert.equal(order?.some.order.id ?? 0n, r.order_id);
    const detail = await as(who, 'stage_detail', r.key);
    assert.deepEqual(detail.receipt, r);
    if (r.status === 18) {
      const t = detail.order.some;
      assert.deepEqual(t, order.some.order);
      assert.deepEqual([t.id, t.key, t.amount, t.side, t.kind, t.price, t.created_ns, t.deadline_ns],
        [r.order_id, r.key, r.amount, r.side, 0, r.price, r.final_ns, r.deadline_ns]);
    } else assert.equal(detail.order, null);
    if (r.status === 3) {
      const t = order.some.order;
      assert.deepEqual([t.kind, t.status, t.filled, t.held, t.fee, t.gross], [2, 5, 0n, 0n, 0n, 0n]);
    }
    const last = s.rows.filter(e => e.who === who).at(-1).row.ordinal;
    const page = await as(who, 'stage_list', r.ordinal === last ? 0n : r.ordinal + 1n, 1);
    assert.deepEqual([page.code, page.revision, page.next, page.rows],
      [0, rev, r.ordinal > 1n ? r.ordinal : 0n, [detail]]);
  }
  assert.deepEqual((await as(reader, 'stage_list', 0n, 32)).rows, []);
  const unknown = await as(reader, 'stage_detail', 41n);
  assert.deepEqual([unknown.receipt.code, unknown.order], [8, null]);
  assert.equal(await revision(as), rev);
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.stage_fok && !baseline.wire.stage_limit);
  const ledgers = await installLedgers(ctx, [cy]);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, asset, amount] of [[alice, USD, cash], [cy, USD, cash], [bo, BTC, coins]]) {
    const key = 900n, l = ledgers[asset], block = await l.push(who, amount, key);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, key, amount});
    assert.equal(await as(who, 'claim_push', asset, amount, key, block), 0);
  }
  const now = await nowNs(ctx.pic);
  assert.equal(await as(bo, 'prepare_withdraw', BTC, locked - ledgers[BTC].fee, 910n, now + 600n * SECOND), 0);
  const pending = await as(bo, 'transfer_status', 910n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, locked]);
  assert.equal(await as(bo, 'order', BTC, 10n, SELL, lot, 100n * P, 0, 0n), 0);
  assert.equal(await as(bo, 'order', BTC, 11n, SELL, lot / 4n, 110n * P, 0, 0n), 0);
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  const s = {ledgers, pending, blocks: await histories(ledgers), rows: []};
  s.fok = await park(as, s, cy, BUY, 41n, 2n * lot, 101n, now + 14n * SECOND, 202_202_000n, true);
  s.saved = await audit(ctx, baseline, s, 'v8');
  await drain(ctx, baseline);
  return s;
}

// Every post-only bid crosses Bo's second ask. The killed receipts force
// packing without touching either participant's funds or execution IDs.
async function fillSlots(as, from, count) {
  const head = async () => (await as(cy, 'maker_state')).through;
  assert.equal(await head(), BigInt(from));
  for (let i = 0; i < count; i += 32) {
    const items = Array.from({length: Math.min(32, count - i)}, (_, j) => ({
      asset: BTC, key: BigInt(1000 + from + i + j), side: BUY, amount: 100n, price: 110n * P,
      deadline_ns: 0n, post_only: true,
    }));
    assert.deepEqual([...await as(cy, 'maker_batch', items)], items.map(() => 0));
  }
  assert.equal(await head(), BigInt(from + count));
}

async function bid(as, s, status, held) {
  const {receipt, order: {some: t}} = await as(alice, 'stage_detail', 41n);
  assert.deepEqual(receipt, s.bid.row);
  const later = s.sale.row.status === 18;
  assert.deepEqual([t.id, t.status, t.held, t.filled, t.remaining, t.gross, t.fee],
    [4n, status, held, later ? 150_000_000n : lot, later ? 50_000_000n : lot,
      later ? 150_500_000n : 100_000_000n, later ? 125_250n : 100_000n]);
  const fills = await as(alice, 'my_fills', 0n, 10);
  assert.deepEqual(fills.map(({fill: f}) => [f.id, f.key, f.at_ns, f.maker, f.price, f.amount, f.fee]), [
    [1n, 41n, receipt.final_ns, false, 100n * P, lot, 100_000n],
    ...(later ? [[2n, 41n, s.sale.row.final_ns, true, 101n * P, lot / 2n, 25_250n]] : []),
  ]);
  return {t, fills};
}

export async function verify(ctx) {
  const {step, state: s, current, previous, baseline, pic} = ctx;
  const as = client(ctx, current), old = client(ctx, baseline);
  assert.ok(current.wire.stage_limit && current.wire.stage_detail && current.wire.stage_list);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual(await audit(ctx, current, s, 'v8'), s.saved);
    await replay(ctx, s);
    s.bid = await park(as, s, alice, BUY, 41n, 2n * lot, 101n, s.fok.row.deadline_ns, 202_202_000n);
    await replay(ctx, s);
    await pic.advanceTime(1_200);
    const m = await publish(ctx, 1n);
    await release(as, s.fok, m, 3n, 0n, 0n);
    await release(as, s.bid, m, 4n, 100_000_000n, 100_000n);
    const now = await nowNs(pic);
    s.short = await park(as, s, alice, SELL, 42n, lot / 5n, 102n, now + 2n * SECOND, lot / 5n);
    s.sale = await park(as, s, bo, SELL, 42n, lot / 2n, 100n, now + 14n * SECOND, lot / 2n);
    await replay(ctx, s);
    s.live = await bid(as, s, 1, 101_101_000n);
    s.saved = await audit(ctx, current, s, 'second');
    await drain(ctx, current);
    return 'Changed-image KEEP preserved the funded FOK and payout lock. The FOK killed without a fill. A separate limit spent 100.100 and kept 101.101 reserved. Two more limits waited.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  assert.deepEqual(await bid(as, s, 1, 101_101_000n), s.live);
  assert.deepEqual(await audit(ctx, current, s, 'second'), s.saved);
  // No ingress after advancing time. The restored alarm must refund just
  // Alice's short sale, leaving her separate bid and Bo's later sale intact.
  await pic.advanceTime(2_200);
  await pic.tick(20);
  const expired = await old(alice, 'stage_status', 42n);
  assert.ok(expired.final_ns >= s.short.row.deadline_ns);
  assert.deepEqual({...expired}, {...s.short.row, status: 21, final_ns: expired.final_ns});
  s.short.row = expired;
  await replay(ctx, s);
  await audit(ctx, current, s, 'expired');
  await fillSlots(old, 4, 124);
  await replay(ctx, s);
  const mark = await publish(ctx, 2n);
  await release(as, s.sale, mark, 129n, 50_500_000n, 50_500n);
  assert.equal((await as(bo, 'stage_detail', 42n)).order.some.status, 2);
  assert.equal(await old(bo, 'cancel', 42n), 13);
  await bid(as, s, 1, 50_550_500n);
  await replay(ctx, s);
  await audit(ctx, current, s, 'maker');

  // A later pending round must not keep the released remainder locked.
  await pic.advanceTime(1_200);
  assert.equal(await ctx.call(baseline, 'begin_prices', BTC, 1n, 3n), 0);
  const before = await revision(as);
  assert.equal(await old(alice, 'cancel_stage', 41n), 0);
  assert.equal(await old(alice, 'cancel', 41n), 0);
  assert.equal(await revision(as), before + 1n);
  const closed = await bid(as, s, 3, 0n);
  await audit(ctx, current, s, 'closed');
  // At ID 129 the compacted image has two survivors and the new seller.
  // The next 126 tickets retire the cancelled bidder and the filled sale.
  await fillSlots(old, 129, 126);
  await pic.advanceTime(16_000);
  await pic.tick(16);
  await replay(ctx, s);
  const rev = await revision(as);
  assert.equal(await as(alice, 'cancel_stage', 41n), 0);
  assert.equal(await old(alice, 'cancel', 41n), 0);
  assert.equal(await as(bo, 'cancel_stage', 42n), 13);
  assert.equal(await revision(as), rev);
  assert.deepEqual(await bid(as, s, 3, 0n), closed);
  const accounts = await audit(ctx, current, s, 'closed');
  for (const [i, id] of [[0, 4n], [1, 129n]]) {
    const archive = await old(owners[i], 'account_archive', rev, 0n, 0n);
    assert.equal(archive.code, 0);
    const detail = await as(owners[i], 'stage_detail', i ? 42n : 41n);
    assert.deepEqual(archive.orders.find(r => r.order.id === id).order, detail.order.some);
    assert.ok(!accounts[i].markets.some(m => m.orders.some(t => t.id === id)));
  }
  assert.equal(await old(bo, 'cancel_transfer', 910n), 0);
  assert.equal(await as(bo, 'cancel_transfer', 910n), 0);
  assert.equal((await as(bo, 'transfer_status', 910n)).status, 6);
  const {free, held, locked: remaining} = (await old(bo, 'wallet')).assets[BTC];
  assert.deepEqual([free, held, remaining], [75_000_000n, 25_000_000n, 0n]);
  assert.equal(await revision(as), rev + 1n);
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  return 'Same-image KEEP preserved the live bid, two waiting limits and payout lock. One expired. The other filled 0.5 at 101. Cancellation released only 50.5505. Two compactions preserved the receipts and all five ledger histories.';
}
