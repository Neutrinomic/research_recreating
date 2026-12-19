// R-03. Pause a private 200+120 history read across a local KEEP and
// complete the resting maker after the upgrade, before fetching page two.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, LOT = 100_000n, PRICE = 10_000_000_000n;
const balances = [50_000_000n, 321n * LOT, 0n, 0n, 0n];
const owners = [alice, bo];
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const bid = (key, amount = LOT) => ['order', BTC, key, 0, amount, PRICE, 0, 0n];
const page = (as, who, after = 0n, high = 0n) => as(who, 'my_fill_page', after, high, 200);

async function audit(ctx, image, state, count) {
  const as = client(ctx, image), saved = [];
  for (const [side, who] of owners.entries()) {
    const first = await page(as, who), second = await page(as, who, first.next_after, first.high_water);
    for (const [p, next, more] of [[first, 200n, true], [second, count, false]]) {
      assert.deepEqual([p.code, p.high_water, p.next_after, p.has_more, p.gap], [0, count, next, more, false]);
    }
    const rows = first.fills.concat(second.fills);
    assert.deepEqual([first.fills.length, BigInt(rows.length)], [200, count]);
    const maker = side === 1;
    for (const [i, {asset, fill}] of rows.entries()) {
      const id = BigInt(i + 1);
      const {at_ns, ...fields} = fill;
      assert.ok(at_ns > 0n);
      assert.equal(asset, BTC);
      assert.deepEqual(fields, {id, key: maker ? 501n : 1000n + id, maker, side,
        amount: LOT, price: PRICE, gross: 100_000n, fee: maker ? 50n : 100n});
    }
    const snap = await as(who, 'account_snapshot');
    const book = snap.markets.find(m => m.asset === BTC);
    assert.deepEqual(book.fills, rows.slice(254).map(r => r.fill));
    const remaining = balances[BTC] - count * LOT;
    assert.deepEqual(snap.wallet.wallet.assets.slice(0, 2).map(a => [a.free, a.held, a.locked]), maker
      ? [[count * 99_950n, 0n, 0n], [0n, remaining, 0n]]
      : [[balances[0] - count * 100_100n, 0n, 0n], [count * LOT, 0n, 0n]]);
    const [status] = await as(who, 'order_status', [maker ? 501n : 1001n]);
    const t = status.some.order;
    assert.deepEqual([t.id, t.status, t.remaining, t.filled, t.fee], maker
      ? [1n, remaining ? 1 : 2, remaining, count * LOT, count * 50n]
      : [2n, 2, 0n, LOT, 100n]);
    saved.push({first, second, t, revision: snap.revision});
  }
  assert.deepEqual([saved[0].revision, saved[0].first.fills.map(r => r.fill.at_ns), saved[0].second.fills.map(r => r.fill.at_ns)],
    [saved[1].revision, saved[1].first.fills.map(r => r.fill.at_ns), saved[1].second.fills.map(r => r.fill.at_ns)]);
  assert.deepEqual((await page(as, cy)).fills, []);
  assert.deepEqual(await as(cy, 'order_status', [501n, 1001n]), [null, null]);
  for (const l of state.ledgers) {
    const r = await ctx.call(image, 'reserve_status', l.asset), total = balances[l.asset];
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [saved[0].revision, true, true, false, total, total, l.asset ? 0n : count * 150n, 0n]);
    assert.equal(await l.reserve(), total);
  }
  assert.deepEqual(await histories(state.ledgers), state.blocks);
  return saved;
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  const ledgers = await installLedgers(ctx);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [i, who] of owners.entries()) {
    const l = ledgers[i], amount = balances[i], key = 401n;
    const block = await l.push(who, amount, key);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, amount, key});
    assert.equal(await as(who, 'claim_push', i, amount, key, block), 0);
  }
  const state = {ledgers, blocks: await histories(ledgers)};
  assert.equal(await as(bo, 'order', BTC, 501n, 1, balances[BTC], PRICE, 0, 0n), 0);
  for (let i = 0; i < 320; i += 32) {
    const orders = Array.from({length: 32}, (_, j) => ({key: BigInt(1001 + i + j), asset: BTC, side: 0,
      amount: LOT, price: PRICE, post_only: false, deadline_ns: 0n}));
    assert.deepEqual([...await as(alice, 'maker_batch', orders)], orders.map(() => 0));
  }
  state.saved = await audit(ctx, baseline, state, 320n);
  const drain = await ctx.call(baseline, 'set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

export async function verify(ctx) {
  const {current, state} = ctx, as = client(ctx, current);
  assert.equal(ctx.previous.wasmSha256, current.wasmSha256);
  assert.equal(await as(alice, ...bid(1001n)), 0);
  assert.equal(await as(alice, ...bid(1001n, LOT * 2n)), 10);
  assert.equal(await as(alice, 'cancel', 1001n), 13);
  assert.deepEqual(await audit(ctx, current, state, 320n), state.saved);
  assert.equal(await as(alice, ...bid(1321n)), 0);
  for (const [i, who] of owners.entries()) {
    const {first, second} = state.saved[i];
    assert.deepEqual(await page(as, who, first.next_after, first.high_water), second);
    assert.deepEqual((await page(as, who, first.high_water)).fills.map(r => r.fill.id), [321n]);
  }
  await audit(ctx, current, state, 321n);
  return 'KEEP preserved 320 fills for both owners, including 254 archived. A replay changed nothing. Fill 321 exhausted the maker outside both pinned histories. Fees and all five reserves reconciled.';
}
