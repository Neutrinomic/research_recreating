// Upgrade artifacts/markets (v2) to artifacts/rollover (v3) twice.
// Both generated clients address the same local canister throughout.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1;
const P = 100_000_000n, LOT = 100_000n, cash = 20_000_000n, coins = 100n * LOT, lock = 1_000_000n;
const owners = [alice, bo];
const success = {code: 0, cancelled: true, placed: true};
const conflict = {code: 10, cancelled: false, placed: false};
const bid = (key, price = 100n) => ['order', BTC, key, BUY, LOT, price * P, 0, 0n];
const ask = (key, lots = 1n, price = 100n) => ['order', BTC, key, SELL, lots * LOT, price * P, 0, 0n];
const replace = (old = 50n, key = 51n, price = 89n) => ['replace_order', old, key, LOT, price * P, 0n];
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);

async function bids(as, first, count, post_only) {
  for (let i = 0; i < count; i += 32) {
    const orders = Array.from({length: Math.min(32, count - i)}, (_, j) => ({
      key: BigInt(first + i + j), asset: BTC, side: BUY, amount: LOT,
      price: 100n * P, post_only, deadline_ns: 0n,
    }));
    assert.deepEqual([...await as(alice, 'maker_batch', orders)], orders.map(() => 0));
  }
}

// Independent acceptance sequence and executions for each checkpoint.
// The only values sampled from the canister are original acceptance times.
// Every later reading of a given ID must have that exact timestamp.
function reference(phase) {
  const orders = [[], []], fills = [[], []];
  let head = 0n;
  function ticket(side, key, price = 100n, status = 2, lots = 1n) {
    const amount = lots * LOT;
    orders[side].push({id: ++head, key, side, kind: status === 5 ? 3 : 0, status,
      amount, price: price * P, filled: 0n, remaining: amount, gross: 0n, fee: 0n, held: 0n,
      route_peer: 0n, deadline_ns: 0n});
  }
  ticket(BUY, 50n, 90n, 3);
  ticket(BUY, 51n, 89n, 3);
  ticket(SELL, 50n);
  ticket(SELL, 51n, 100n, phase ? 2 : 1, 65n);
  for (let k = 100n; k < 165n; k++) ticket(BUY, k);
  ticket(SELL, 52n, 100n, phase === 2 ? 2 : 1);
  ticket(BUY, 52n, 99n, phase === 2 ? 3 : 1);
  for (let k = 200n; k < 257n; k++) ticket(BUY, k, 100n, 5);
  if (phase) {
    ticket(BUY, 260n);
    ticket(BUY, 261n, 99n, phase === 2 ? 2 : 1);
  }
  if (phase === 2) {
    ticket(SELL, 260n, 99n);
    for (let k = 300n; k < 422n; k++) ticket(BUY, k, 100n, 5);
    ticket(BUY, 422n);
  }
  assert.equal(head, [128n, 130n, 254n][phase]);
  function match(buyer, seller, price = 100n, makerSide = SELL) {
    const gross = price * 1_000n;
    for (const [side, key] of [buyer, seller].entries()) {
      const maker = side === makerSide, fee = gross / (maker ? 2_000n : 1_000n);
      const t = orders[side].find(t => t.key === key);
      t.filled += LOT;
      t.remaining -= LOT;
      t.gross += gross;
      t.fee += fee;
      fills[side].push({id: BigInt(fills[side].length + 1), key, side, maker,
        amount: LOT, price: price * P, gross, fee});
    }
  }
  for (let k = 100n; k < 165n; k++) match(k, k === 100n ? 50n : 51n);
  if (phase) match(260n, 51n);
  if (phase === 2) {
    match(261n, 260n, 99n, BUY);
    match(422n, 52n);
  }
  for (const t of orders.flat()) if (t.status === 1) t.held = t.side === BUY ? 99_099n : LOT;
  const current = id => phase === 0 || (phase === 1 ? [4n, 70n, 71n, 129n, 130n] : [70n, 254n]).includes(id);
  const archived = [0n, 65n, 67n][phase];
  return {orders, fills, head, current, archived};
}

async function statuses(as, who, orders, times) {
  for (let i = 0; i < orders.length; i += 128) {
    const chunk = orders.slice(i, i + 128);
    const rows = await as(who, 'order_status', chunk.map(t => t.key));
    assert.equal(rows.length, chunk.length);
    for (const [j, t] of chunk.entries()) {
      const {asset, order} = rows[j].some;
      assert.equal(asset, BTC);
      times[t.id] ??= order.created_ns;
      t.created_ns = times[t.id];
      assert.deepEqual({...order}, t, 'owner order ID ' + t.id);
    }
  }
}

async function denied(as, who, revision, order, fill, code, latest) {
  const page = await as(who, 'account_archive', revision, order, fill);
  assert.deepEqual([...page.owner], [...who.toUint8Array()]);
  assert.deepEqual([page.code, page.revision, page.has_more, page.orders, page.fills], [code, latest, false, [], []]);
}

// Advance the two cursors independently. Bo runs out of closed orders
// before fills, while Alice's second archive spans four order pages.
async function pages(as, who, rev, orders, fills, allFills) {
  let order = 0n, fill = 0n;
  for (let i = 0; ; i += 64) {
    const p = await as(who, 'account_archive', rev, order, fill);
    assert.deepEqual([...p.owner], [...who.toUint8Array()]);
    assert.deepEqual([p.code, p.revision, p.has_more], [0, rev, i + 64 < Math.max(orders.length, fills.length)]);
    assert.deepEqual(p.orders.map(r => [r.asset, {...r.order}]), orders.slice(i, i + 64).map(t => [BTC, t]));
    assert.deepEqual(p.fills.map(r => [r.asset, {...r.fill}]), fills.slice(i, i + 64).map(f => [BTC, f]));
    order = p.orders.at(-1)?.order.id ?? order;
    fill = p.fills.at(-1)?.fill.id ?? fill;
    if (!p.has_more) break;
  }
  const end = await as(who, 'account_archive', rev, order, fill);
  assert.deepEqual([end.code, end.has_more, end.orders, end.fills], [0, false, [], []]);
  const first = await as(who, 'my_fill_page', 0n, 0n, 64);
  const high = BigInt(allFills.length);
  assert.deepEqual([first.code, first.high_water, first.next_after, first.has_more, first.gap], [0, high, 64n, true, false]);
  const tail = await as(who, 'my_fill_page', first.next_after, first.high_water, 200);
  assert.deepEqual([tail.code, tail.high_water, tail.next_after, tail.has_more, tail.gap], [0, high, high, false, false]);
  assert.deepEqual([...first.fills, ...tail.fills], allFills);
  // Continue a read pinned by the old binary even after new executions.
  const earlier = await as(who, 'my_fill_page', 64n, 65n, 200);
  assert.deepEqual([earlier.code, earlier.high_water, earlier.has_more, earlier.gap], [0, 65n, false, false]);
  assert.deepEqual(earlier.fills, allFills.slice(64, 65));
}

async function inspect(ctx, image, s, phase) {
  const as = client(ctx, image);
  const {orders, fills, head, current, archived} = reference(phase);
  for (const [i, who] of owners.entries()) await statuses(as, who, orders[i], s.times);
  for (const [i, f] of fills[BUY].entries()) {
    const taker = f.maker ? fills[SELL][i] : f;
    const time = orders[taker.side].find(t => t.key === taker.key).created_ns;
    f.at_ns = time;
    fills[SELL][i].at_ns = time;
  }
  const rows = [];
  for (const [i, who] of owners.entries()) {
    const snap = await as(who, 'account_snapshot');
    assert.deepEqual([...snap.owner], [...who.toUint8Array()]);
    assert.equal((await as(who, 'maker_state')).through, head);
    const {now_ns, ...book} = await as(who, 'book', BTC);
    const [active, ...others] = snap.markets;
    assert.deepEqual([active.asset, active.orders, active.fills], [BTC, book.orders, book.fills]);
    assert.ok(others.every(m => !m.orders.length && !m.fills.length));
    assert.deepEqual(book.orders.map(t => ({...t})), orders[i].filter(t => current(t.id)));
    assert.deepEqual(book.fills.map(f => ({...f})), fills[i].filter(f => f.id > archived));
    const allFills = await as(who, 'my_fills', 0n, 200);
    assert.deepEqual(allFills.map(r => [r.asset, {...r.fill}]), fills[i].map(f => [BTC, f]));
    if (image.wire.account_archive) {
      await pages(as, who, snap.revision, orders[i].filter(t => !current(t.id)),
        fills[i].filter(f => f.id <= archived), allFills);
    }
    const {now, ...wallet} = snap.wallet.wallet;
    rows.push({...snap, wallet: {...snap.wallet, wallet}, book});
  }
  const revision = rows[0].revision;
  assert.equal(rows[1].revision, revision);
  assert.deepEqual(rows[0].inbox[0].receipt, s.payout);
  assert.deepEqual(await as(cy, 'order_status', [50n, 51n, 100n, 260n]), [null, null, null, null]);
  assert.deepEqual(await as(cy, 'my_fills', 0n, 200), []);
  if (image.wire.account_archive) {
    await denied(as, cy, revision, 1n, 1n, 2, 0n);
    await denied(as, alice, revision, 3n, 0n, 2, revision);
    await denied(as, bo, revision, 1n, 0n, 2, revision);
    await denied(as, bo, revision, 0n, 999n, 2, revision);
  }
  const tape = await as(cy, 'market_data', BTC, 0n, 0n, 100, 60);
  const count = BigInt(fills[0].length);
  assert.deepEqual([tape.code, tape.high_water, tape.has_more, tape.volume_24h],
    [0, count, false, [6_500_000n, 6_600_000n, 6_799_000n][phase]]);
  assert.deepEqual(tape.trades.map(t => ({...t})), fills[0].map(({id, at_ns, amount, price}) => ({id, at_ns, amount, price})));
  return rows;
}

async function audit(ctx, image, s, phase) {
  const rows = await inspect(ctx, image, s, phase);
  const fees = [9_750n, 9_900n, 10_198n][phase];
  const spent = [6_506_500n, 6_606_600n, 6_805_749n][phase];
  const received = [6_496_750n, 6_596_700n, 6_795_551n][phase];
  const bidsHeld = [99_099n, 198_198n, 0n][phase], asksHeld = [2n, 1n, 0n][phase] * LOT;
  const sold = [65n, 66n, 68n][phase] * LOT;
  const expected = [
    [[cash - spent - bidsHeld - lock, bidsHeld, lock], [sold, 0n, 0n]],
    [[received, 0n, 0n], [coins - sold - asksHeld, asksHeld, 0n]],
  ];
  assert.equal(spent - received, fees);
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(row.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
      [...expected[i], [0n, 0n, 0n], [0n, 0n, 0n], [0n, 0n, 0n]]);
  }
  for (const l of s.ledgers) {
    const k = l.asset, total = k === USD ? cash : k === BTC ? coins : 0n;
    const r = await ctx.call(image, 'reserve_status', k);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [rows[0].revision, true, true, false, total, total, k === USD ? fees : 0n, k === USD ? lock : 0n]);
    assert.equal(await l.reserve(), total);
    for (const [i, who] of owners.entries()) assert.equal(await l.balance(who), l.initial - (i === k ? total + l.fee : 0n));
    assert.equal(await l.actor.icrc1_total_supply(), 2n * l.initial - (total ? l.fee : 0n));
  }
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  return rows;
}

async function checkpoint(ctx, image, s, phase) {
  s.saved = await audit(ctx, image, s, phase);
  if (phase) assert.deepEqual(await inspect(ctx, ctx.baseline, s, phase), s.saved);
  const drain = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks], [true, 0n, 0]);
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.account_snapshot && !baseline.wire.account_archive && !baseline.wire.my_fill_page);
  const ledgers = await installLedgers(ctx), [usd, btc] = ledgers;
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, l, amount] of [[alice, usd, cash], [bo, btc, coins]]) {
    const block = await l.push(who, amount, 901n);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, amount, key: 901n});
    assert.equal(await as(who, 'claim_push', l.asset, amount, 901n, block), 0);
  }
  const until = await nowNs(ctx.pic) + 600_000_000_000n;
  assert.equal(await as(alice, 'prepare_withdraw', USD, lock - usd.fee, 902n, until), 0);
  const payout = await as(alice, 'transfer_status', 902n);
  assert.deepEqual([payout.status, payout.attempts, payout.amount + payout.fee], [1, 0, lock]);
  const s = {ledgers, blocks: await histories(ledgers), payout, times: {}};
  assert.equal(await as(alice, ...bid(50n, 90n)), 0);
  assert.deepEqual({...await as(alice, ...replace())}, success);
  assert.equal(await as(alice, 'cancel', 51n), 0);
  assert.equal(await as(bo, ...ask(50n)), 0);
  assert.equal(await as(bo, ...ask(51n, 65n)), 0);
  await bids(as, 100, 65, false);
  assert.equal(await as(bo, ...ask(52n)), 0);
  assert.equal(await as(alice, ...bid(52n, 99n)), 0);
  await bids(as, 200, 57, true);
  // The very same command must succeed after v3 migration.
  assert.equal(await as(alice, ...bid(260n)), 7);
  await checkpoint(ctx, baseline, s, 0);
  return s;
}

export async function verify(ctx) {
  const {state: s, baseline, current, previous, step} = ctx;
  const old = client(ctx, baseline), next = client(ctx, current);
  assert.ok(current.wire.account_archive && current.wire.my_fill_page);
  assert.deepEqual(await inspect(ctx, baseline, s, step - 1), s.saved);
  assert.deepEqual(await audit(ctx, current, s, step - 1), s.saved);
  const revision = s.saved[0].revision;
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.equal(await old(alice, ...bid(260n)), 0);
    await denied(next, alice, revision, 0n, 0n, 10, revision + 1n);
    assert.equal(await next(alice, ...bid(261n, 99n)), 0);
    await checkpoint(ctx, current, s, 1);
    assert.equal(s.saved[0].revision, revision + 2n);
    return 'Changed-image KEEP retained 128 orders and 65 fills. Rollover archived 125 closed orders, honored FIFO and admitted orders 129 and 130.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  // The same numeric key refers to different requests on different seats.
  // Replacing a live order with a bound key must not cancel the original.
  for (const as of [old, next]) {
    assert.deepEqual({...await as(alice, ...replace())}, success);
    assert.deepEqual({...await as(alice, ...replace(50n, 51n, 88n))}, conflict);
    assert.equal(await as(alice, 'cancel', 50n), 0);
    assert.equal(await as(bo, 'cancel', 50n), 13);
    assert.equal(await as(bo, 'cancel', 100n), 8);
    assert.equal(await as(alice, ...bid(100n)), 0);
    assert.equal(await as(alice, ...bid(100n, 99n)), 10);
    assert.equal(await as(bo, ...ask(50n)), 0);
    assert.equal(await as(alice, ...bid(902n)), 10);
    for (const key of [51n, 100n, 902n]) {
      assert.deepEqual({...await as(alice, ...replace(52n, key))}, conflict);
      if (key !== 902n) assert.equal(await as(alice, 'prepare_withdraw', USD, LOT, key, s.payout.expires), 10);
    }
  }
  assert.deepEqual(await inspect(ctx, current, s, 1), s.saved);
  // Global ID 71 is cancelled. ID 130 occupies a small packed slot but
  // cannot be touched by this pre-upgrade cancel watermark.
  const cancel = async as => ({...await as(alice, 'cancel_orders', BTC, 128n)});
  assert.deepEqual(await cancel(old), {code: 0, count: 1});
  assert.deepEqual(await cancel(next), {code: 0, count: 0});
  await denied(next, alice, revision, 66n, 64n, 10, revision + 1n);
  const tickets = await old(alice, 'order_status', [52n, 261n]);
  assert.deepEqual(tickets.map(r => [r.some.order.id, r.some.order.status, r.some.order.held]),
    [[71n, 3, 0n], [130n, 1, 99_099n]]);
  assert.equal(await next(bo, ...ask(260n, 1n, 99n)), 0);
  await bids(old, 300, 122, true);
  // The next rollover inserts terminal IDs 4 and 71 *before* existing
  // archive rows. The last equal-price ask is still entitled to the fill.
  assert.equal(await old(alice, ...bid(422n)), 0);
  const final = await audit(ctx, current, s, 2);
  assert.equal(final[0].revision, revision + 125n);
  assert.deepEqual(await inspect(ctx, baseline, s, 2), final);
  return 'Same-image KEEP preserved both owners and the withdrawal lock. Replays, key conflicts and the old cancel watermark were safe. After two rollovers both clients agreed on 254 orders, 68 fills and 10198 fee atoms, with all five ledger histories unchanged.';
}
