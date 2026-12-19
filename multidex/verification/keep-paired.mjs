// Local KEEP from artifacts/direct (v5) to paired swaps, then restart v6.
// The v5 client continues to read the former order, fill and payment APIs.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ICP = 3, BUY = 0, SELL = 1, P = 100_000_000n;
const owners = [alice, bo], cash = 1_000_000n, source = 100_000n, target = 50_000n, lock = 10_000n;
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const order = (asset, key, side, n, price) => ['order', asset, key, side, n, price * P, 0, 0n];
const direct = (deadline, key) => ['direct_swap', BTC, SELL, true, key, 2_000n, 200n * P,
  key === 50n ? 3_996n : 3_997n, deadline];
const exact = (deadline, sell = 60n, buy = 61n) =>
  ['cross_swap', BTC, ICP, sell, buy, 2_000n, 200n * P, 3_000n, 100n * P, deadline];
const terms = (sell_key, absolute, full, deadline_ns) => ({
  source: BTC, target: ICP, sell_key, buy_key: sell_key + 1n, requested: 10_000n,
  floor: 200n * P, cap: 100n * P, absolute, full, deadline_ns,
});
const amounts = t => [t.requested, t.floor, t.cap, t.absolute, t.full, t.deadline_ns];
const send = (as, t) => as(alice, 'partial_swap', t.source, t.target, t.sell_key, t.buy_key, ...amounts(t));
const noIDs = {first_fill: 0n, last_sale: 0n, last_fill: 0n};
const killed = reason => ({status: 5, reason, sold: 0n, received: 0n, sale_gross: 0n, sale_fee: 0n,
  buy_gross: 0n, buy_fee: 0n, residual: 0n, ...noIDs});
// At two quote atoms per BTC atom, selling 3,507 would net 7,007,
// one short of the 7,008 debit. Selling 3,508 leaves one free cash atom.
const thin = {status: 2, reason: 0, sold: 3_508n, received: 7_001n, sale_gross: 7_016n, sale_fee: 7n,
  buy_gross: 7_001n, buy_fee: 7n, residual: 1n, first_fill: 4n, last_sale: 4n, last_fill: 5n};
const deeper = {status: 2, reason: 0, sold: 4_509n, received: 9_000n, sale_gross: 9_018n, sale_fee: 9n,
  buy_gross: 9_000n, buy_fee: 9n, residual: 0n, first_fill: 6n, last_sale: 6n, last_fill: 7n};

async function preview(as, t, result) {
  const q = await as(alice, 'partial_quote', t.source, t.target, ...amounts(t));
  const {assets} = await as(alice, 'wallet');
  const view = rows => rows.map(r => ({...r}));
  const sale_plan = result.sold ? [{amount: result.sold, price: t.floor, gross: result.sale_gross, fee: result.sale_fee}] : [];
  const buy_plan = result.received ? [{amount: result.received, price: t.cap, gross: result.buy_gross, fee: result.buy_fee}] : [];
  assert.ok(q.created_ns > 0n && q.created_ns < t.deadline_ns);
  assert.deepEqual({...q, sale_plan: view(q.sale_plan), buy_plan: view(q.buy_plan)}, {
    code: 0, ...t, sell_key: 0n, buy_key: 0n, created_ns: q.created_ns, ...result, ...noIDs,
    free_source: assets[BTC].free, free_target: assets[ICP].free, free_quote: assets[USD].free,
    sale_plan, buy_plan,
  });
}

async function commit(as, s, t, result, id) {
  await preview(as, t, result);
  assert.equal((await as(alice, 'partial_status', t.sell_key)).code, 8);
  // Recover the decision from the owner receipt alone, as after a lost reply.
  await send(as, t);
  const row = await as(alice, 'partial_status', t.sell_key);
  const {created_ns} = row;
  assert.ok(created_ns > 0n && created_ns < t.deadline_ns);
  assert.deepEqual({...row}, {code: 0, ...t, created_ns, ...result, free_source: 0n, free_target: 0n,
    free_quote: 0n, sale_plan: [], buy_plan: []});
  const tickets = await as(alice, 'order_status', [t.sell_key, t.buy_key]);
  for (const [i, opt] of tickets.entries()) {
    const {asset, order: r} = opt.some;
    const amount = i ? result.received : t.requested, filled = i ? result.received : result.sold;
    assert.equal(asset, i ? ICP : BTC);
    assert.deepEqual({...r}, {id: id + BigInt(i), key: i ? t.buy_key : t.sell_key,
      route_peer: i ? t.sell_key : t.buy_key, kind: 6, side: i ? BUY : SELL, status: result.status,
      amount, filled, remaining: amount - filled, held: 0n, price: i ? t.cap : t.floor,
      gross: i ? result.buy_gross : result.sale_gross, fee: i ? result.buy_fee : result.sale_fee,
      created_ns, deadline_ns: t.deadline_ns});
  }
  s.pairs.push({t, row, tickets});
  assert.equal(await send(as, t), 0);
  assert.deepEqual(await as(alice, 'partial_status', t.sell_key), row);
}

// Each old-client bid crosses the funded ICP ask, so post-only admission
// records one killed order with no effect on depth, balances or fills.
async function pad(as, start) {
  for (let i = 0; i < 120; i += 32) {
    const items = Array.from({length: Math.min(32, 120 - i)}, (_, j) => ({
      asset: ICP, key: BigInt(start + i + j), side: BUY, amount: 100n, price: 100n * P,
      deadline_ns: 0n, post_only: true,
    }));
    assert.deepEqual([...await as(alice, 'maker_batch', items)], items.map(() => 0));
  }
}

async function archived(as, who, revision) {
  const orders = [], fills = [];
  for (let i = 0; i < 4; i++) {
    const page = await as(who, 'account_archive', revision, orders.at(-1)?.order.id ?? 0n, fills.at(-1)?.fill.id ?? 0n);
    assert.deepEqual([...page.owner], [...who.toUint8Array()]);
    assert.deepEqual([page.code, page.revision], [0, revision]);
    for (const r of page.orders) {
      assert.ok(r.order.id > (orders.at(-1)?.order.id ?? 0n));
      orders.push(r);
    }
    fills.push(...page.fills);
    if (!page.has_more) return {orders, fills};
  }
  assert.fail('archive did not drain');
}

async function privatePages(as, s, revision) {
  // Owner order differs from insertion order. Page through both archived
  // pairs and the working suffix, without exposing other owners' data.
  for (const who of [alice, bo, cy]) {
    const expected = who === alice ? s.pairs.map(p => p.row).sort((a, b) => Number(a.sell_key - b.sell_key)) : [];
    for (let i = 0; i <= expected.length; i++) {
      const page = await as(who, 'partial_page', i ? expected[i - 1].sell_key : 0n, 1);
      assert.deepEqual([...page.owner], [...who.toUint8Array()]);
      assert.deepEqual([page.revision, page.items, page.more],
        [who === cy ? 0n : revision, expected.slice(i, i + 1), i + 1 < expected.length]);
    }
    for (const {t, row} of s.pairs) {
      const r = await as(who, 'partial_status', t.sell_key);
      if (who === alice) assert.deepEqual(r, row);
      else assert.equal(r.code, 8);
      assert.equal((await as(who, 'partial_status', t.buy_key)).code, 8);
    }
    for (const key of [50n, 60n, 61n]) assert.equal((await as(who, 'partial_status', key)).code, 8);
  }
}

function expectedFills(phase, maker) {
  const slices = [
    // asset, taker key, maker key, amount, price, gross, taker fee, maker fee
    [BTC, 50n, 31n, 2_000n, 200n, 4_000n, 4n, 2n],
    [BTC, 60n, 31n, 2_000n, 200n, 4_000n, 4n, 2n],
    [ICP, 61n, 32n, 3_000n, 100n, 3_000n, 3n, 1n],
    [BTC, 31n, 31n, 3_508n, 200n, 7_016n, 7n, 3n],
    [ICP, 32n, 32n, 7_001n, 100n, 7_001n, 7n, 3n],
    [BTC, 82n, 31n, 4_509n, 200n, 9_018n, 9n, 4n],
    [ICP, 83n, 33n, 9_000n, 100n, 9_000n, 9n, 4n],
  ];
  return slices.slice(0, [3, 5, 7][phase]).map(([asset, a, b, amount, price, gross, fee, other], i) =>
    [asset, BigInt(i + 1), maker ? b : a, (asset === BTC) === maker ? BUY : SELL,
      maker, amount, price * P, gross, maker ? other : fee]);
}

// The v5 account APIs expose both legs as ordinary order receipts. Only
// v6 can read the spending authorization and residual from partial_status.
async function inspect(ctx, image, s, phase) {
  const as = client(ctx, image), rows = [];
  for (const who of owners) {
    const snap = await as(who, 'account_snapshot');
    const {now, ...wallet} = snap.wallet.wallet;
    const cold = await archived(as, who, snap.revision);
    const fills = await as(who, 'my_fills', 0n, 200);
    assert.deepEqual(fills.map(({asset, fill: f}) =>
      [asset, f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee]), expectedFills(phase, who === bo));
    assert.deepEqual(cold.fills, fills.slice(0, phase ? 5 : 0));
    const hotFills = snap.markets.flatMap(m => m.fills).sort((a, b) => Number(a.id - b.id));
    assert.deepEqual(hotFills, fills.slice(cold.fills.length).map(r => r.fill));
    const page = await as(who, 'direct_page', 0n, 64);
    assert.deepEqual([...page.owner], [...who.toUint8Array()]);
    assert.deepEqual([page.revision, page.items, page.more], [snap.revision, who === alice ? s.direct : [], false]);
    for (const key of [31n, 32n, 75n, 80n]) assert.equal((await as(who, 'direct_status', key)).code, 8);
    const receipts = await as(who, 'order_status', [31n, 32n, 33n, 50n, 51n, 60n, 61n]);
    if (who === alice) {
      assert.deepEqual(await as(alice, 'my_profile'), s.profile);
      assert.deepEqual(receipts.slice(3), s.legacy);
      assert.deepEqual(await as(alice, 'transfer_status', 902n), phase === 2 ? s.paid : s.pending);
      if (phase) assert.deepEqual(cold.orders.slice(0, 4), s.legacy.map(t => t.some));
      for (const {t, tickets, row} of s.pairs) {
        assert.deepEqual(await as(alice, 'order_status', [t.sell_key, t.buy_key]), tickets);
        if (row.first_fill) {
          assert.ok(fills.slice(Number(row.first_fill - 1n), Number(row.last_fill)).every(r => r.fill.at_ns === row.created_ns));
        }
        if (tickets[0].some.order.id <= 252n) {
          assert.deepEqual(cold.orders.filter(r => [t.sell_key, t.buy_key].includes(r.order.key)), tickets.map(t => t.some));
        }
      }
    } else {
      assert.deepEqual(receipts.slice(3), [null, null, null, null]);
      const maker = receipts[0].some.order;
      assert.deepEqual([maker.id, maker.kind, maker.side, maker.filled, maker.held],
        [2n, 0, BUY, [4_000n, 7_508n, 12_017n][phase], [32_032n, 25_009n, 15_982n][phase]]);
    }
    rows.push({revision: snap.revision, wallet, cold, fills, markets: snap.markets, inbox: snap.inbox});
  }
  assert.equal(rows[0].revision, rows[1].revision);
  assert.deepEqual(rows[0].fills.map(r => r.fill.at_ns), rows[1].fills.map(r => r.fill.at_ns));
  assert.equal(rows[0].cold.orders.length + rows[1].cold.orders.length, phase ? 249 : 0);
  assert.equal((await as(alice, 'maker_state')).through, [127n, 254n, 256n][phase]);
  if (image.wire.partial_page) await privatePages(as, s, rows[0].revision);
  return rows;
}

async function audit(ctx, image, s, phase) {
  const rows = await inspect(ctx, image, s, phase);
  if (image !== ctx.baseline) assert.deepEqual(await inspect(ctx, ctx.baseline, s, phase), rows);
  const empty = [0n, 0n, 0n];
  const expected = [
    [[[1_004_989n, 0n, 0n], [81_000n, 5_000n, lock], empty, [3_000n, 0n, 0n], empty],
      [[962_963n, 32_032n, 0n], [4_000n, 0n, 0n], empty, [39_999n, 7_001n, 0n], empty]],
    [[[1_004_990n, 0n, 0n], [77_492n, 5_000n, lock], empty, [10_001n, 0n, 0n], empty],
      [[969_965n, 25_009n, 0n], [7_508n, 0n, 0n], empty, [30_999n, 9_000n, 0n], empty]],
    [[[1_004_990n, 0n, 0n], [72_983n, 5_000n, 0n], empty, [19_001n, 0n, 0n], empty],
      [[978_966n, 15_982n, 0n], [12_017n, 0n, 0n], empty, [30_999n, 0n, 0n], empty]],
  ][phase];
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(row.wallet.assets.map(a => [a.free, a.held, a.locked]), expected[i]);
  }
  const reserves = [2n * cash, source - (phase === 2 ? lock : 0n), 0n, target, 0n];
  for (const l of s.ledgers) {
    const k = l.asset, total = reserves[k], fee = k === USD ? [16n, 36n, 62n][phase] : 0n;
    const r = await ctx.call(image, 'reserve_status', k);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [rows[0].revision, true, true, false, total, total, fee, k === BTC && phase !== 2 ? lock : 0n]);
    assert.equal(await l.reserve(), total);
    const a = k === USD ? cash + l.fee : k === BTC ? total + (phase === 2 ? 2n : 1n) * l.fee : 0n;
    const b = k === USD ? cash + l.fee : k === ICP ? target + l.fee : 0n;
    assert.equal(await l.balance(alice), l.initial - a);
    assert.equal(await l.balance(bo), l.initial - b);
    assert.equal(await l.actor.icrc1_total_supply(), 2n * l.initial - a - b + total);
  }
  assert.deepEqual(await histories(s.ledgers), phase === 2 ? s.posted : s.blocks);
  return rows;
}

async function checkpoint(ctx, image, s, phase) {
  s.saved = await audit(ctx, image, s, phase);
  const stop = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.direct_swap && baseline.wire.direct_page && !baseline.wire.partial_swap);
  const ledgers = await installLedgers(ctx), [usd, btc, , icp] = ledgers;
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, l, amount] of [[alice, usd, cash], [bo, usd, cash], [alice, btc, source], [bo, icp, target]]) {
    const key = 901n + BigInt(l.asset) * 10n;
    const block = await l.push(who, amount, key);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, key, amount});
    assert.equal(await as(who, 'claim_push', l.asset, amount, key, block), 0);
  }
  const profile = await as(alice, 'open_profile', 'ckBTC-ckUSDC', ['ckBTC-ckUSDC', 'ICP-ckUSDC']);
  assert.deepEqual([profile.code, profile.promoted], [0, true]);
  const now = await nowNs(ctx.pic), deadline = now + 60_000_000_000n, until = now + 600_000_000_000n;
  assert.equal(await as(alice, 'prepare_withdraw', BTC, lock - btc.fee, 902n, until), 0);
  const pending = await as(alice, 'transfer_status', 902n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, lock]);
  assert.equal(await as(alice, ...order(BTC, 30n, SELL, 5_000n, 300n)), 0);
  assert.equal(await as(bo, ...order(BTC, 31n, BUY, 20_000n, 200n)), 0);
  assert.equal(await as(bo, ...order(ICP, 32n, SELL, 10_001n, 100n)), 0);
  const records = [];
  for (const key of [50n, 51n]) {
    assert.equal(await as(alice, ...direct(deadline, key)), 0);
    const r = await as(alice, 'direct_status', key);
    assert.deepEqual([r.key, r.status, r.reason, r.spent, r.received, r.first_fill, r.last_fill],
      key === 50n ? [50n, 2, 0, 2_000n, 3_996n, 1n, 1n] : [51n, 5, 2, 0n, 0n, 0n, 0n]);
    records.push(r);
  }
  assert.equal(await as(alice, ...exact(deadline)), 0);
  const legacy = await as(alice, 'order_status', [50n, 51n, 60n, 61n]);
  assert.deepEqual(legacy.map(r => [r.some.order.id, r.some.order.kind, r.some.order.status, r.some.order.route_peer]),
    [[4n, 5, 2, 0n], [5n, 5, 5, 0n], [6n, 2, 2, 61n], [7n, 2, 2, 60n]]);
  await pad(as, 1000);
  const s = {ledgers, profile, deadline, until, pending, legacy, direct: records, pairs: [], blocks: await histories(ledgers)};
  await checkpoint(ctx, baseline, s, 0);
  return s;
}

async function replay(ctx, s) {
  const old = client(ctx, ctx.baseline), as = client(ctx, ctx.current);
  const before = (await as(alice, 'account_snapshot')).revision;
  for (const {t, row} of s.pairs) {
    assert.equal(await send(as, t), 0);
    assert.deepEqual(await as(alice, 'partial_status', t.sell_key), row);
    for (const field of ['requested', 'floor', 'cap', 'absolute', 'full', 'deadline_ns']) {
      assert.equal(await send(as, {...t, [field]: t[field] + 1n}), 10);
    }
    assert.equal(await send(as, {...t, source: 2}), 10);
    assert.equal(await send(as, {...t, target: 2}), 10);
    assert.equal(await send(as, {...t, sell_key: 98n}), 10);
    assert.equal(await send(as, {...t, buy_key: 99n}), 10);
  }
  for (const key of [50n, 51n]) {
    assert.equal(await old(alice, ...direct(s.deadline, key)), 0);
    assert.deepEqual(await old(alice, 'direct_status', key), s.direct[Number(key - 50n)]);
  }
  assert.equal(await old(alice, ...exact(s.deadline)), 0);
  assert.equal(await old(alice, ...exact(s.deadline, 31n, 32n)), 10);
  for (const key of [31n, 32n, 75n, 76n, 80n, 81n]) {
    assert.equal(await old(alice, ...direct(s.deadline, key)), 10);
    assert.equal(await old(alice, ...order(BTC, key, SELL, 1_000n, 200n)), 10);
    assert.equal(await old(alice, 'prepare_withdraw', BTC, 100n, key, s.until), 10);
  }
  assert.equal((await as(alice, 'account_snapshot')).revision, before);
}

async function payout(ctx, s) {
  const old = client(ctx, ctx.baseline), as = client(ctx, ctx.current), btc = s.ledgers[BTC];
  assert.equal(await old(alice, 'execute_transfer', 902n), 0);
  let t = await as(alice, 'transfer_status', 902n);
  for (let i = 0; i < 50 && t.status === 2; i++) {
    await ctx.pic.tick(2);
    t = await as(alice, 'transfer_status', 902n);
  }
  const block = BigInt(s.blocks[BTC].length);
  assert.deepEqual({...t}, {...s.pending, status: 4, block, attempts: 1});
  await checkReceipt(btc, block, {from: ctx.canisterId, to: alice, key: 902n, amount: t.amount, created: t.created});
  s.paid = t;
  s.posted = await histories(s.ledgers);
  assert.deepEqual(s.posted.map((blocks, i) => i === BTC ? blocks.slice(0, -1) : blocks), s.blocks);
  assert.equal(await as(alice, 'execute_transfer', 902n), 0);
  assert.equal(await old(alice, 'reconcile', 902n, block), 0);
}

export async function verify(ctx) {
  const {step, current, previous, state: s} = ctx;
  const as = client(ctx, current), old = client(ctx, ctx.baseline);
  assert.ok(current.wire.partial_quote && current.wire.partial_swap && current.wire.partial_page && current.wire.partial_status);
  assert.deepEqual(await audit(ctx, current, s, step - 1), s.saved);
  const revision = s.saved[0].revision;
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    const high = terms(80n, 7_002n, 19_000n, s.deadline);
    for (const key of [30n, 50n, 51n, 60n, 61n, 901n, 902n, 911n]) {
      assert.equal(await send(as, {...high, sell_key: key}), 10);
      assert.equal(await send(as, {...high, buy_key: key}), 10);
    }
    // A seat with 96,000 BTC atoms has only 81,000 free. A failed
    // admission must leave both keys and the last working slot alone.
    assert.equal(await send(as, {...high, requested: 81_001n}), 6);
    assert.deepEqual(await audit(ctx, current, s, 0), s.saved);
    await commit(as, s, high, killed(2), 128n);
    const first = await archived(as, alice, revision + 1n);
    assert.deepEqual([first.orders.length, first.fills.length], [124, 3]);
    // Bo owns orders with these same keys. They remain the two makers.
    await commit(as, s, terms(31n, 7_001n, 19_000n, s.deadline), thin, 130n);
    assert.equal(await old(bo, ...order(ICP, 33n, SELL, 9_000n, 100n)), 0);
    await preview(as, high, deeper);
    assert.equal(await send(as, high), 0);
    await pad(old, 2000);
    assert.equal((await as(alice, 'maker_state')).through, 252n);
    await commit(as, s, terms(75n, 9_000n, 20_000n, s.deadline), killed(3), 253n);
    await replay(ctx, s);
    await checkpoint(ctx, current, s, 1);
    assert.equal(s.saved[0].revision, revision + 124n);
    return 'Changed-image KEEP retained two direct decisions, an exact route and a payout lock. Two compactions preserved the partial settlement, both kinds of minimum refusal and five fills.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  assert.equal(await ctx.call(current, 'pause', true), 0);
  assert.equal(await send(as, terms(82n, 7_002n, 19_000n, s.deadline)), 3);
  await replay(ctx, s);
  assert.equal(await ctx.call(current, 'pause', false), 0);
  await ctx.pic.advanceTime(61_000);
  await ctx.pic.tick(2);
  const now = await nowNs(ctx.pic);
  assert.ok(now > s.deadline && now < s.until);
  await replay(ctx, s);
  const before = await audit(ctx, current, s, 1);
  assert.deepEqual(before, s.saved.map(row => ({...row, revision: revision + 2n})));
  const fresh = terms(82n, 7_002n, 19_000n, now + 60_000_000_000n);
  assert.equal(await send(as, {...fresh, deadline_ns: s.deadline}), 12);
  await commit(as, s, fresh, deeper, 255n);
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  await payout(ctx, s);
  await replay(ctx, s);
  await audit(ctx, current, s, 2);
  return 'Same-image KEEP retained private receipts. Paused and expired retries changed nothing. Fresh consent settled a second partial swap, one payout posted and seven fills reconciled with 62 fee atoms.';
}
