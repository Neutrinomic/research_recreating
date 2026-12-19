// Local limits v9 -> handles -> handles. The permanent IDs, owner keys and
// physical slots deliberately collide. Only the first two are public handles.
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

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const r = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([r.paused, r.pending_call_callbacks, r.pending_timer_callbacks], [true, 0n, 0]);
}

async function park(ctx, s, who, key, side, amount, price, reserved) {
  const as = client(ctx, ctx.baseline);
  const t = {asset: BTC, key, side, amount, price: price * P, epoch: 1n,
    deadline_ns: await nowNs(ctx.pic) + 14n * SECOND};
  assert.equal(await as(who, 'stage_limit', ...terms(t)), 0);
  const {receipt, order} = await as(who, 'stage_detail', key);
  const sequence = BigInt(s.rows.length + 1);
  const ordinal = BigInt(s.rows.filter(r => r.who === who).length + 1);
  assert.equal(order, null);
  assert.deepEqual({...receipt}, {code: 0, ...t, sequence, ordinal, reserved, status: 17,
    created_ns: receipt.created_ns, final_ns: 0n, order_id: 0n, source: 0, round: 0n,
    dispatch_ns: 0n, observed_ns: 0n, applied_ns: 0n, mark: 0n, gross: 0n, fee: 0n});
  const entry = {who, receipt};
  s.rows.push(entry);
  return entry;
}

async function startRound(ctx, id) {
  await ctx.pic.advanceTime(1_200);
  assert.equal(await ctx.call(ctx.baseline, 'begin_prices', BTC, 1n, id), 0);
  const as = client(ctx, ctx.baseline);
  for (let i = 0; i < 4; i++) {
    assert.equal(await as(reporters[i], 'report_price', BTC, 1n, id, i, 93n * P), 0);
  }
  const sample = await as(reader, 'price_sample', BTC, 1n, id);
  assert.deepEqual([sample.mask, sample.outcome], [15, 0]);
  return sample;
}

async function finishRound(ctx, id, releases) {
  const as = client(ctx, ctx.baseline);
  assert.equal(await as(reporters[4], 'report_price', BTC, 1n, id, 4, 93n * P), 0);
  await ctx.pic.tick(20);
  const m = await as(reader, 'market_mark', BTC);
  assert.deepEqual([m.epoch, m.source, m.published, m.price], [1n, 1, id, 93n * P]);
  for (const [e, order_id, gross = 0n, fee = 0n] of releases) {
    const r = await as(e.who, 'stage_status', e.receipt.key);
    assert.ok(r.created_ns < m.dispatch_ns && m.dispatch_ns <= m.applied_ns &&
      m.applied_ns <= r.final_ns && r.final_ns < r.deadline_ns);
    assert.deepEqual({...r}, {...e.receipt, status: 18, order_id, gross, fee, final_ns: r.final_ns,
      source: 1, round: id, mark: m.price, dispatch_ns: m.dispatch_ns, observed_ns: m.observed_ns,
      applied_ns: m.applied_ns});
    e.receipt = r;
  }
}

// Each post-only buy crosses Bo's untouched 110 ask and closes unfilled.
// The following staged release must pack the 128 slots before it can rest.
async function pad(as, start, end) {
  const head = async () => (await as(cy, 'maker_state')).through;
  assert.equal(await head(), BigInt(start));
  for (let i = start; i < end; i += 32) {
    const items = Array.from({length: Math.min(32, end - i)}, (_, j) => ({
      asset: BTC, key: BigInt(1000 + i + j), side: BUY, amount: 100n, price: 110n * P,
      deadline_ns: 0n, post_only: true,
    }));
    assert.deepEqual([...await as(cy, 'maker_batch', items)], items.map(() => 0));
  }
  assert.equal(await head(), BigInt(end));
}

// Reconstruct each working set and all retired orders on the same revision.
// This also exercises v9 pagination after two batches of terminal receipts.
async function account(as, who, rev) {
  const a = await as(who, 'account_snapshot');
  const {now, ...wallet} = a.wallet.wallet;
  const working = a.markets.flatMap(m => m.orders), archived = [], prints = [];
  assert.equal(a.revision, rev);
  for (;;) {
    const page = await as(who, 'account_archive', rev, archived.at(-1)?.id ?? 0n, prints.at(-1)?.id ?? 0n);
    assert.deepEqual([page.code, page.revision], [0, rev]);
    for (const {asset, order} of page.orders) {
      assert.equal(asset, BTC);
      assert.ok(order.id > (archived.at(-1)?.id ?? 0n));
      archived.push(order);
    }
    for (const {fill} of page.fills) {
      assert.ok(fill.id > (prints.at(-1)?.id ?? 0n));
      prints.push(fill);
    }
    if (!page.has_more) break;
    assert.ok(page.orders.length || page.fills.length);
  }
  const fills = prints.concat(a.markets.flatMap(m => m.fills));
  assert.deepEqual((await as(who, 'my_fills', 0n, 10)).map(x => x.fill), fills);
  const {now_ns, ...maker} = await as(who, 'maker_state');
  const page = await as(who, 'stage_list', 0n, 32);
  assert.deepEqual([page.code, page.revision, page.next], [0, rev, 0n]);
  return {wallet, inbox: a.inbox, maker, working, archived, fills, stages: page.rows};
}

// The working prefix after each packing pass, in permanent ID order.
const layouts = {
  initial: [2n, 3n, 5n, 129n, 130n],
  sold: [2n, 3n, 5n, 129n, 130n, 131n],
  packed: [2n, 3n, 129n, 130n, 254n],
};

async function audit(ctx, image, s, phase) {
  const as = client(ctx, image), old = client(ctx, ctx.baseline);
  const rev = await revision(as), accounts = [], all = [], working = [];
  const pending = phase === 'initial', packed = phase === 'packed' || phase === 'done';
  const layout = layouts[packed ? 'packed' : pending ? 'initial' : 'sold'];
  const head = layout.at(-1);
  const holds = {initial: 111_111_000n, sold: 60_560_500n, closed: 10_010_000n,
    packed: 18_018_000n, done: 1_001_000n};
  const aliceHold = holds[phase], cyHold = phase === 'done' ? 0n : 95_095_000n;
  const expected = [
    [(pending ? 149_900_000n : 99_374_750n) - aliceHold, aliceHold, pending ? lot : 150_000_000n, 0n],
    [pending ? 99_950_000n : 150_399_500n, 0n, lot / 2n, pending ? 75_000_000n : locked],
    [cash - cyHold, cyHold, 0n, 0n],
  ];
  for (const [i, who] of owners.entries()) {
    const a = await account(as, who, rev);
    if (image !== ctx.baseline) assert.deepEqual(await account(old, who, rev), a);
    accounts.push(a);
    all.push(...a.working, ...a.archived);
    working.push(...a.working);
    const [free, held, base, reserved] = expected[i];
    assert.deepEqual(a.wallet.assets.map(x => [x.free, x.held, x.locked]), [
      [free, held, 0n], [base, reserved, who === bo ? locked : 0n],
      ...s.ledgers.slice(2).map(() => [0n, 0n, 0n]),
    ]);
    assert.equal(a.maker.through, head);
    const entries = s.rows.filter(e => e.who === who).reverse();
    assert.deepEqual(a.stages.map(d => d.receipt), entries.map(e => e.receipt));
    for (const d of a.stages) {
      const r = d.receipt;
      assert.deepEqual(await old(who, 'stage_detail', r.key), d);
      const [row] = await as(who, 'order_status', [r.key]);
      if (r.status === 17) {
        assert.deepEqual([d.order, row], [null, null]);
        continue;
      }
      const t = d.order.some;
      const location = layout.includes(r.order_id) ? a.working : a.archived;
      assert.deepEqual(location.find(o => o.id === r.order_id), t);
      assert.deepEqual(row.some.order, t);
      assert.deepEqual([t.id, t.key, t.side, t.amount, t.price, t.created_ns, t.deadline_ns],
        [r.order_id, r.key, r.side, r.amount, r.price, r.final_ns, r.deadline_ns]);
    }
  }
  const ids = rows => rows.map(t => t.id).sort((a, b) => Number(a - b));
  assert.deepEqual(ids(working), layout);
  assert.deepEqual(ids(all), Array.from({length: Number(head)}, (_, i) => BigInt(i + 1)));
  const ticket = id => all.find(t => t.id === id);
  const bid = ticket(5n);
  assert.deepEqual([bid.status, bid.held, bid.filled, bid.remaining, bid.gross, bid.fee],
    [pending || phase === 'sold' ? 1 : 3, pending ? 101_101_000n : phase === 'sold' ? 50_550_500n : 0n,
      pending ? lot : 150_000_000n, pending ? lot : lot / 2n,
      pending ? 100_000_000n : 150_500_000n, pending ? 100_000n : 125_250n]);
  assert.equal(ticket(4n).status, 3);
  if (!pending) assert.equal(ticket(131n).status, 2);
  for (const [id, key, held] of [[2n, 11n, locked], [3n, 5n, 1_001_000n], [129n, 5n, 95_095_000n],
    [130n, 4n, 9_009_000n], ...(packed ? [[254n, 130n, 8_008_000n]] : [])]) {
    const t = ticket(id), cancelled = phase === 'done' && id >= 129n;
    assert.deepEqual([t.key, t.status, t.held], [key, cancelled ? 3 : 1, cancelled ? 0n : held]);
  }
  const fillRows = a => a.fills.map(f => [f.id, f.key, f.at_ns, f.maker, f.price, f.amount, f.fee]);
  const first = s.bid.receipt.final_ns, next = s.sale.receipt.final_ns;
  assert.deepEqual(fillRows(accounts[0]), [
    [1n, 41n, first, false, 100n * P, lot, 100_000n],
    ...(pending ? [] : [[2n, 41n, next, true, 101n * P, lot / 2n, 25_250n]]),
  ]);
  assert.deepEqual(fillRows(accounts[1]), [
    [1n, 10n, first, true, 100n * P, lot, 50_000n],
    ...(pending ? [] : [[2n, 41n, next, false, 101n * P, lot / 2n, 50_500n]]),
  ]);
  assert.deepEqual(accounts[2].fills, []);
  assert.deepEqual(await old(bo, 'transfer_status', 910n), s.pending);
  const fees = pending ? 150_000n : 225_750n;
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

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.stage_limit && baseline.wire.stage_detail && !baseline.wire.cancel_released);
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
  assert.equal(await as(alice, 'order', BTC, 5n, BUY, lot / 10n, 10n * P, 0, 0n), 0);
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  const s = {ledgers, pending, blocks: await histories(ledgers), rows: []};
  const retired = await park(ctx, s, cy, 41n, BUY, lot / 10n, 91n, 9_109_100n);
  s.bid = await park(ctx, s, alice, 41n, BUY, 2n * lot, 101n, 202_202_000n);
  await startRound(ctx, 1n);
  await finishRound(ctx, 1n, [[retired, 4n], [s.bid, 5n, 100_000_000n, 100_000n]]);
  assert.equal(await as(cy, 'cancel_stage', 41n), 0);
  await pad(as, 5, 128);

  // The working bid moves from slot 5 to 3. Cy's new bid takes slot 4
  // and Alice's new bid takes slot 5, each formerly owned by the same seat.
  const fourth = await park(ctx, s, cy, 5n, BUY, lot, 95n, 95_095_000n);
  const fifth = await park(ctx, s, alice, 4n, BUY, lot / 10n, 90n, 9_009_000n);
  await startRound(ctx, 2n);
  await finishRound(ctx, 2n, [[fourth, 129n], [fifth, 130n]]);
  assert.equal(await as(alice, 'cancel_after', 0n, {some: 60}), 0);
  s.sale = await park(ctx, s, bo, 41n, SELL, lot / 2n, 100n, lot / 2n);
  s.sample = await startRound(ctx, 3n);
  s.saved = await audit(ctx, baseline, s, 'initial');
  await drain(ctx, baseline);
  return s;
}

// Missing, foreign, ordinary, filled and already cancelled IDs. No fallback
// to request keys, even when the caller has one with exactly that number.
async function retry(ctx, s, phase, expected) {
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  const early = phase === 'initial';
  for (const [who, id, result] of [[alice, 3n, 8], [alice, 4n, 8], [cy, 4n, 0], [cy, 5n, 8],
    [bo, 5n, 8], [bo, 131n, early ? 8 : 13], [alice, 129n, 8], [reader, 5n, 8]]) {
    assert.equal(await as(who, 'cancel_released', id), result);
  }
  assert.equal(await old(cy, 'cancel', 41n), 0);
  assert.equal(await old(cy, 'cancel_stage', 41n), 0);
  if (!early) {
    assert.equal(await as(alice, 'cancel_released', 5n), 0);
    assert.equal(await old(alice, 'cancel_stage', 41n), 0);
    assert.equal(await old(alice, 'cancel', 41n), 0);
    assert.equal(await old(bo, 'cancel', 41n), 13);
  }
  for (const {who, receipt} of s.rows) {
    assert.equal(await old(who, 'stage_limit', ...terms(receipt)), 0);
    assert.equal(await as(who, 'stage_limit', ...terms({...receipt, amount: receipt.amount + 1n})), 10);
  }
  assert.deepEqual(await audit(ctx, ctx.current, s, phase), expected);
}

export async function verify(ctx) {
  const {step, state: s, current, previous, baseline} = ctx;
  const as = client(ctx, current), old = client(ctx, baseline);
  assert.ok(current.wire.cancel_released);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual(await audit(ctx, current, s, 'initial'), s.saved);
    await retry(ctx, s, 'initial', s.saved);
    assert.deepEqual(await as(reader, 'price_sample', BTC, 1n, 3n), s.sample);
    await finishRound(ctx, 3n, [[s.sale, 131n, 50_500_000n, 50_500n]]);
    const sold = await audit(ctx, current, s, 'sold');
    assert.equal(sold.accounts[0].maker.cutoff_ns, s.saved.accounts[0].maker.cutoff_ns);
    assert.equal(await as(alice, 'cancel_released', 5n), 0);
    const closed = await audit(ctx, current, s, 'closed');
    assert.equal(closed.rev, sold.rev + 1n);
    assert.ok(closed.accounts[0].maker.cutoff_ns > sold.accounts[0].maker.cutoff_ns);
    assert.equal(closed.accounts[0].wallet.assets[USD].free - sold.accounts[0].wallet.assets[USD].free, 50_550_500n);
    await retry(ctx, s, 'closed', closed);

    // Archive both sides of the second fill. Cy's bid now takes slot 3.
    // Alice's new request key 130 belongs to ID 254, which takes slot 5.
    await pad(old, 131, 253);
    const newest = await park(ctx, s, alice, 130n, BUY, lot / 10n, 80n, 8_008_000n);
    await startRound(ctx, 4n);
    await finishRound(ctx, 4n, [[newest, 254n]]);
    s.saved = await audit(ctx, current, s, 'packed');
    await retry(ctx, s, 'packed', s.saved);
    await drain(ctx, current);
    return 'Changed-image KEEP preserved a moved bid, retired limit, pending sale, price round and payout lock. ID 5 released only 50.5505 after the second fill. A second compaction retired that bid.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  assert.deepEqual(await audit(ctx, current, s, 'packed'), s.saved);
  await retry(ctx, s, 'packed', s.saved);
  // ID 130 must release the 9.009 hold. The distinct 8.008 hold on key
  // 130 survives until the original v9 client explicitly cancels that key.
  assert.equal(await as(alice, 'cancel_released', 130n), 0);
  assert.equal(await old(alice, 'cancel_stage', 4n), 0);
  assert.equal((await old(alice, 'wallet')).assets[USD].held, 9_009_000n);
  const survivor = (await old(alice, 'stage_detail', 130n)).order.some;
  assert.deepEqual([survivor.id, survivor.status, survivor.held], [254n, 1, 8_008_000n]);
  assert.equal(await old(alice, 'cancel', 130n), 0);
  assert.equal(await as(alice, 'cancel_released', 254n), 0);
  assert.equal(await as(cy, 'cancel_released', 129n), 0);
  assert.equal(await old(cy, 'cancel_stage', 5n), 0);
  const done = await audit(ctx, current, s, 'done');
  assert.equal(done.rev, s.saved.rev + 3n);
  await retry(ctx, s, 'done', done);
  assert.equal(await old(bo, 'cancel_transfer', 910n), 0);
  assert.equal(await as(bo, 'cancel_transfer', 910n), 0);
  assert.equal((await as(bo, 'transfer_status', 910n)).status, 6);
  const {free, held, locked: remaining} = (await old(bo, 'wallet')).assets[BTC];
  assert.deepEqual([free, held, remaining], [75_000_000n, 25_000_000n, 0n]);
  assert.equal(await revision(as), done.rev + 1n);
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  return 'Same-image KEEP preserved both archives and the new occupants. Retrying retired IDs and keys left all replacements untouched. Three more cancellations reconciled all five ledger histories.';
}
