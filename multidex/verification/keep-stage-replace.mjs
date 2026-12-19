// D-06. Populate the frozen immediate-replacement image before either KEEP.
// The two buyers use the same private key. One ask can fill only one buyer.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, lot = 100_000_000n, second = 1_000_000_000n;
const cash = 40_511_000n, peer = 30_000_000n, coins = lot + lot / 2n;
const pool = 15_000_000n, lock = 501_000n, payout = 910n;
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const blocks = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const revision = async as => (await as(alice, 'account_snapshot')).revision;
const stageArgs = r => [r.asset, r.key, r.side, r.amount, r.price, r.epoch, r.deadline_ns];
const replaceArgs = r => ['replace_with_stage', r.old_key, r.parent_id, r.waiting, r.key, r.asset,
  r.side, r.amount, r.price, r.epoch, r.deadline_ns, r.extended];
const immediate = r => ['replace_order', r.old_key, r.key, r.amount, r.price, r.deadline_ns];
const blank = (key, code = 0) => ({code, cancelled: false, parked: false, key, rule: 0, old_key: 0n,
  parent_id: 0n, waiting: false, asset: 0, side: 0, amount: 0n, price: 0n, epoch: 0n,
  deadline_ns: 0n, extended: false, sequence: 0n, revision: 0n, when_ns: 0n});

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([p.paused, p.pending_call_callbacks, p.pending_timer_callbacks], [true, 0n, 0]);
}

function waiting(key, price, deadline_ns, sequence, ordinal, created_ns, fok = false) {
  return {code: 0, asset: BTC, key, side: BUY, amount: lot, price: price * lot, epoch: 1n, deadline_ns,
    status: fok ? 1 : 17, reserved: price * 1_001_000n, sequence, ordinal, created_ns, final_ns: 0n,
    order_id: 0n, source: 0, round: 0n, dispatch_ns: 0n, observed_ns: 0n, applied_ns: 0n,
    mark: 0n, gross: 0n, fee: 0n};
}

// Queries only. In particular no command can repair a missed wake after KEEP.
async function observe(ctx, image, s) {
  const cashInPool = s.returned ? 0n : pool, locked = s.paid ? 0n : lock;
  const partial = s.refused ? 0n : 5_005_000n;
  const held = partial + (s.closed ? 0n : s.parked ? 11_011_000n : 10_010_000n);
  const free = cash - lock - cashInPool - 5_005_000n - held;
  const timed = s.expiry.status === 1 ? 1_001_000n : 0n;
  const positions = [
    [alice, free, held, locked, lot / 2n, 0n, s.successor ? [s.successor, s.parent] : [s.parent]],
    [bo, peer - 11_011_000n - timed, (s.mark ? 0n : 11_011_000n) + timed, 0n,
      s.mark ? lot : 0n, 0n, [s.expiry, s.ahead]],
    [cy, s.mark ? 15_992_000n : 4_997_500n, 0n, 0n, 0n, s.mark ? 0n : lot, []],
  ];
  for (const codec of new Set([ctx.baseline, image])) {
    const as = client(ctx, codec);
    for (const [who, usd, reserved, pending, btc, offered, rows] of positions) {
      const account = await as(who, 'account_snapshot');
      assert.equal(account.revision, s.rev);
      assert.deepEqual(account.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
        [[usd, reserved, pending], [btc, offered, 0n], ...Array(3).fill([0n, 0n, 0n])]);
      const page = await as(who, 'stage_page', 0n, 32);
      assert.deepEqual([page.code, page.revision, page.next, page.rows.map(r => ({...r}))],
        [0, s.rev, 0n, rows]);
      for (const row of rows) assert.deepEqual({...await as(who, 'stage_status', row.key)}, row);
    }
    const p = await as(alice, 'pool_account');
    assert.deepEqual([p.code, p.revision, p.cash, p.free, p.held, p.locked],
      [0, s.rev, cashInPool, free, held, locked]);
    assert.deepEqual(p.pools.map(r => [r.pool_id, r.cash, r.revision]),
      [[1n, cashInPool, (s.returned ?? s.funded).revision]]);
    assert.deepEqual(await as(alice, 'pool_receipt', 991n), s.funded);
    assert.deepEqual(await as(alice, 'transfer_status', payout), s.paid ?? s.pending);
    assert.deepEqual(await as(alice, 'my_fills', 0n, 10), s.fills);
    assert.equal((await as(alice, 'maker_state')).through, s.mark ? 7n : 5n);
    const orders = await as(alice, 'order_status', [11n, 12n, 21n, 22n, 41n, 42n, 44n]);
    assert.deepEqual(orders.map(r => r?.some.order.status ?? null),
      [3, 3, s.refused ? 3 : 1, null, null, s.mark ? (s.closed ? 3 : 1) : null, null]);
    assert.deepEqual({...orders[2].some.order}, {...s.partial, status: s.refused ? 3 : 1, held: partial});
    if (s.mark) {
      for (const [who, id, status, filled, hold] of [
        [bo, 6n, 2, lot, 0n], [alice, 7n, s.closed ? 3 : 1, 0n, held],
      ]) {
        const d = await as(who, 'stage_detail', 42n);
        const t = d.order.some;
        assert.deepEqual({...d.receipt}, who === bo ? s.ahead : s.successor);
        assert.deepEqual([t.id, t.status, t.filled, t.held, t.price, t.created_ns],
          [id, status, filled, hold, 11n * lot, d.receipt.final_ns]);
        assert.deepEqual((await as(who, 'order_status', [42n]))[0].some.order, t);
      }
      const fills = await as(bo, 'my_fills', 0n, 10);
      assert.deepEqual(fills.map(({fill: f}) => [f.id, f.key, f.amount, f.price, f.fee, f.maker]),
        [[2n, 42n, lot, 11n * lot, 11_000n, false]]);
    }
  }
}

async function audit(ctx, image, s) {
  await observe(ctx, image, s);
  for (const l of s.ledgers) {
    const total = [cash + peer - (s.paid ? lock : 0n), coins, 0n, 0n, 0n][l.asset];
    const fees = l.asset === USD ? (s.mark ? 24_000n : 7_500n) : 0n;
    const r = await ctx.call(image, 'reserve_status', l.asset);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.floor, r.fees, r.locked, r.unresolved],
      [s.rev, true, true, false, total, total, total, fees, l.asset === USD && !s.paid ? lock : 0n, 0]);
    assert.equal(await l.reserve(), total);
    const outside = await l.balance(alice) + await l.balance(bo) + await l.balance(cy);
    assert.equal(await l.actor.icrc1_total_supply(), total + outside);
  }
  assert.deepEqual(await blocks(s.ledgers), s.blocks);
}

async function replay(ctx, s) {
  const as = client(ctx, ctx.current);
  for (const r of s.immediate) {
    assert.deepEqual({...await as(alice, 'stage_replacement', r.key)}, blank(r.key));
    assert.deepEqual({...await as(alice, ...replaceArgs({...s.change, key: r.key}))}, blank(r.key, 10));
  }
  const staged = [s.parked, s.refused].filter(Boolean);
  for (const r of staged) {
    assert.deepEqual({...await as(alice, 'stage_replacement', r.key)}, r);
    assert.deepEqual({...await as(bo, 'stage_replacement', r.key)}, blank(r.key));
    assert.deepEqual({...await as(alice, ...replaceArgs(r))}, r);
    assert.deepEqual({...await as(alice, ...replaceArgs({...r, waiting: !r.waiting}))}, blank(r.key, 10));
    assert.deepEqual({...await as(alice, ...replaceArgs({...r, price: r.price + 1n}))}, blank(r.key, 10));
  }
  for (const codec of [ctx.baseline, ctx.current]) {
    const call = client(ctx, codec);
    for (const r of s.immediate) {
      assert.deepEqual({...await call(alice, 'replacement_receipt', r.key)}, r);
      assert.deepEqual({...await call(alice, ...immediate(r))}, {code: r.code, cancelled: true, placed: r.placed});
      assert.deepEqual({...await call(alice, ...immediate({...r, amount: 1n}))},
        {code: 10, cancelled: false, placed: false});
    }
    for (const r of staged) {
      assert.equal((await call(alice, 'replacement_receipt', r.key)).rule, 0);
      assert.deepEqual({...await call(alice, ...immediate(r))}, {code: 10, cancelled: false, placed: false});
      assert.equal(await call(alice, 'stage_limit', ...stageArgs(r)), 10);
      assert.equal(await call(alice, 'prepare_withdraw', USD, 500_000n, r.key, s.pending.expires), 10);
      assert.equal((await call(alice, 'create_pool', r.key, 'Reserved', false)).code, 10);
    }
    assert.equal(await call(alice, 'stage_fok', ...stageArgs(s.parent)), 0);
    assert.equal(await call(bo, 'stage_limit', ...stageArgs(s.ahead)), 0);
  }
  await audit(ctx, ctx.current, s);
}

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx, as = client(ctx, baseline);
  assert.equal(baseline.wasmSha256, '69d57c17326a6efe5940ec40dccaa2eb17f1bd5f373e9f7189a316999cee2345');
  assert.ok(baseline.wire.replacement_receipt && !baseline.wire.stage_replacement);
  const roles = [alice, bo, cy, ctx.sender, canisterId, ...reporters];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const ledgers = await installLedgers(ctx, [cy]);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  for (const [from, asset, amount] of [[alice, USD, cash], [bo, USD, peer], [cy, BTC, coins]]) {
    const key = 900n, l = ledgers[asset], block = await l.push(from, amount, key);
    await checkReceipt(l, block, {from, to: canisterId, key, amount});
    assert.equal(await as(from, 'claim_push', asset, amount, key, block), 0);
  }
  const until = await nowNs(pic) + 600n * second;
  assert.equal(await as(alice, 'prepare_withdraw', USD, lock - ledgers[USD].fee, payout, until), 0);
  const pending = await as(alice, 'transfer_status', payout);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, lock]);
  assert.equal((await as(alice, 'create_pool', 990n, 'Protected', true)).pool_id, 1n);
  const funded = await as(alice, 'fund_pool', 991n, 1n, pool);
  assert.deepEqual([funded.code, funded.cash_after], [0, pool]);
  const s = {ledgers, pending, funded, blocks: await blocks(ledgers), immediate: []};

  // The successful immediate replacement becomes the partially filled
  // parent of a later cancellation. The other immediate decision has no ticket.
  assert.equal(await as(cy, 'order', BTC, 50n, SELL, lot / 2n, 10n * lot, 0, 0n), 0);
  for (const [old_key, key, price, code] of [[11n, 21n, 10n * lot, 0], [12n, 22n, 50n * lot, 6]]) {
    assert.equal(await as(alice, 'order', BTC, old_key, BUY, lot, lot, 0, 0n), 0);
    const before = await revision(as);
    const terms = {old_key, key, amount: lot, price, deadline_ns: 0n};
    const result = {code, cancelled: true, placed: !code};
    assert.deepEqual({...await as(alice, ...immediate(terms))}, result);
    const r = await as(alice, 'replacement_receipt', key);
    assert.deepEqual({...r}, {...terms, ...result, rule: 1, asset: BTC, side: BUY,
      revision: before + 1n, when_ns: r.when_ns});
    s.immediate.push({...r});
  }
  s.partial = (await as(alice, 'order_status', [21n]))[0].some.order;
  const t = s.partial;
  assert.deepEqual([t.id, t.status, t.filled, t.remaining, t.held, t.fee, t.gross],
    [3n, 1, lot / 2n, lot / 2n, 5_005_000n, 5_000n, 5_000_000n]);
  s.fills = await as(alice, 'my_fills', 0n, 10);
  assert.deepEqual(s.fills.map(({fill: f}) => [f.id, f.key, f.amount, f.price, f.fee, f.maker]),
    [[1n, 21n, lot / 2n, 10n * lot, 5_000n, false]]);
  assert.equal(await as(cy, 'order', BTC, 51n, SELL, lot, 11n * lot, 0, 0n), 0);
  const now = await nowNs(pic), cut = now + 14n * second;
  s.parent = waiting(41n, 10n, cut, 1n, 1n, 0n, true);
  s.ahead = waiting(42n, 11n, cut, 2n, 1n, 0n);
  s.expiry = waiting(43n, 1n, now + 6n * second, 3n, 2n, 0n, true);
  for (const [who, row] of [[alice, s.parent], [bo, s.ahead], [bo, s.expiry]]) {
    assert.equal(await as(who, row.status === 1 ? 'stage_fok' : 'stage_limit', ...stageArgs(row)), 0);
    row.created_ns = (await as(who, 'stage_status', row.key)).created_ns;
    assert.ok(row.created_ns >= now && row.created_ns < row.deadline_ns);
  }
  s.change = {old_key: 41n, parent_id: 1n, waiting: true, key: 42n, asset: BTC, side: BUY, amount: lot,
    price: 11n * lot, epoch: 1n, deadline_ns: cut, extended: false};
  s.rev = await revision(as);
  await audit(ctx, baseline, s);
  await drain(ctx, baseline);
  return s;
}

// Discard the update reply. Only the owner query can recover the decision.
async function lose(ctx, s, terms, code) {
  const {current, pic, canisterId} = ctx, wire = current.wire.replace_with_stage;
  const start = await nowNs(pic);
  await pic.client.submitCall({canisterId, sender: alice, method: wire.methodName,
    payload: wire.encodeRequest(replaceArgs(terms).slice(1))});
  await pic.tick(10);
  const row = await client(ctx, current)(alice, 'stage_replacement', terms.key);
  assert.ok(row.when_ns >= start && row.when_ns <= await nowNs(pic) + 1_000_000n);
  assert.deepEqual({...row}, {...terms, code, rule: 1, cancelled: true, parked: !code,
    sequence: code ? 0n : 4n, revision: ++s.rev, when_ns: row.when_ns});
  return {...row};
}

async function publish(ctx, s) {
  const {baseline, pic} = ctx, old = client(ctx, baseline);
  assert.equal(await ctx.call(baseline, 'begin_prices', BTC, 1n, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await old(reporters[i], 'report_price', BTC, 1n, 1n, i, 11n * lot), 0);
  }
  await pic.tick(20);
  s.mark = await old(cy, 'market_mark', BTC);
  const {epoch, source, published, price, dispatch_ns, observed_ns, applied_ns} = s.mark;
  assert.deepEqual([epoch, source, published, price], [1n, 1, 1n, 11n * lot]);
  for (const [who, row, order_id, gross, fee] of [
    [bo, s.ahead, 6n, 11_000_000n, 11_000n], [alice, s.successor, 7n, 0n, 0n],
  ]) {
    const {final_ns} = await old(who, 'stage_status', row.key);
    assert.ok(row.created_ns < dispatch_ns && dispatch_ns <= applied_ns &&
      applied_ns <= final_ns && final_ns < row.deadline_ns);
    Object.assign(row, {status: 18, source, round: published, mark: price, dispatch_ns, observed_ns,
      applied_ns, final_ns, order_id, gross, fee});
    s.rev++;
  }
}

async function pay(ctx, s) {
  const {baseline, current, pic, canisterId} = ctx, usd = s.ledgers[USD];
  const old = client(ctx, baseline), as = client(ctx, current), before = await usd.balance(alice);
  assert.equal(await old(alice, 'execute_transfer', payout), 0);
  for (let i = 0; i < 50; i++) {
    await pic.tick(2);
    s.paid = await as(alice, 'transfer_status', payout);
    if (s.paid.status === 4) break;
    assert.equal(s.paid.status, 2);
  }
  const block = BigInt(s.blocks[USD].length);
  assert.deepEqual({...s.paid}, {...s.pending, status: 4, attempts: 1, block});
  assert.equal(await usd.balance(alice), before + lock - usd.fee);
  await checkReceipt(usd, block, {from: canisterId, to: alice, key: payout, amount: lock - usd.fee,
    created: s.pending.created});
  for (const call of [old, as]) assert.equal(await call(alice, 'execute_transfer', payout), 0);
  await pic.tick(10);
  const rows = await usd.blocks();
  assert.equal(rows.length, s.blocks[USD].length + 1);
  assert.deepEqual(rows.slice(0, -1), s.blocks[USD]);
  s.blocks[USD] = rows;
  s.rev += 2n;
}

export async function verify(ctx) {
  const {baseline, current, previous, step, state: s, pic} = ctx;
  const as = client(ctx, current), old = client(ctx, baseline);
  assert.ok(current.wire.stage_replacement && current.wire.replace_with_stage);
  await observe(ctx, current, s);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    assert.deepEqual({...await as(alice, ...replaceArgs(s.change))}, blank(42n, 14));
    assert.deepEqual({...await as(alice, 'stage_replacement', 42n)}, blank(42n));
    await replay(ctx, s);
    await pic.advanceTime(3_200);
    // Bo's sequence is valid on this market, but it never identified this parent.
    assert.deepEqual({...await as(alice, ...replaceArgs({...s.change, parent_id: s.ahead.sequence}))}, blank(42n, 10));
    assert.deepEqual({...await as(alice, 'stage_replacement', 42n)}, blank(42n));
    assert.equal(await revision(as), s.rev);
    s.parked = await lose(ctx, s, s.change, 0);
    assert.ok(s.parked.when_ns >= s.parent.created_ns + 3n * second);
    Object.assign(s.parent, {status: 4, final_ns: s.parked.when_ns});
    s.successor = waiting(42n, 11n, s.change.deadline_ns, 4n, 2n, s.parked.when_ns);
    assert.equal(await old(alice, 'cancel_stage', 42n), 14);
    await replay(ctx, s);
    s.refused = await lose(ctx, s, {...s.change, old_key: 21n, parent_id: 3n, waiting: false,
      key: 44n, price: 22n * lot}, 6);
    await replay(ctx, s);
    await drain(ctx, current);
    return 'Changed KEEP preserved two immediate receipts and a partial fill. After two lost replies the waiting replacement took fresh priority and the resting replacement recorded cancellation only.';
  }
  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  // No update until the restored alarm has refunded only Bo's short FOK.
  await pic.advanceTime(3_000);
  await pic.tick(20);
  const expired = await old(bo, 'stage_status', 43n);
  assert.ok(expired.final_ns >= s.expiry.deadline_ns);
  Object.assign(s.expiry, {status: 5, final_ns: expired.final_ns});
  s.rev++;
  await replay(ctx, s);
  s.returned = await old(alice, 'return_pool_cash', 992n, 1n, pool);
  assert.deepEqual([s.returned.code, s.returned.revision, s.returned.cash_after, s.returned.wallet_after],
    [0, ++s.rev, 0n, 23_994_000n]);
  assert.ok(s.returned.wallet_after >= 22_022_000n);
  await replay(ctx, s);
  await publish(ctx, s);
  await replay(ctx, s);
  assert.equal(await old(alice, 'cancel_released', 7n), 0);
  assert.equal(await as(alice, 'cancel_stage', 42n), 0);
  s.closed = true;
  s.rev++;
  await audit(ctx, current, s);
  await pay(ctx, s);
  // Both decisions must still replay after their original authorizations expire.
  await pic.advanceTime(8_500);
  await pic.tick(10);
  assert.ok(await nowNs(pic) > s.change.deadline_ns);
  await replay(ctx, s);
  return 'Repeated KEEP restored the expiry timer. Bo filled first and Alice rested. Returning 15 ckUSDC left the refusal final. Both clients agreed and one 0.5 ckUSDC payout reconciled across five ledgers.';
}
