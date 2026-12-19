// Installed T-08 and T-09. Start with the same five ledgers, two customers
// and unrelated ICP bid as the exact-swap rollback exercise.
import assert from 'node:assert/strict';
import {alice, bo} from '../exchange/test/ledgers.mjs';
import {args, prepare} from './route-trap.mjs';
export {args};

const USD = 0, ICP = 3, SOL = 4, BUY = 0, SELL = 1;
const P = 100_000_000n, Q = 2_000_000_000n, SECOND = 1_000_000_000n;
const rate = 1001n * P / 10n, hundred = 100n * P;
const gross = (asset, n, price) => n * price / (asset === SOL ? 1000n * P : 100n * P);
const net = g => g - g / 1000n;
const debit = g => g + g / 1000n;
const slice = (asset, n, price) => {
  const g = gross(asset, n, price);
  return [n, price, g, g / 1000n];
};
const plans = rows => rows.map(f => [f.amount, f.price, f.gross, f.fee]);
const movement = r => [r.sold, r.received, r.sale_gross, r.sale_fee, r.buy_gross, r.buy_fee, r.residual];
const ids = r => [r.first_fill, r.last_sale, r.last_fill];
const terms = r => [r.requested, r.floor, r.cap, r.absolute, r.full, r.deadline_ns];
const market = (head, asset) => head.markets.find(m => m.asset === asset);
const order = (head, asset, key) => market(head, asset).orders.find(t => t.key === key);
const fills = head => head.markets.flatMap(m => m.fills).sort((a, b) => Number(a.id - b.id));

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const {peers, before, deadline} = await prepare(ctx);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const quote = t => call(alice, 'partial_quote', SOL, ICP, ...t);
  const swap = (key, t) => call(alice, 'partial_swap', SOL, ICP, key, key + 1n, ...t);
  const status = key => call(alice, 'partial_status', key);
  const post = async (asset, key, amount, price, until = 0n) =>
    assert.equal(await call(bo, 'order', asset, key, asset === SOL ? BUY : SELL, amount, price, 0, until), 0);
  const remove = async key => assert.equal(await call(bo, 'cancel', key), 0);
  const image = async () => Promise.all([alice, bo].map(async who => {
    const {revision, markets, wallet} = await call(who, 'account_snapshot');
    return {revision, markets, balances: wallet.wallet.assets.map(a => [a.free, a.held, a.locked])};
  }));
  const history = [];
  function checkTerms(row, t, key = 0n) {
    assert.deepEqual([row.code, row.source, row.target, row.sell_key, row.buy_key, ...terms(row)],
      [0, SOL, ICP, key, key ? key + 1n : 0n, ...t]);
    assert.ok(row.created_ns < row.deadline_ns);
  }
  function noTrade(row, reason) {
    assert.deepEqual([row.status, row.reason], [5, reason]);
    assert.deepEqual([...movement(row), ...ids(row)], Array(10).fill(0n));
    assert.deepEqual([row.sale_plan, row.buy_plan], [[], []]);
  }
  async function commit(key, t) {
    assert.equal(await swap(key, t), 0);
    const row = await status(key);
    checkTerms(row, t, key);
    assert.deepEqual([row.sale_plan, row.buy_plan, row.free_source, row.free_target, row.free_quote],
      [[], [], 0n, 0n, 0n]);
    assert.equal((await status(key + 1n)).code, 8);
    assert.equal((await call(bo, 'partial_status', key)).code, 8);
    history.push(row);
    return row;
  }
  // Strip just the two new terminal tickets. Neither maker, prior order,
  // fill stream, nor any available, held or locked amount may have changed.
  async function unchanged(prior, key, kind, requested, target) {
    const after = await image();
    for (const [asset, own, peer, amount] of [[SOL, key, key + 1n, requested], [ICP, key + 1n, key, target]]) {
      const t = market(after[0], asset).orders.pop();
      assert.deepEqual([t.key, t.route_peer, t.kind, t.amount, t.status, t.held, t.filled, t.gross, t.fee],
        [own, peer, kind, amount, 5, 0n, 0n, 0n, 0n]);
    }
    assert.deepEqual(after, prior.map(h => ({...h, revision: h.revision + 1n})));
  }
  async function kill(key, t, reason, stale = false) {
    const prior = await image();
    if (!stale) {
      const q = await quote(t);
      checkTerms(q, t);
      noTrade(q, reason);
    }
    noTrade(await commit(key, t), reason);
    await unchanged(prior, key, 6, t[0], 0n);
  }
  // Check extremality with adjacent integer quantities, independent of the
  // engine's two closed-form inverses. Each fixture here has one ask.
  async function ready(t, sold, received, bid, ask, available) {
    const q = await quote(t);
    checkTerms(q, t);
    const [max, , , absolute, full] = t;
    const sale = slice(SOL, sold, bid), buy = slice(ICP, received, ask);
    const cost = debit(buy[2]);
    assert.ok(received >= absolute && received * max >= full * sold);
    assert.ok(net(sale[2]) >= cost && net(gross(SOL, sold - 1n, bid)) < cost);
    assert.ok(received === available || debit(gross(ICP, received + 1n, ask)) > net(gross(SOL, max, bid)));
    assert.deepEqual([q.status, q.reason, ...ids(q)], [2, 0, 0n, 0n, 0n]);
    assert.deepEqual(plans(q.sale_plan), [sale]);
    assert.deepEqual(plans(q.buy_plan), [buy]);
    assert.deepEqual(movement(q), [sold, received, sale[2], sale[3], buy[2], buy[3], net(sale[2]) - cost]);
    return q;
  }

  // T-08. Two full ICP would cost 200.20. Even though the wallet can
  // cover the difference, neither its 4.98 free nor its 20.02 hold may pay.
  await remove(2n);
  await post(ICP, 3n, 2n * P, hundred);
  const start = await image();
  assert.deepEqual(start[0].balances[USD], [4_980_000n, 20_020_000n, 0n]);
  assert.equal(await call(alice, 'cross_swap', SOL, ICP, 10n, 11n, Q, hundred, 2n * P, hundred, deadline), 0);
  await unchanged(start, 10n, 2, Q, 2n * P);
  const sold = 1_999_999_991n, received = 199_800_000n;
  const full = [Q, hundred, hundred, received, received, deadline];
  const exact = await ready(full, sold, received, rate, hundred, 2n * P);
  assert.deepEqual([exact.free_source, exact.free_target, exact.free_quote], [Q, 0n, 4_980_000n]);
  const original = await image();
  for (const index of [3, 4]) {
    const invalid = [...full];
    invalid[index] = 0n;
    assert.equal((await quote(invalid)).code, 5);
    assert.equal(await swap(20n, invalid), 5);
    assert.equal((await status(20n)).code, 8);
  }
  assert.deepEqual(await image(), original);
  // The final nine source atoms increase gross and fee together. Selling
  // them would deliver no additional cash. One more ICP atom costs one more.
  assert.deepEqual([gross(SOL, Q, rate), exact.sale_gross, exact.sale_fee],
    [200_200_000n, 200_199_999n, 200_199n]);
  assert.equal(net(exact.sale_gross), net(gross(SOL, Q, rate)));
  assert.equal(debit(gross(ICP, received + 1n, hundred)), net(exact.sale_gross) + 1n);
  await kill(20n, [Q, hundred, hundred, received + 1n, received + 1n, deadline], 2);
  await kill(22n, [Q, hundred, hundred, received, received + 1n, deadline], 3);

  // T-09. With only 0.2 SOL authorized, the 95 and 10.50 limits both
  // hold but cannot deliver 9.5 ICP per SOL. Floor division would accept
  // the next full-sale minimum even though the exact ratio fails.
  await remove(1n);
  await remove(3n);
  const low = 95n * P, cap = 105n * P / 10n, small = 200_000_000n;
  await post(SOL, 4n, small, low);
  await post(ICP, 5n, 2n * P, cap);
  const loose = [small, low, cap, 19_000_000n, 180_590_856n, deadline];
  const thin = await ready(loose, 199_999_990n, 180_590_847n, low, cap, 2n * P);
  const missed = thin.full + 1n;
  assert.equal(missed * thin.sold / small, thin.received);
  assert.ok(missed * thin.sold > thin.received * small);
  await kill(24n, [small, low, cap, thin.absolute, missed, deadline], 3);
  const strict = [small, low, cap, thin.absolute, 190_000_000n, deadline];
  await kill(26n, strict, 3);
  // A better first bid makes a smaller, separately consented route
  // feasible. The original request still chooses the largest prefix.
  await post(SOL, 6n, small / 10n, 105n * P);
  await ready([small / 10n, low, cap, thin.absolute, 19_000_000n, deadline],
    19_999_991n, 19_960_057n, 105n * P, cap, 2n * P);
  const large = await quote([small, low, cap, thin.absolute, thin.absolute, deadline]);
  assert.deepEqual([large.status, large.sold, large.received], [2, 199_999_990n, 182_491_809n]);
  assert.deepEqual(plans(large.sale_plan), [slice(SOL, small / 10n, 105n * P), slice(SOL, 179_999_990n, low)]);
  assert.ok(large.received * small < strict[4] * large.sold);
  await kill(28n, strict, 3);

  // Restore the original T-08 depth. Settle at both exact boundaries.
  for (const key of [4n, 5n, 6n]) await remove(key);
  await post(SOL, 7n, Q, rate);
  await post(ICP, 8n, 2n * P, hundred);
  async function settle(key, t, expected, first, bidKey, askKey) {
    const prior = await image(), row = await commit(key, t), after = await image();
    assert.deepEqual([row.status, row.reason, ...ids(row)], [2, 0, first, first, first + 1n]);
    assert.deepEqual(movement(row), movement(expected));
    const [a, b] = after;
    for (const h of after) assert.equal(h.revision, prior[0].revision + 1n);
    for (const [asset, id, own, maker, qty, price, g, fee] of [
      [SOL, first, key, bidKey, row.sold, expected.sale_plan[0].price, row.sale_gross, row.sale_fee],
      [ICP, first + 1n, key + 1n, askKey, row.received, expected.buy_plan[0].price, row.buy_gross, row.buy_fee],
    ]) {
      const ticket = order(a, asset, own);
      assert.deepEqual([ticket.kind, ticket.status, ticket.key, ticket.route_peer, ticket.amount,
        ticket.filled, ticket.held, ticket.gross, ticket.fee],
        [6, 2, own, asset === SOL ? key + 1n : key, asset === SOL ? t[0] : qty, qty, 0n, g, fee]);
      for (const [head, idKey, passive, charge] of [[a, own, false, fee], [b, maker, true, g / 2000n]]) {
        const f = market(head, asset).fills.at(-1);
        assert.deepEqual([f.id, f.key, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns],
          [id, idKey, passive, qty, price, g, charge, row.created_ns]);
      }
    }
    assert.deepEqual(a.balances[USD], [prior[0].balances[USD][0] + row.residual, 20_020_000n, 0n]);
    assert.deepEqual(order(a, ICP, 90n), order(start[0], ICP, 90n));
    return after;
  }
  const [a, b] = await settle(30n, full, exact, 1n, 7n, 8n);
  assert.deepEqual([a.balances[SOL], a.balances[ICP]], [[9n, 0n, 0n], [received, 0n, 0n]]);
  assert.deepEqual([b.balances[USD], b.balances[SOL], b.balances[ICP]],
    [[249_400_002n, 0n, 0n], [sold, 0n, 0n], [0n, 200_000n, 0n]]);
  const bid = order(b, SOL, 7n), ask = order(b, ICP, 8n);
  assert.deepEqual([bid.status, bid.remaining, bid.held, bid.fee], [3, 9n, 0n, 100_099n]);
  assert.deepEqual([ask.status, ask.remaining, ask.held, ask.fee], [1, 200_000n, 200_000n, 99_900n]);
  await remove(8n);

  // Synthetic atom-scale prices force a nonzero surplus. With only ten
  // target atoms offered, one source atom buys the lot. 10*9 = 90*1,
  // so raising M by one misses the exact product by a single unit.
  const high = 10_000n * P, price = 20n * P;
  await post(SOL, 9n, 9n, high);
  await post(ICP, 10n, 10n, price);
  const boundary = [9n, high, price, 10n, 90n, deadline];
  const tiny = await ready(boundary, 1n, 10n, high, price, 10n);
  assert.equal(tiny.residual, 8n);
  await kill(32n, [9n, high, price, 10n, 91n, deadline], 3);
  const [buyer, maker] = await settle(34n, boundary, tiny, 3n, 9n, 10n);
  assert.deepEqual(buyer.balances[SOL], [8n, 0n, 0n]);
  assert.deepEqual(maker.balances[USD], [249_399_913n, 81n, 0n]);

  // Valid depth disappears between review and execution, once by cancel
  // and once by hard expiry. Neither case grants a cash-only sale.
  const tail = [8n, high, price, 404n, 404n, deadline];
  const time = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(time);
  await post(ICP, 11n, 1000n, price);
  const expiry = order((await image())[1], ICP, 11n).created_ns + 2n * SECOND;
  await ready(tail, 8n, 404n, high, price, 1000n);
  await remove(11n);
  await kill(36n, tail, 1, true);
  await post(ICP, 12n, 1000n, price, expiry);
  await ready(tail, 8n, 404n, high, price, 1000n);
  const restored = await image();
  assert.equal(await swap(36n, tail), 0);
  assert.deepEqual(await image(), restored);
  await pic.setTime(time + 2000);
  await pic.tick(8);
  const expired = order((await image())[1], ICP, 12n);
  assert.deepEqual([expired.status, expired.held, expired.filled], [4, 0n, 0n]);
  await kill(38n, tail, 1, true);
  const prior = await image();
  const late = [...tail.slice(0, -1), expiry];
  assert.equal((await quote(late)).code, 12);
  assert.equal(await swap(40n, late), 12);
  assert.equal((await status(40n)).code, 8);
  const fallback = key => call(alice, 'direct_swap', SOL, SELL, true, key, 8n, high, 80n, deadline);
  for (const key of [38n, 39n]) assert.equal(await fallback(key), 10);
  assert.deepEqual(await image(), prior);
  const consent = await call(alice, 'direct_quote', SOL, SELL, true, 8n, high, 80n, deadline);
  assert.deepEqual([consent.status, consent.spent, consent.received], [2, 8n, 80n]);
  assert.equal(await fallback(42n), 0);
  const cash = await call(alice, 'direct_status', 42n);
  assert.deepEqual([cash.status, cash.received, cash.first_fill, cash.last_fill], [2, 80n, 5n, 5n]);
  const final = await image();
  assert.equal(final[0].revision, prior[0].revision + 1n);
  assert.equal(await swap(30n, full), 0);
  assert.equal(await swap(34n, boundary), 0);
  assert.equal(await swap(38n, tail), 0);
  assert.equal(await swap(38n, [8n, high, price, 403n, 404n, deadline]), 10);
  assert.equal(await fallback(42n), 0);
  assert.deepEqual(await image(), final);
  assert.deepEqual([final[0].balances[USD], final[0].balances[SOL], final[0].balances[ICP]],
    [[4_980_088n, 20_020_000n, 0n], [0n, 0n, 0n], [received + 10n, 0n, 0n]]);
  assert.deepEqual([final[1].balances[USD], final[1].balances[SOL], final[1].balances[ICP]],
    [[249_399_914n, 0n, 0n], [Q, 0n, 0n], [199_990n, 0n, 0n]]);
  for (const h of final) assert.deepEqual(fills(h).map(f => f.id), [1n, 2n, 3n, 4n, 5n]);
  const page = await call(alice, 'partial_page', 0n, 64);
  assert.equal(page.revision, final[0].revision);
  assert.equal(page.more, false);
  assert.deepEqual(page.items, history);
  for (const p of peers) {
    const r = await ctx.call(baseline, 'reserve_status', p.asset);
    const total = before.reserves[p.asset].actual;
    assert.deepEqual([r.valid, r.exact, r.actual, r.liabilities, r.fees, r.revision],
      [true, true, total, total, p.asset === USD ? 599_998n : 0n, final[0].revision]);
    assert.equal(await p.reserve(), total);
    assert.deepEqual(await p.blocks(), before.blocks[p.asset]);
  }
  const result = {paired: history.filter(r => r.status === 2).length, killed: history.filter(r => r.status === 5).length,
    exactKilled: 1, fallback: 1, fills: fills(final[0]).length, sold: String(exact.sold), received: String(exact.received),
    residual: String(tiny.residual), feeAtoms: '599998', held: String(final[0].balances[USD][1]), unchangedLedgers: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
