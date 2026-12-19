// D-06. Upgrade from stall to closure and then reinstall the same candidate with KEEP.
// The original client represents delayed customer requests through both boundaries.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1;
const lot = 100_000_000n, cash = 2_000_000_000n, coins = 2n * lot, price = 10n * lot;
const lock = 1_000_000n, hold = 10_010_000n, second = 1_000_000_000n;
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const heads = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const revision = async as => (await as(alice, 'account_snapshot')).revision;
const bid = key => ({asset: BTC, key, side: BUY, amount: lot, price, kind: 0, deadline_ns: 0n});
const firstSale = {...bid(1n), side: SELL, amount: lot / 2n};
const input = t => [t.asset, t.key, t.side, t.amount, t.price, t.kind, t.deadline_ns];
const lookup = 'order_recovery', close = 'close_unused_order';

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([p.paused, p.pending_call_callbacks, p.pending_timer_callbacks], [true, 0n, 0]);
}

async function batch(as, first, last, killed) {
  for (let start = first; start <= last; start += 32) {
    const items = Array.from({length: Math.min(last - start + 1, 32)}, (_, n) => ({
      asset: BTC, key: BigInt(start + n), amount: lot, side: killed ? SELL : BUY,
      price, post_only: killed, deadline_ns: 0n,
    }));
    assert.deepEqual([...await as(bo, 'maker_batch', items)], items.map(() => 0));
  }
}

async function account(as, who, rev) {
  const snapshot = await as(who, 'account_snapshot');
  assert.equal(snapshot.revision, rev);
  const {now, ...wallet} = snapshot.wallet.wallet;
  const archived = [], fills = [];
  for (;;) {
    const page = await as(who, 'account_archive', rev, archived.at(-1)?.id ?? 0n, fills.at(-1)?.id ?? 0n);
    assert.deepEqual([page.code, page.revision], [0, rev]);
    archived.push(...page.orders.map(r => r.order));
    fills.push(...page.fills.map(r => r.fill));
    if (!page.has_more) break;
    assert.ok(page.orders.length || page.fills.length);
  }
  const working = snapshot.markets.flatMap(m => m.orders);
  fills.push(...snapshot.markets.flatMap(m => m.fills));
  assert.deepEqual((await as(who, 'my_fills', 0n, 10)).map(x => x.fill), fills);
  const {now_ns, ...maker} = await as(who, 'maker_state');
  const stage = await as(who, 'stage_detail', 888n);
  return {wallet, inbox: snapshot.inbox, maker, working, archived, fills, stage};
}

// Independently account for the two fills and every open bid, including the
// private reservations which have no public ticket until timer settlement.
async function observe(ctx, image, s, head) {
  const as = client(ctx, image), old = client(ctx, ctx.baseline);
  const rev = await revision(as);
  const a = await account(as, alice, rev), b = await account(as, bo, rev);
  if (image !== ctx.baseline) {
    assert.deepEqual(await account(old, alice, rev), a);
    assert.deepEqual(await account(old, bo, rev), b);
  }
  const packed = head === 256n, sold = head >= 255n;
  const archived = [...a.archived, ...b.archived], working = [...a.working, ...b.working];
  const orders = [...archived, ...working].sort((x, y) => Number(x.id - y.id));
  assert.deepEqual(orders.map(t => t.id), Array.from({length: Number(head)}, (_, i) => BigInt(i + 1)));
  assert.deepEqual([a.maker.through, b.maker.through], [head, head]);
  assert.deepEqual(a.archived.map(t => t.id), packed ? [2n, 254n] : []);
  assert.deepEqual(b.archived.map(t => t.id), [1n, ...orders.slice(2, 128).map(t => t.id),
    ...(packed ? [129n, 255n] : [])]);
  assert.equal(orders[0].status, 2);
  assert.ok(orders.slice(2, 128).every(t => t.status === 5 && t.held === 0n));
  for (const t of orders.slice(128, 253)) {
    const cancelled = t.id === 129n && head >= 254n;
    assert.deepEqual([t.key, t.status, t.held, t.filled], [t.id, cancelled ? 3 : 1, cancelled ? 0n : hold, 0n]);
  }
  const first = orders[1];
  assert.deepEqual([first.key, first.status, first.filled, first.gross, first.fee, first.held],
    [2n, packed ? 3 : 1, sold ? 75_000_000n : lot / 2n, sold ? 7_500_000n : 5_000_000n,
      sold ? 6_250n : 5_000n, packed ? 0n : sold ? hold / 4n : hold / 2n]);
  if (head >= 254n) {
    const next = orders[253];
    assert.deepEqual([next.key, next.status, next.filled, next.held], [136n, packed ? 3 : 1, 0n, packed ? 0n : hold]);
  }
  if (packed) assert.deepEqual([orders[255].key, orders[255].status], [256n, 5]);
  const balance = x => x.wallet.assets.map(row => [row.free, row.held, row.locked]);
  const empty = s.ledgers.slice(2).map(() => [0n, 0n, 0n]);
  const reserved = packed ? 0n : first.held + (head >= 254n ? hold : 0n) + (sold ? 0n : 12_012_000n);
  const aliceCost = sold ? 7_506_250n : 5_005_000n, boNet = sold ? 7_495_000n : 4_997_500n;
  const makerHeld = (head === 253n ? 125n : 124n) * hold;
  assert.deepEqual(balance(a), [[cash - lock - aliceCost - reserved, reserved, s.paid ? 0n : lock],
    [first.filled, 0n, 0n], ...empty]);
  assert.deepEqual(balance(b), [[cash + boNet - makerHeld, makerHeld, 0n],
    [coins - 75_000_000n, sold ? 0n : lot / 4n, 0n], ...empty]);
  assert.deepEqual(await old(alice, 'transfer_status', 910n), s.paid ?? s.pending);
  assert.deepEqual(a.stage.order, null);
  if (!sold) {
    assert.equal(b.stage.order, null);
    assert.deepEqual([a.stage.receipt, b.stage.receipt], s.stages);
  } else {
    const fok = a.stage.receipt, sale = b.stage.receipt;
    assert.ok(fok.final_ns >= s.stages[0].created_ns + 15n * second && fok.final_ns < fok.deadline_ns);
    assert.ok(sale.final_ns >= s.stages[1].created_ns + 15n * second && sale.final_ns < sale.deadline_ns);
    assert.deepEqual({...fok}, {...s.stages[0], status: 35, source: 5, final_ns: fok.final_ns});
    const {dispatch_ns, observed_ns, applied_ns} = s.mark;
    assert.deepEqual({...sale}, {...s.stages[1], status: 50, source: 3, final_ns: sale.final_ns,
      order_id: 255n, mark: price, round: 1n, dispatch_ns, observed_ns, applied_ns,
      gross: 2_500_000n, fee: 2_500n});
    assert.deepEqual(b.stage.order.some, orders[254]);
    assert.deepEqual([orders[254].status, orders[254].price], [2, 980_000_000n]);
  }
  const tape = account => account.fills.map(f => [f.id, f.key, f.price, f.amount, f.fee, f.maker]);
  assert.deepEqual(tape(a), [[1n, 2n, price, lot / 2n, 5_000n, false],
    ...(sold ? [[2n, 2n, price, lot / 4n, 1_250n, true]] : [])]);
  assert.deepEqual(tape(b), [[1n, 1n, price, lot / 2n, 2_500n, true],
    ...(sold ? [[2n, 888n, price, lot / 4n, 2_500n, false]] : [])]);
  return {rev, a, b};
}

async function audit(ctx, image, s, head) {
  const view = await observe(ctx, image, s, head);
  const paid = s.paid ? lock : 0n;
  for (const ledger of s.ledgers) {
    const k = ledger.asset;
    const r = await ctx.call(image, 'reserve_status', k);
    const total = [2n * cash - paid, coins, 0n, 0n, 0n][k];
    const fees = k === USD ? (head >= 255n ? 11_250n : 7_500n) : 0n;
    assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities, r.fees, r.locked],
      [true, true, false, view.rev, total, total, fees, k === USD ? lock - paid : 0n]);
    assert.equal(await ledger.reserve(), total);
    assert.equal(await ledger.actor.icrc1_total_supply(), await ledger.balance(alice) + await ledger.balance(bo) + total);
  }
  assert.deepEqual(await heads(s.ledgers), s.blocks);
  return view;
}

export async function seed(ctx) {
  const {baseline, pic} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.stage_stall_limit && !baseline.wire[lookup] && !baseline.wire[close]);
  const ledgers = await installLedgers(ctx);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [owner, k, amount, key] of [[alice, USD, cash, 900n], [bo, USD, cash, 900n], [bo, BTC, coins, 901n]]) {
    const l = ledgers[k], block = await l.push(owner, amount, key);
    await checkReceipt(l, block, {from: owner, to: ctx.canisterId, key, amount});
    assert.equal(await as(owner, 'claim_push', k, amount, key, block), 0);
  }
  const now = await nowNs(pic);
  assert.equal(await as(alice, 'prepare_withdraw', USD, lock - ledgers[USD].fee, 910n, now + 600n * second), 0);
  const pending = await as(alice, 'transfer_status', 910n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, lock]);
  assert.equal(await as(bo, 'order', ...input(firstSale)), 0);
  assert.equal(await as(alice, 'order', ...input(bid(2n))), 0);
  // The first compaction moves Alice's resting remainder past Bo's retired
  // sale and archives all 126 killed post-only asks plus the first fill.
  await batch(as, 3, 128, true);
  await batch(as, 129, 253, false);
  const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  await pic.advanceTime(1_200);
  assert.equal(await ctx.call(baseline, 'begin_prices', BTC, 1n, 1n), 0);
  for (let i = 0; i < 5; i++) assert.equal(await as(reporters[i], 'report_price', BTC, 1n, 1n, i, price), 0);
  await pic.tick(20);
  const mark = await as(alice, 'market_mark', BTC);
  assert.deepEqual([mark.epoch, mark.source, mark.published, mark.price], [1n, 1, 1n, price]);
  const cut = await nowNs(pic) + 55n * second;
  // A killed, archived post-only ask still owns key 88.
  assert.equal(await as(bo, 'stage_stall_limit', BTC, 88n, SELL, lot / 4n, 8n * lot, 1n, cut), 10);
  assert.equal(await as(alice, 'stage_stall_fok', BTC, 888n, BUY, lot, 12n * lot, 1n, cut), 0);
  assert.equal(await as(bo, 'stage_stall_limit', BTC, 888n, SELL, lot / 4n, 8n * lot, 1n, cut), 0);
  const stages = await Promise.all([alice, bo].map(who => as(who, 'stage_status', 888n)));
  assert.deepEqual(stages.map(r => [r.status, r.reserved, r.deadline_ns]), [[33, 12_012_000n, cut], [49, lot / 4n, cut]]);
  const s = {ledgers, pending, mark, stages, blocks: await heads(ledgers)};
  const before = await revision(as);
  // A full-book refusal is known only to the fixture. The customer retains
  // the exact instruction, and only the owner may now close the unused key.
  assert.equal(await as(alice, 'order', ...input(bid(135n))), 7);
  assert.deepEqual(await as(alice, 'order_status', [135n]), [null]);
  s.saved = await audit(ctx, baseline, s, 253n);
  assert.equal(s.saved.rev, before);
  await drain(ctx, baseline);
  return s;
}

async function checkDecision(as, who, terms, state, rev, order = null, code = 0) {
  for (const method of [lookup, close]) {
    const r = await as(who, method, ...input(terms));
    const {order: linked, ...rest} = r;
    assert.deepEqual(rest, {code, state, ...terms, revision: rev});
    if (order) {
      assert.deepEqual(Object.keys(linked), ['some']);
      assert.deepEqual(linked.some, order);
    } else assert.equal(linked, null);
  }
}

async function replay(ctx, s, view) {
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  const {a, b, rev} = view;
  for (const [who, terms, account] of [
    [alice, bid(2n), a], [bo, firstSale, b], [bo, bid(135n), b], [alice, bid(136n), a],
  ]) {
    const t = [...account.working, ...account.archived].find(x => x.key === terms.key);
    assert.ok(t);
    await checkDecision(as, who, terms, 2, rev, t);
    assert.equal(await old(who, 'order', ...input(terms)), 0);
    assert.deepEqual((await old(who, 'order_status', [t.key]))[0].some.order, t);
  }
  await checkDecision(as, alice, bid(135n), 1, s.sealedAt);
  if (a.working.some(t => t.key === 2n)) {
    // A replacement may cancel its predecessor before trying a new bid.
    // A closed destination must stop that first effect too.
    const replace = await old(alice, 'replace_order', 2n, 135n, lot, price, 0n);
    assert.deepEqual({...replace}, {code: 10, cancelled: false, placed: false});
  }
  for (const t of [{...bid(135n), side: SELL}, {...bid(136n), price: price + 1n},
                   bid(910n), bid(888n)]) {
    await checkDecision(as, alice, t, 0, rev, null, 10);
  }
  // A sealed key is neither a missing ticket to reuse nor a resting order.
  assert.equal(await old(alice, 'order', ...input(bid(135n))), 10);
  assert.deepEqual(await old(alice, 'order_status', [135n]), [null]);
  assert.equal(await revision(as), rev);
}

async function settlePayout(ctx, s) {
  const {pic, canisterId} = ctx, usd = s.ledgers[USD];
  const as = client(ctx, ctx.current), old = client(ctx, ctx.baseline);
  const key = 910n;
  const balance = await usd.balance(alice);
  assert.equal(await old(alice, 'execute_transfer', key), 0);
  let r = await as(alice, 'transfer_status', key);
  for (let i = 0; i < 50 && r.status !== 4; i++) {
    assert.equal(r.status, 2);
    await pic.tick(2);
    r = await old(alice, 'transfer_status', key);
  }
  const block = BigInt(s.blocks[USD].length);
  assert.deepEqual({...r}, {...s.pending, status: 4, attempts: 1, block});
  await checkReceipt(usd, block, {from: canisterId, to: alice, key, amount: lock - usd.fee, created: s.pending.created});
  assert.equal(await usd.balance(alice), balance + lock - usd.fee);
  const blocks = await usd.blocks();
  assert.equal(blocks.length, s.blocks[USD].length + 1);
  assert.deepEqual(blocks.slice(0, -1), s.blocks[USD]);
  s.paid = r;
  s.blocks[USD] = blocks;
  assert.equal(await as(alice, 'execute_transfer', key), 0);
  assert.equal(await old(alice, 'execute_transfer', key), 0);
  await pic.tick(10);
}

export async function verify(ctx) {
  const {step, state: s, current, previous, baseline, pic} = ctx;
  const as = client(ctx, current), old = client(ctx, baseline);
  assert.ok(current.wire[lookup] && current.wire[close]);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual(await audit(ctx, current, s, 253n), s.saved);
    const {a, b, rev} = s.saved;
    // Both classes of pre-upgrade order win without a revision change.
    await checkDecision(as, alice, bid(2n), 2, rev, a.working[0]);
    await checkDecision(as, bo, firstSale, 2, rev, b.archived[0]);
    const vacant = await as(alice, lookup, ...input(bid(135n)));
    assert.deepEqual({...vacant}, {...bid(135n), state: 0, code: 0, revision: rev, order: null});
    assert.equal(await revision(as), rev);

    // Submit the closure exactly once and intentionally never fetch its
    // ingress reply. Discover the result through Alice's owner query.
    const method = current.wire[close];
    await pic.client.submitCall({canisterId: ctx.canisterId, sender: alice,
      method: method.methodName, payload: method.encodeRequest(input(bid(135n)))});
    await pic.tick(10);
    s.decision = await as(alice, lookup, ...input(bid(135n)));
    s.sealedAt = rev + 1n;
    assert.deepEqual({...s.decision}, {...vacant, state: 1, revision: s.sealedAt});
    const sealed = await audit(ctx, current, s, 253n);
    assert.equal(sealed.rev, s.sealedAt);
    assert.deepEqual(sealed.a, a);
    assert.deepEqual(sealed.b, b);
    assert.equal(await old(bo, 'cancel', 129n), 0);
    assert.equal(await old(alice, 'order', ...input(bid(135n))), 10);
    // The slot really is free. A different, separately signed bid wins it.
    assert.equal(await old(alice, 'order', ...input(bid(136n))), 0);
    s.saved = await audit(ctx, current, s, 254n);
    assert.equal(s.saved.rev, rev + 3n);
    await replay(ctx, s, s.saved);
    await drain(ctx, current);
    return 'Changed-image KEEP retained a partial bid, archived fill, two extended stages and a payout lock. A lost closure reply sealed Alice’s unused key 135 on a full book. Bo’s bid 135 survived and a distinct bid won ID 254.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  assert.deepEqual(await observe(ctx, current, s, 254n), s.saved);
  // Exercise restored Reactor timers without driving an update or a sweep.
  await pic.advanceTime(14_800);
  await pic.tick(20);
  assert.equal(await revision(as), s.saved.rev);
  assert.deepEqual(await as(alice, lookup, ...input(bid(135n))), s.decision);
  await pic.advanceTime(400);
  await pic.tick(20);
  const sold = await observe(ctx, current, s, 255n);
  assert.equal(sold.rev, s.saved.rev + 2n);
  await replay(ctx, s, sold);
  assert.equal(await old(alice, 'cancel', 2n), 0);
  assert.equal(await old(alice, 'cancel', 136n), 0);
  // This fresh order compacts a full working set. Both cancelled bids
  // retire, and the empty ask book kills the FOK without a fill.
  const next = {...bid(256n), kind: 2};
  assert.equal(await old(alice, 'order', ...input(next)), 0);
  const packed = await audit(ctx, current, s, 256n);
  assert.equal(packed.rev, sold.rev + 3n);
  await replay(ctx, s, packed);
  await checkDecision(as, alice, next, 2, packed.rev, packed.a.working[0]);
  await settlePayout(ctx, s);
  const done = await audit(ctx, current, s, 256n);
  await replay(ctx, s, done);
  assert.deepEqual(await heads(s.ledgers), s.blocks);
  return 'Same-image KEEP retained the closure and both bids. The timer killed the FOK and sold 0.25 into ID 2. Original clients cancelled both remainders. A second compaction kept the closure and the original payout settled once.';
}
