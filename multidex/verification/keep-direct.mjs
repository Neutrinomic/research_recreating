// Local KEEP from artifacts/accounts (v4) to the direct-swap candidate,
// then restart the same v5 image with both direct tickets already archived.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, P = 100_000_000n;
const cash = 5_000_000n, coins = 100_000n, debit = 1_000_000n;
const owners = [alice, bo];
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const order = (key, side, quantity, price) => ['order', BTC, key, side, quantity, price, 0, 0n];
const oldAsk = order(40n, SELL, 4_500n, 50n * P);
const oldBuy = order(40n, BUY, 2_000n, 50n * P);
const better = order(43n, BUY, 10_000n, 4_910_000_000n);

// The same key 500 belongs to different owners. The sale misses its
// minimum by one atom until a better bid arrives *after* the decision.
const buy = deadline_ns => ({asset: BTC, side: BUY, exact: false, key: 500n,
  input: 6_903n, limit: 62n * P, minimum: 13_719n, deadline_ns});
const sale = (deadline_ns, key = 500n) => ({asset: BTC, side: SELL, exact: true, key,
  input: 10_000n, limit: 49n * P, minimum: 4_897n, deadline_ns});
const send = (as, who, t) => as(who, 'direct_swap', t.asset, t.side, t.exact, t.key,
  t.input, t.limit, t.minimum, t.deadline_ns);
const bought = {status: 2, reason: 0, base: 13_719n, gross: 6_896n, fee: 5n, target: 0n,
  spent: 6_901n, received: 13_719n, remaining: 2n, first_fill: 2n, last_fill: 4n};
const killed = {status: 5, reason: 2, base: 0n, gross: 0n, fee: 0n, target: 10_000n,
  spent: 0n, received: 0n, remaining: 10_000n, first_fill: 0n, last_fill: 0n};
const sold = {status: 2, reason: 0, base: 10_000n, gross: 4_910n, fee: 4n, target: 10_000n,
  spent: 10_000n, received: 4_906n, remaining: 0n, first_fill: 5n, last_fill: 5n};

async function preview(as, who, terms, result) {
  const {asset, side, exact, input, limit, minimum, deadline_ns} = terms;
  const balances = (await as(who,'wallet')).assets;
  const free_input = balances[side ? asset : USD].free, free_output = balances[side ? USD : asset].free;
  const q = await as(who, 'direct_quote', asset, side, exact, input, limit, minimum, deadline_ns);
  assert.ok(q.created_ns > 0n && q.created_ns < deadline_ns);
  const plan = result === bought ? [
    {amount: 2_500n, price: 50n*P, gross: 1_250n, fee: 1n},
    {amount: 7_500n, price: 50n*P, gross: 3_750n, fee: 3n},
    {amount: 3_719n, price: 51n*P, gross: 1_896n, fee: 1n},
  ] : result === sold ? [{amount: 10_000n, price: 4_910_000_000n, gross: 4_910n, fee: 4n}] : [];
  assert.deepEqual({...q, plan:q.plan.map(fill => ({...fill}))}, {code: 0, ...terms, ...result, plan, free_input, free_output,
    key: 0n, created_ns: q.created_ns, first_fill: 0n, last_fill: 0n});
}

async function swap(as, who, terms, result, id) {
  await preview(as, who, terms, result);
  assert.equal((await as(who, 'direct_status', terms.key)).code, 8);
  assert.equal(await send(as, who, terms), 0);
  const row = await as(who, 'direct_status', terms.key);
  const {created_ns} = row;
  assert.ok(created_ns > 0n && created_ns < terms.deadline_ns);
  assert.deepEqual({...row}, {code: 0, ...terms, ...result, created_ns, plan:[], free_input:0n, free_output:0n});
  const [{some: {asset, order: t}}] = await as(who, 'order_status', [terms.key]);
  const amount = terms.side === SELL ? terms.input : result.base;
  assert.equal(asset, terms.asset);
  assert.deepEqual({...t}, {id, key: terms.key, side: terms.side, route_peer: 0n, kind: terms.exact ? 5 : 4,
    status: result.status, price: terms.limit, amount, filled: result.base, remaining: amount - result.base,
    gross: result.gross, fee: result.fee, held: 0n, created_ns, deadline_ns: terms.deadline_ns});
  return {terms, row, ticket: t};
}

// Pad only with post-only bids that would cross the standing ask.
// They must leave no reservation, print or fee.
async function padding(as, first, count) {
  for (let i = 0; i < count; i += 32) {
    const batch = Array.from({length: Math.min(32, count - i)}, (_, j) => ({
      asset: BTC, key: BigInt(first + i + j), side: BUY, amount: 100n,
      price: 51n * P, post_only: true, deadline_ns: 0n,
    }));
    assert.deepEqual([...await as(alice, 'maker_batch', batch)], batch.map(() => 0));
  }
}

async function archive(as, who, snapshot) {
  const orders = [], fills = [];
  for (let i = 0; ; i++) {
    assert.ok(i < 4, 'archive cursor stalled');
    const page = await as(who, 'account_archive', snapshot.revision,
      orders.at(-1)?.id ?? 0n, fills.at(-1)?.id ?? 0n);
    assert.deepEqual([...page.owner], [...who.toUint8Array()]);
    assert.deepEqual([page.code, page.revision], [0, snapshot.revision]);
    for (const [rows, name, target] of [[page.orders, 'order', orders], [page.fills, 'fill', fills]]) {
      for (const r of rows) {
        assert.equal(r.asset, BTC);
        assert.ok(r[name].id > (target.at(-1)?.id ?? 0n));
        target.push(r[name]);
      }
    }
    if (!page.has_more) break;
  }
  return {orders, fills};
}

function executions(side, phase) {
  // Alice buys and Bo sells. Only the last sale reverses their maker
  // and taker roles. Gross and both fees are floored separately per fill.
  const slices = [
    [40n, 40n, 2_000n, 50n * P, 1_000n, 1n, 0n],
    [500n, 40n, 2_500n, 50n * P, 1_250n, 1n, 0n],
    [500n, 41n, 7_500n, 50n * P, 3_750n, 3n, 1n],
    [500n, 42n, 3_719n, 51n * P, 1_896n, 1n, 0n],
    [43n, 501n, 10_000n, 4_910_000_000n, 4_910n, 2n, 4n],
  ];
  return slices.slice(0, [1, 4, 5][phase]).map((r, i) =>
    [BigInt(i + 1), r[side], side, i === 4 ? side === BUY : side === SELL, r[2], r[3], r[4], r[5 + side]]);
}

// Read the v4 wire methods through both generated clients. Historical
// IDs and receipts stay comparable even when their working slots move.
async function inspect(ctx, image, s, phase) {
  const as = client(ctx, image), rows = [];
  for (const [side, who] of owners.entries()) {
    assert.deepEqual(await as(who, 'my_profile'), s.profiles[side]);
    const snap = await as(who, 'account_snapshot');
    const cold = await archive(as, who, snap);
    const hot = snap.markets[0];
    assert.equal(hot.asset, BTC);
    const all = [...cold.orders, ...hot.orders];
    if (s.original) {
      const old = s.original[side];
      assert.deepEqual(cold.orders.filter(t => t.id <= 128n && t.id !== 1n && t.id !== 3n), old.cold.orders);
      assert.deepEqual(cold.fills.slice(0, 1), old.cold.fills);
    }
    const keys = [40n, 41n, 42n, 43n, 500n, 501n];
    const status = await as(who, 'order_status', keys);
    assert.deepEqual(status.map(r => r && r.some.order), keys.map(k => all.find(t => t.key === k) ?? null));
    const fills = (await as(who, 'my_fills', 0n, 200)).map(r => r.fill);
    assert.deepEqual([...cold.fills, ...hot.fills], fills);
    assert.deepEqual(fills.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee]),
      executions(side, phase));
    assert.equal(cold.fills.length, phase ? 4 : 1);
    const {now, ...wallet} = snap.wallet.wallet;
    const expected = [
      [[3_994_094n, 4_905n, debit], [2_000n, 0n, 0n]],
      [[3_982_278n, 9_820n, debit], [15_719n, 0n, 0n]],
      [[3_982_281n, 4_905n, 0n], [25_719n, 0n, 0n]],
    ][phase];
    const seller = [[[1_000n, 7_895n, 12_801n][phase], 0n, 0n],
      [phase === 2 ? 48_000n : 58_000n, phase ? 26_281n : 40_000n, 0n]];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      [...(side === BUY ? expected : seller), [0n, 0n, 0n], [0n, 0n, 0n], [0n, 0n, 0n]]);
    if (side === SELL) {
      const [first, , last] = status.map(r => r && r.some.order);
      assert.deepEqual([first.id, first.status, first.filled, first.held],
        phase ? [1n, 2, 4_500n, 0n] : [1n, 1, 2_000n, 2_500n]);
      assert.deepEqual([last.id, last.status, last.filled, last.held],
        phase ? [4n, 1, 3_719n, 26_281n] : [4n, 1, 0n, 30_000n]);
    }
    if (phase) {
      const direct = s.swaps[side];
      assert.deepEqual(cold.orders.find(t => t.key === 500n), direct.ticket);
      if (image.wire.direct_status) assert.deepEqual(await as(who, 'direct_status', 500n), direct.row);
      if (phase === 2 && side === SELL) {
        assert.deepEqual(status.at(-1).some.order, s.final.ticket);
        if (image.wire.direct_status) assert.deepEqual(await as(bo, 'direct_status', 501n), s.final.row);
      }
    }
    rows.push({cold, hot, fills, wallet, revision: snap.revision, inbox: snap.inbox});
  }
  const [buyer, seller] = rows;
  assert.equal(buyer.revision, seller.revision);
  assert.equal(buyer.cold.orders.length + seller.cold.orders.length, phase ? 250 : 124);
  assert.deepEqual(buyer.fills.map(f => f.at_ns), seller.fills.map(f => f.at_ns));
  if (phase) assert.ok(buyer.fills.slice(1, 4).every(f => f.at_ns === s.swaps[BUY].row.created_ns));
  if (phase === 2) assert.equal(buyer.fills[4].at_ns, s.final.row.created_ns);
  assert.equal((await as(alice, 'maker_state')).through, [129n, 253n, 254n][phase]);
  assert.deepEqual(await as(alice, 'transfer_status', 902n), phase === 2 ? s.paid : s.pending);
  assert.deepEqual(await as(cy, 'order_status', [40n, 500n, 501n]), [null, null, null]);
  if (image.wire.direct_status) assert.equal((await as(cy, 'direct_status', 500n)).code, 8);
  return rows;
}

async function audit(ctx, image, s, phase) {
  const rows = await inspect(ctx, image, s, phase);
  if (image !== ctx.baseline) assert.deepEqual(await inspect(ctx, ctx.baseline, s, phase), rows);
  for (const l of s.ledgers) {
    const k = l.asset, total = k === USD ? cash - (phase === 2 ? debit : 0n) : k === BTC ? coins : 0n;
    const fees = k === USD ? [1n, 7n, 13n][phase] : 0n;
    const r = await ctx.call(image, 'reserve_status', k);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [rows[0].revision, true, true, false, total, total, fees, k === USD && phase !== 2 ? debit : 0n]);
    assert.equal(await l.reserve(), total);
    assert.equal(await l.balance(alice), l.initial - (k === USD ? total + (phase === 2 ? 2n : 1n) * l.fee : 0n));
    assert.equal(await l.balance(bo), l.initial - (k === BTC ? coins + l.fee : 0n));
    assert.equal(await l.actor.icrc1_total_supply(), total + await l.balance(alice) + await l.balance(bo));
  }
  assert.deepEqual(await histories(s.ledgers), phase === 2 ? s.posted : s.blocks);
  return rows;
}

async function checkpoint(ctx, image, s, phase) {
  s.saved = await audit(ctx, image, s, phase);
  const d = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([d.paused, d.pending_call_callbacks, d.pending_timer_callbacks], [true, 0n, 0]);
}

export async function seed(ctx) {
  const {baseline} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.my_profile && baseline.wire.account_archive && !baseline.wire.direct_swap);
  const ledgers = await installLedgers(ctx), [usd, btc] = ledgers, profiles = [];
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, l, amount, market] of [[alice, usd, cash, 'ckBTC-ckUSDC'], [bo, btc, coins, 'ICP-ckUSDC']]) {
    const block = await l.push(who, amount, 901n);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, key: 901n, amount});
    assert.equal(await as(who, 'claim_push', l.asset, amount, 901n, block), 0);
    const first = await as(who, 'open_profile', '', []);
    assert.equal(first.code, 0);
    const profile = await as(who, 'save_preferences', first.revision, market, [market]);
    assert.ok(profile.revision > first.revision);
    assert.deepEqual({...profile}, {...first, code: 0, last: market, recent: [market], revision: profile.revision, promoted: true});
    profiles.push(profile);
  }
  const until = await nowNs(ctx.pic) + 600_000_000_000n;
  assert.equal(await as(alice, 'prepare_withdraw', USD, debit - usd.fee, 902n, until), 0);
  const pending = await as(alice, 'transfer_status', 902n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, debit]);
  const s = {ledgers, profiles, pending, until, blocks: await histories(ledgers)};
  assert.equal(await as(bo, ...oldAsk), 0);
  assert.equal(await as(alice, ...oldBuy), 0);
  assert.equal(await as(bo, ...order(41n, SELL, 7_500n, 50n * P)), 0);
  assert.equal(await as(bo, ...order(42n, SELL, 30_000n, 51n * P)), 0);
  assert.equal(await as(alice, ...order(41n, BUY, 10_000n, 49n * P)), 0);
  await padding(as, 1000, 124);
  await checkpoint(ctx, baseline, s, 0);
  s.original = s.saved;
  return s;
}

async function replay(ctx, s) {
  const old = client(ctx, ctx.baseline), next = client(ctx, ctx.current);
  for (const [i, who] of owners.entries()) {
    const {terms, row} = s.swaps[i];
    assert.equal(await send(next, who, terms), 0);
    for (const field of ['input', 'limit', 'minimum', 'deadline_ns']) {
      assert.equal(await send(next, who, {...terms, [field]: terms[field] + 1n}), 10);
    }
    assert.deepEqual(await next(who, 'direct_status', terms.key), row);
    assert.equal(await old(who, ...order(terms.key, i, 100n, 50n * P)), 10);
    assert.equal(await old(who, 'cancel', terms.key), 13);
    assert.equal(await old(who, 'prepare_withdraw', USD, 1n, terms.key, s.until), 10);
  }
  assert.equal(await old(bo, ...oldAsk), 0);
  assert.equal(await old(alice, ...oldBuy), 0);
  assert.equal(await old(alice, ...better), 0);
}

async function pay(ctx, s) {
  const old = client(ctx, ctx.baseline), next = client(ctx, ctx.current), [usd] = s.ledgers;
  assert.equal(await old(alice, 'execute_transfer', 902n), 0);
  let t = await next(alice, 'transfer_status', 902n);
  for (let i = 0; i < 50 && t.status === 2; i++) {
    await ctx.pic.tick(2);
    t = await next(alice, 'transfer_status', 902n);
  }
  const block = BigInt(s.blocks[USD].length);
  assert.deepEqual({...t}, {...s.pending, status: 4, block, attempts: 1});
  await checkReceipt(usd, block, {from: ctx.canisterId, to: alice, key: 902n, amount: t.amount, created: t.created});
  s.paid = t;
  s.posted = await histories(s.ledgers);
  assert.deepEqual(s.posted[USD].slice(0, -1), s.blocks[USD]);
  assert.deepEqual(s.posted.slice(1), s.blocks.slice(1));
  assert.equal(await next(alice, 'execute_transfer', 902n), 0);
  assert.equal(await old(alice, 'reconcile', 902n, block), 0);
}

export async function verify(ctx) {
  const {step, current, previous, state: s} = ctx;
  const as = client(ctx, current), old = client(ctx, ctx.baseline);
  assert.ok(current.wire.direct_quote && current.wire.direct_swap && current.wire.direct_status);
  assert.deepEqual(await audit(ctx, current, s, step - 1), s.saved);
  const revision = s.saved[0].revision;
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    s.deadline = await nowNs(ctx.pic) + 60_000_000_000n;
    // The old archived buy, live bid, deposit and withdrawal keep their keys.
    for (const key of [40n, 41n, 901n, 902n]) {
      assert.equal(await send(as, alice, {...buy(s.deadline), key}), 10);
    }
    const purchase = await swap(as, alice, buy(s.deadline), bought, 130n);
    assert.equal((await as(bo, 'direct_status', 500n)).code, 8);
    const refusal = await swap(as, bo, sale(s.deadline), killed, 131n);
    s.swaps = [purchase, refusal];
    await padding(old, 2000, 121);
    assert.equal((await as(bo, 'maker_state')).through, 252n);
    assert.equal(await old(alice, ...better), 0);
    // Exactly the same sale would now succeed, but its original result is final.
    await preview(as, bo, refusal.terms, sold);
    await replay(ctx, s);
    await checkpoint(ctx, current, s, 1);
    assert.equal(s.saved[0].revision, revision + 124n);
    return 'Changed-image KEEP retained funded profiles, a partial ask, a payout lock and 124 archived orders. A budget buy and a killed sale survived compaction into 250 archived orders.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  await ctx.pic.advanceTime(61_000);
  await ctx.pic.tick(2);
  assert.ok(await nowNs(ctx.pic) > s.deadline);
  await replay(ctx, s);
  assert.deepEqual(await audit(ctx, current, s, 1), s.saved);
  assert.equal(await send(as, bo, sale(s.deadline, 501n)), 12);
  const fresh = sale(await nowNs(ctx.pic) + 60_000_000_000n, 501n);
  s.final = await swap(as, bo, fresh, sold, 254n);
  assert.equal(await send(as, bo, fresh), 0);
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  await pay(ctx, s);
  await replay(ctx, s);
  await audit(ctx, current, s, 2);
  return 'Same-image KEEP retained both direct receipts. Replay after expiry did not trade again. A new sale filled, one payout posted and both clients agreed on five fills and 13 fee atoms.';
}
