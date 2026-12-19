// Local marks v7 → stages v8 → stages v8. The legacy client continues
// to read customer accounts, both swap decisions and every order and fill.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ICP = 3, BUY = 0, SELL = 1, P = 100_000_000n, SECOND = 1_000_000_000n;
const owners = [alice, bo, cy], reader = identity(9);
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const cash = 1_000_000n, locked = 10_000n, bid = 6_207n, larger = 12_413n;
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const direct = until => ['direct_swap', BTC, SELL, true, 50n, 2_000n, 200n * P, 3_996n, until];
const partial = until => ['partial_swap', BTC, ICP, 60n, 61n, 10_000n, 200n * P, 100n * P, 7_001n, 19_000n, until];
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const advance = async (pic, ms) => {
  await pic.advanceTime(ms);
  await pic.tick(12);
};

async function votes(as, id, price, first, end) {
  for (let i = first; i < end; i++) {
    assert.equal(await as(reporters[i], 'report_price', BTC, 1n, id, i, price * P), 0);
  }
}

async function prices(as, count) {
  const {now_ns, active, ...m} = await as(reader, 'market_mark', BTC);
  assert.ok(now_ns > 0n && m.epoch === 1n && m.latest === BigInt(count));
  const rounds = [];
  for (let id = 1; id <= count; id++) rounds.push(await as(reader, 'price_sample', BTC, 1n, BigInt(id)));
  return {mark: {...m, active: [...active]}, rounds};
}

async function drain(ctx, image) {
  await ctx.pic.tick(8);
  const r = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([r.paused, r.pending_call_callbacks, r.pending_timer_callbacks], [true, 0n, 0]);
}

// A limit order consumes 5,000 BTC atoms. A different 10,000 atoms
// are already committed to the payout. Neither is available to staging.
function positions(phase) {
  const ended = phase === 'released' || phase === 'archived';
  const bidsHeld = phase === 'parked' || phase === 'expired';
  const first = bidsHeld ? bid : 0n, second = bidsHeld ? larger : 0n;
  const icp = phase === 'parked' ? 1_000n : 0n;
  const empty = [0n, 0n, 0n];
  return [
    [[1_003_997n + (ended ? 5_997n : 0n), 0n, 0n], [79_492n, ended ? 3_000n : 5_000n, locked],
      empty, [7_001n, 0n, 0n], empty],
    [[966_964n - first - (ended ? 6_006n : 0n), 29_013n + first, 0n], [ended ? 7_508n : 5_508n, 0n, 0n],
      empty, [42_999n - icp, icp, 0n], empty],
    [[cash - second, second, 0n], empty, empty, empty, empty],
  ];
}

async function legacy(as, s, phase) {
  const archived = phase === 'archived', ended = archived || phase === 'released';
  const accounts = [], expected = positions(phase);
  for (const [i, who] of owners.entries()) {
    const row = await as(who, 'account_snapshot');
    const {now, ...wallet} = row.wallet.wallet;
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), expected[i]);
    assert.deepEqual([...row.owner], [...who.toUint8Array()]);
    assert.equal((await as(who, 'maker_state')).through, archived ? 129n : ended ? 8n : 6n);
    const orders = await as(who, 'order_status', [30n, 31n, 32n, 50n, 60n, 61n, 70n, 71n]);
    assert.equal(orders[7], null);
    if (!ended || who === alice) assert.equal(orders[6], null);
    else {
      const t = orders[6].some.order, filled = who === bo;
      const r = s.stages[i].row;
      assert.deepEqual([t.id, t.key, t.kind, t.side, t.status, t.price, t.held, t.created_ns, t.amount, t.filled, t.gross, t.fee],
        [r.order_id, 70n, 2, BUY, filled ? 2 : 5, 310n * P, 0n, r.final_ns, r.amount, filled ? r.amount : 0n, r.gross, r.fee]);
      if (archived) {
        const page = await as(who, 'account_archive', row.revision, 0n, 0n);
        assert.equal(page.code, 0);
        assert.deepEqual(page.orders.at(-1), orders[6].some);
        assert.ok(!row.markets.some(m => m.orders.some(order => order.key === 70n)));
      }
    }
    const fills = await as(who, 'my_fills', 0n, 10);
    if (who === cy) assert.deepEqual(fills, []);
    else {
      assert.deepEqual(fills.map(x => x.fill.id), ended ? [1n, 2n, 3n, 4n] : [1n, 2n, 3n]);
      if (ended) {
        const {asset, fill: f} = fills[3];
        assert.deepEqual([asset, f.key, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns],
          [BTC, i ? 70n : 30n, !i, 2_000n, 300n * P, 6_000n, i ? 6n : 3n, s.stages[1].row.final_ns]);
      }
    }
    if (who === alice) {
      assert.deepEqual(await as(who, 'transfer_status', 910n), s.pending);
      assert.deepEqual(await as(who, 'direct_status', 50n), s.direct);
      assert.deepEqual(await as(who, 'partial_status', 60n), s.partial);
      assert.equal(orders[0].some.order.held, ended ? 3_000n : 5_000n);
    }
    accounts.push({...row, wallet: {...row.wallet, wallet}, orders, fills});
  }
  assert.ok(accounts.every(a => a.revision === accounts[0].revision));
  const {now_ns, ...tape} = await as(reader, 'market_data', BTC, 0n, 0n, 100, 60);
  assert.deepEqual(tape.trades.map(t => [t.id, t.amount, t.price]), [
    [1n, 2_000n, 200n * P], [2n, 3_508n, 200n * P], ...(ended ? [[4n, 2_000n, 300n * P]] : []),
  ]);
  return {accounts, tape};
}

async function audit(ctx, image, s, phase) {
  const rows = await legacy(client(ctx, image), s, phase);
  if (image !== ctx.baseline) assert.deepEqual(await legacy(client(ctx, ctx.baseline), s, phase), rows);
  const fees = phase === 'released' || phase === 'archived' ? 35n : 26n;
  for (const l of s.ledgers) {
    const k = l.asset, total = [3n * cash, 100_000n, 0n, 50_000n, 0n][k];
    const r = await ctx.call(image, 'reserve_status', k);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [rows.accounts[0].revision, true, true, false, total, total, k === USD ? fees : 0n, k === BTC ? locked : 0n]);
    assert.equal(await l.reserve(), total);
    const outside = await l.balance(alice) + await l.balance(bo) + await l.balance(cy);
    assert.equal(await l.actor.icrc1_total_supply(), outside + total);
  }
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  return rows;
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.market_mark && !baseline.wire.stage_fok);
  const ledgers = await installLedgers(ctx, [cy]);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, asset, amount] of [...owners.map(who => [who, USD, cash]), [alice, BTC, 100_000n], [bo, ICP, 50_000n]]) {
    const key = BigInt(901 + asset), l = ledgers[asset], block = await l.push(who, amount, key);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, key, amount});
    assert.equal(await as(who, 'claim_push', asset, amount, key, block), 0);
  }
  const now = await nowNs(ctx.pic), until = now + 60n * SECOND;
  assert.equal(await as(alice, 'prepare_withdraw', BTC, locked - ledgers[BTC].fee, 910n, now + 600n * SECOND), 0);
  const pending = await as(alice, 'transfer_status', 910n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, locked]);
  assert.equal(await as(alice, 'order', BTC, 30n, SELL, 5_000n, 300n * P, 0, 0n), 0);
  assert.equal(await as(bo, 'order', BTC, 31n, BUY, 20_000n, 200n * P, 0, 0n), 0);
  assert.equal(await as(bo, 'order', ICP, 32n, SELL, 7_001n, 100n * P, 0, 0n), 0);
  assert.equal(await as(alice, ...direct(until)), 0);
  assert.equal(await as(alice, ...partial(until)), 0);
  const s = {ledgers, until, pending, blocks: await histories(ledgers), stages: [],
    direct: await as(alice, 'direct_status', 50n), partial: await as(alice, 'partial_status', 60n)};
  assert.deepEqual([s.direct.status, s.direct.received, s.partial.status, s.partial.received, s.partial.residual],
    [2, 3_996n, 2, 7_001n, 1n]);
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  for (const [id, price, count] of [[1n, 100n, 5], [2n, 110n, 5], [3n, 101n, 4]]) {
    if (id > 1n) await advance(ctx.pic, 1_200);
    assert.equal(await ctx.call(baseline, 'begin_prices', BTC, 1n, id), 0);
    await votes(as, id, price, 0, count);
  }
  s.feed = await prices(as, 3);
  const {mark, rounds} = s.feed;
  assert.deepEqual([mark.price, mark.pending, mark.active, mark.published], [100n * P, 110n * P, [3n], 1n]);
  assert.deepEqual(rounds.map(r => [r.reason, r.outcome, r.mask]), [[1, 1, 31], [1, 3, 31], [0, 0, 15]]);
  s.saved = await audit(ctx, baseline, s, 'initial');
  await drain(ctx, baseline);
  return s;
}

const send = (as, who, t) =>
  as(who, 'stage_fok', t.asset, t.key, t.side, t.amount, t.price, t.epoch, t.deadline_ns);

async function park(as, s, who, key, asset, side, amount, price, deadline_ns, reserved) {
  const terms = {key, asset, side, amount, price: price * P, epoch: 1n, deadline_ns};
  const sequence = BigInt(s.stages.length + 1);
  const ordinal = BigInt(s.stages.filter(e => e.who === who).length + 1);
  assert.equal((await as(who, 'stage_status', key)).code, 8);
  assert.equal(await send(as, who, terms), 0);
  const row = await as(who, 'stage_status', key);
  assert.ok(row.created_ns > s.feed.rounds[2].dispatch_ns && row.created_ns < deadline_ns);
  assert.deepEqual({...row}, {code: 0, ...terms, sequence, ordinal, reserved, created_ns: row.created_ns,
    status: 1, source: 0, final_ns: 0n, order_id: 0n, round: 0n, dispatch_ns: 0n, observed_ns: 0n,
    applied_ns: 0n, mark: 0n, gross: 0n, fee: 0n});
  s.stages.push({who, terms, row});
}

async function terminal(as, stage, status, mark = null, id = 0n) {
  const {who, row: prior} = stage;
  const row = await as(who, 'stage_status', prior.key);
  const final_ns = row.final_ns;
  assert.ok(final_ns >= prior.created_ns);
  if (status === 5) assert.ok(final_ns >= prior.deadline_ns);
  else assert.ok(final_ns < prior.deadline_ns);
  if (status === 4) assert.ok(final_ns >= prior.created_ns + 3n * SECOND);
  if (mark) {
    assert.ok(prior.created_ns < mark.dispatch_ns && mark.dispatch_ns <= mark.applied_ns && mark.applied_ns <= final_ns);
    assert.deepEqual([prior.epoch, mark.published, mark.price, mark.source], [mark.epoch, 4n, 102n * P, 1]);
  }
  assert.deepEqual({...row}, {...prior, status, final_ns, ...(mark ? {
    order_id: id, mark: mark.price, source: mark.source, round: mark.published,
    dispatch_ns: mark.dispatch_ns, observed_ns: mark.observed_ns, applied_ns: mark.applied_ns,
    gross: status === 2 ? 6_000n : 0n, fee: status === 2 ? 6n : 0n,
  } : {})});
  stage.row = row;
}

// Three principals chose key 70. Compare every owner field, including
// immutable creation times, after each replay, timer and compaction.
async function privateRows(as, s) {
  for (const who of owners) {
    const expected = s.stages.filter(e => e.who === who).reverse().map(e => e.row);
    const revision = (await as(who, 'account_snapshot')).revision;
    const all = await as(who, 'stage_page', 0n, 32);
    assert.deepEqual([all.code, all.next, all.revision, all.rows], [0, 0n, revision, expected]);
    for (const [i, row] of expected.entries()) {
      assert.deepEqual(await as(who, 'stage_status', row.key), row);
      const page = await as(who, 'stage_page', i ? expected[i - 1].ordinal : 0n, 1);
      assert.deepEqual([page.code, page.next, page.revision, page.rows],
        [0, i < expected.length - 1 ? row.ordinal : 0n, revision, [row]]);
    }
  }
  assert.equal((await as(reader, 'stage_status', 70n)).code, 8);
  assert.deepEqual((await as(reader, 'stage_page', 0n, 32)).rows, []);
  assert.equal((await as(cy, 'stage_status', 71n)).code, 8);
}

async function replay(ctx, s) {
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  const revision = (await as(alice, 'account_snapshot')).revision;
  for (const {who, row, terms} of s.stages) {
    assert.equal(await send(as, who, terms), 0);
    assert.equal(await send(as, who, {...terms, amount: terms.amount + 1n}), 10);
    assert.equal(await old(who, 'order', row.asset, row.key, row.side, row.amount, row.price, 0, 0n), 10);
    if (row.status !== 1) assert.equal(await as(who, 'cancel_stage', row.key), row.order_id ? 13 : 0);
  }
  assert.equal(await old(alice, ...direct(s.until)), 0);
  assert.equal(await old(alice, ...partial(s.until)), 0);
  assert.equal((await as(alice, 'account_snapshot')).revision, revision);
  await privateRows(as, s);
}

async function compact(ctx, s) {
  // Eight global order IDs exist. Alice's post-only sells would cross
  // Bo's bid. The first 120 exhaust the working image without a fill.
  const old = client(ctx, ctx.baseline);
  for (let i = 0; i < 120; i += 32) {
    const items = Array.from({length: Math.min(32, 120 - i)}, (_, j) => ({
      asset: BTC, key: BigInt(1000 + i + j), side: SELL, amount: 100n, price: 200n * P,
      deadline_ns: 0n, post_only: true,
    }));
    assert.deepEqual([...await old(alice, 'maker_batch', items)], items.map(() => 0));
  }
  assert.equal((await old(alice, 'maker_state')).through, 128n);
  await replay(ctx, s);
  assert.equal((await old(alice, 'maker_state')).through, 128n);
  assert.equal(await old(alice, 'order', BTC, 1120n, SELL, 100n, 200n * P, 3, 0n), 0);
  const [last] = await old(alice, 'order_status', [1120n]);
  assert.deepEqual([last.some.order.id, last.some.order.status], [129n, 5]);
  await advance(ctx.pic, 16_000);
  await replay(ctx, s);
  assert.equal(await client(ctx, ctx.current)(reader, 'settle_stages'), 0);
}

export async function verify(ctx) {
  const {step, state: s, current, previous, baseline} = ctx;
  const as = client(ctx, current), old = client(ctx, baseline);
  assert.ok(current.wire.stage_fok && current.wire.stage_page && current.wire.settle_stages);
  assert.deepEqual(await prices(as, 3), s.feed);
  assert.deepEqual(await prices(old, 3), s.feed);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual(await audit(ctx, current, s, 'initial'), s.saved);
    for (const who of owners) assert.deepEqual((await as(who, 'stage_page', 0n, 32)).rows, []);
    await advance(ctx.pic, 100);
    const deadline = await nowNs(ctx.pic) + 14n * SECOND;
    for (const key of [30n, 50n, 60n, 61n, 910n]) {
      assert.equal(await as(alice, 'stage_fok', BTC, key, SELL, 1_000n, 190n * P, 1n, deadline), 10);
    }
    await park(as, s, alice, 70n, BTC, SELL, 1_000n, 190n, deadline, 1_000n);
    const coin = (await old(alice, 'wallet')).assets[BTC];
    assert.deepEqual([coin.free, coin.held, coin.locked], [78_492n, 6_000n, locked]);
    assert.equal(await as(alice, 'cancel_stage', 70n), 14);
    assert.equal(await old(alice, 'cancel', 70n), 14);
    await advance(ctx.pic, 3_100);
    // Round 3 predates the intent. It cannot extend the commitment.
    assert.equal(await old(alice, 'cancel', 70n), 0);
    await terminal(as, s.stages[0], 4);
    assert.equal(await as(alice, 'cancel_stage', 70n), 0);
    assert.deepEqual((await audit(ctx, current, s, 'initial')).tape, s.saved.tape);

    const now = await nowNs(ctx.pic);
    await park(as, s, bo, 70n, BTC, BUY, 2_000n, 310n, now + 14n * SECOND, bid);
    await park(as, s, cy, 70n, BTC, BUY, 4_000n, 310n, now + 14n * SECOND, larger);
    await park(as, s, bo, 71n, ICP, SELL, 1_000n, 90n, now + 2n * SECOND, 1_000n);
    await replay(ctx, s);
    s.parked = await audit(ctx, current, s, 'parked');
    assert.deepEqual(s.parked.tape, s.saved.tape);
    assert.deepEqual(s.parked.accounts.map(a => a.markets), s.saved.accounts.map(a => a.markets));
    assert.deepEqual(await prices(as, 3), s.feed);
    await drain(ctx, current);
    return 'Changed-image KEEP retained the published mark, pending jump, swaps and payout lock. A cancellation refunded its hold and three staged orders remained private.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  await privateRows(as, s);
  // Only queries before this tick. The restored alarm must process a
  // deadline behind two earlier intents that are still waiting for BTC.
  assert.deepEqual(await legacy(as, s, 'parked'), s.parked);
  assert.deepEqual(await legacy(old, s, 'parked'), s.parked);
  await advance(ctx.pic, 2_200);
  await terminal(as, s.stages[3], 5);
  await privateRows(as, s);
  const pending = await audit(ctx, current, s, 'expired');
  await votes(old, 3n, 101n, 4, 5);
  await ctx.pic.tick(12);
  const delayed = await prices(as, 3);
  assert.deepEqual([delayed.mark.published, delayed.mark.price, delayed.mark.pending], [3n, 101n * P, 0n]);
  for (const e of s.stages.slice(1, 3)) {
    assert.ok(delayed.mark.dispatch_ns < e.row.created_ns && delayed.mark.applied_ns > e.row.created_ns);
  }
  assert.equal(await as(reader, 'settle_stages'), 0);
  await replay(ctx, s);
  assert.deepEqual(await audit(ctx, current, s, 'expired'), pending);

  // The new reading gates execution. Both customers bid at 310 for
  // Alice's 5,000 units at 300, irrespective of the test USD mark of 102.
  await advance(ctx.pic, 1_200);
  assert.equal(await ctx.call(baseline, 'begin_prices', BTC, 1n, 4n), 0);
  assert.equal(await as(bo, 'cancel_stage', 70n), 14);
  assert.equal(await old(cy, 'cancel', 70n), 14);
  await votes(old, 4n, 102n, 0, 5);
  await ctx.pic.tick(20);
  const fresh = await prices(as, 4);
  assert.deepEqual(await prices(old, 4), fresh);
  await terminal(as, s.stages[1], 2, fresh.mark, 7n);
  await terminal(as, s.stages[2], 3, fresh.mark, 8n);
  await replay(ctx, s);
  const released = await audit(ctx, current, s, 'released');
  await compact(ctx, s);
  const archived = await audit(ctx, current, s, 'archived');
  assert.deepEqual(archived.tape, released.tape);
  for (const [i, a] of archived.accounts.entries()) {
    for (const k of ['wallet', 'inbox', 'orders', 'fills']) assert.deepEqual(a[k], released.accounts[i][k]);
  }
  assert.deepEqual(await prices(old, 4), fresh);
  return 'Same-image KEEP restored all three holds. One expired. Only a fresh dispatch released the bids, filling the first and killing the second. Replay after compaction preserved both decisions and five ledger histories.';
}
