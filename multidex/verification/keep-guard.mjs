// Populate v13 through its original generated client. Rehearse a changed
// KEEP, activate the local test profile, and KEEP that populated owner again.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, lot = 100_000_000n, second = 1_000_000_000n;
const cash = 250_501_000n, pool = 15_000_000n, lock = 501_000n, payout = 910n;
const sources = [40, 60].map(start => Array.from({length: 9}, (_, i) => identity(start + i)));
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const blocks = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const revision = async as => (await as(alice, 'account_snapshot')).revision;
const order = (key, price, side = BUY) => ['order', BTC, key, side, lot, price * lot, 0, 0n];
const immediate = (old_key, key, price) => ({
  old_key, key, asset: BTC, side: BUY, amount: lot, price: price * lot, deadline_ns: 0n,
});
const stage = (old_key, key, price, parent_id, waiting, deadline_ns) => ({
  ...immediate(old_key, key, price), parent_id, waiting, epoch: 1n, deadline_ns, extended: true,
});

function request(r, quote) {
  const {old_key, key, asset, side, amount, price, deadline_ns, parent_id, waiting, epoch, extended} = r;
  if (parent_id) {
    const args = [old_key, parent_id, waiting, key, asset, side, amount, price, epoch, deadline_ns, extended];
    return quote
      ? ['replace_with_stage_guarded', ...args, quote.round, quote.mark, quote.touch]
      : ['replace_with_stage', ...args];
  }
  return quote
    ? ['replace_guarded', old_key, key, asset, side, amount, price, deadline_ns,
        quote.epoch, quote.round, quote.mark, quote.touch]
    : ['replace_order', old_key, key, amount, price, deadline_ns];
}

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([p.paused, p.pending_call_callbacks, p.pending_timer_callbacks], [true, 0n, 0]);
}

async function rotate(ctx, image, epoch) {
  const ids = sources[Number(epoch - 1n)].map(p => p.toUint8Array());
  assert.equal(await ctx.call(image, 'configure_prices', epoch, ids), 0);
}

async function publish(ctx, image, epoch, asset, price) {
  const as = client(ctx, image), reporters = sources[Number(epoch - 1n)];
  assert.equal(await ctx.call(image, 'begin_prices', asset, epoch, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await as(reporters[i], 'report_price', asset, epoch, 1n, i, price * lot), 0);
  }
  const m = await as(bo, 'market_mark', asset);
  assert.deepEqual([m.epoch, m.source, m.published, m.price], [epoch, 1, 1n, price * lot]);
  assert.ok(m.dispatch_ns <= m.observed_ns && m.observed_ns <= m.applied_ns && m.applied_ns <= m.now_ns);
  return m;
}

// Independently account for the original reserves, the protected payout and
// the sole possible trade. Read both generations of DTOs before any recovery.
async function observe(ctx, image, s) {
  const held = s.enabled
    ? (s.closed ? 0n : 98_098_000n) + (s.reset ? 0n : 95_095_000n)
    : (10n + 8n + 7n) * 1_001_000n;
  const locked = s.paid ? 0n : lock;
  const free = cash - lock - pool - held - (s.filled ? 105_105_000n : 0n);
  const accounts = [
    [alice, free, held, locked, s.filled ? lot : 0n, 0n],
    [bo, s.filled ? 104_947_500n : 0n, 0n, 0n, 0n, s.filled ? 0n : lot],
  ];
  for (const codec of new Set([ctx.baseline, image])) {
    const as = client(ctx, codec);
    for (const [who, usd, reserved, pending, btc, offered] of accounts) {
      const a = await as(who, 'account_snapshot');
      assert.equal(a.revision, s.rev);
      assert.deepEqual(a.wallet.wallet.assets.map(u => [u.free, u.held, u.locked]),
        [[usd, reserved, pending], [btc, offered, 0n], ...Array(3).fill([0n, 0n, 0n])]);
      const fills = await as(who, 'my_fills', 0n, 10);
      assert.deepEqual(fills.map(({fill: f}) => [f.id, f.key, f.amount, f.price, f.fee, f.maker]),
        s.filled ? [[1n, who === alice ? 30n : 50n, lot, 105n * lot, who === alice ? 105_000n : 52_500n,
          who === bo]] : []);
    }
    const p = await as(alice, 'pool_account');
    assert.deepEqual([p.code, p.revision, p.cash, p.free, p.held, p.locked],
      [0, s.rev, pool, free, held, locked]);
    assert.deepEqual(await as(alice, 'pool_receipt', 991n), s.funded);
    assert.deepEqual(await as(alice, 'transfer_status', payout), s.paid ?? s.pending);
    const orders = await as(alice, 'order_status', [11n, 12n, 13n, 15n, 16n, 17n, 18n, 21n, 22n, 23n, 24n, 30n]);
    const original = s.enabled ? 3 : 1;
    assert.deepEqual(orders.map(r => r?.some.order.status ?? null),
      [3, original, 3, 3, null, original, s.enabled ? 3 : null, s.enabled ? (s.closed ? 3 : 1) : null,
        null, null, null, s.filled ? 2 : null]);
    const page = await as(alice, 'stage_page', 0n, 32);
    assert.deepEqual([page.code, page.revision, page.next, page.rows.map(r => ({...r}))],
      [0, s.rev, 0n, s.stages]);
    for (const {query, receipt, evidence} of s.decisions) {
      assert.deepEqual({...await as(alice, query, receipt.key)}, receipt);
      assert.equal((await as(bo, query, receipt.key)).rule, 0);
      if (codec.wire.guard_evidence) {
        const q = await as(alice, 'guard_evidence', receipt.key);
        if (evidence) assert.deepEqual({...q}, evidence);
        else assert.equal(q.rule, 0);
        assert.equal((await as(bo, 'guard_evidence', receipt.key)).rule, 0);
      }
    }
  }
}

async function audit(ctx, image, s) {
  await observe(ctx, image, s);
  for (const l of s.ledgers) {
    const total = [cash - (s.paid ? lock : 0n), lot, 0n, 0n, 0n][l.asset];
    const fees = l.asset === USD && s.filled ? 157_500n : 0n;
    const r = await ctx.call(image, 'reserve_status', l.asset);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.floor, r.fees, r.locked, r.unresolved],
      [s.rev, true, true, false, total, total, total, fees, l.asset === USD && !s.paid ? lock : 0n, 0]);
    assert.equal(await l.reserve(), total);
    assert.equal(await l.actor.icrc1_total_supply(), total + await l.balance(alice) + await l.balance(bo));
  }
  assert.deepEqual(await blocks(s.ledgers), s.blocks);
}

// Assert exactly one journal increment even when only cancellation succeeds.
// The evidence query retains the original admission time, never the retry time.
async function commit(as, s, terms, code, sequence, guarded = false) {
  const {key, price} = terms, staged = Boolean(terms.parent_id);
  const query = staged ? 'stage_replacement' : 'replacement_receipt';
  let evidence;
  if (guarded) {
    const q = await as(alice, 'price_guard', BTC, BUY, price);
    evidence = {code, rule: 2, asset: BTC, side: BUY, price, epoch: 1n, round: 1n, mark: 100n * lot,
      touch: 105n * lot, observed_ns: s.mark.observed_ns, applied_ns: s.mark.applied_ns,
      source: 1, now_ns: q.now_ns, conversion: 1};
    assert.deepEqual({...q}, evidence);
  }
  const result = await as(alice, ...request(terms, evidence));
  const r = await as(alice, query, key);
  const outcome = staged ? {parked: !code, sequence} : {placed: !code};
  const receipt = {...terms, code, rule: guarded ? 2 : 1, cancelled: true, ...outcome,
    revision: ++s.rev, when_ns: r.when_ns};
  assert.deepEqual({...r}, receipt);
  assert.deepEqual({...result}, staged ? receipt : {code, cancelled: true, placed: !code});
  if (guarded) {
    assert.ok(r.when_ns >= evidence.now_ns);
    evidence.now_ns = r.when_ns;
    assert.deepEqual({...await as(alice, 'guard_evidence', key)}, evidence);
  }
  if (staged && !code) {
    const row = {...await as(alice, 'stage_status', key)};
    assert.deepEqual([row.status, row.key, row.created_ns, row.sequence, row.price, row.reserved],
      [49, key, r.when_ns, sequence, price, price / lot * 1_001_000n]);
    s.stages.unshift(row);
  }
  s.decisions.push({query, receipt, evidence, result: {...result}});
  return receipt;
}

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx, as = client(ctx, baseline);
  assert.equal(baseline.wasmSha256, 'c0cac23f5c4fffd94ddbc406cd402f66f9527b76616b3fec712500217fb43977');
  assert.ok(baseline.wire.replace_with_stage && !baseline.wire.price_guard);
  const roles = [alice, bo, ctx.sender, canisterId, ...sources.flat()];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const ledgers = await installLedgers(ctx);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  await rotate(ctx, baseline, 1n);
  const mark = await publish(ctx, baseline, 1n, BTC, 100n);
  await publish(ctx, baseline, 1n, 2, 20n);
  await publish(ctx, baseline, 1n, 3, 3n);
  // The fourth mark is intentionally absent at the migration boundary.
  for (const [from, asset, amount] of [[alice, USD, cash], [bo, BTC, lot]]) {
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
  assert.equal(await as(bo, ...order(50n, 105n, SELL)), 0);
  assert.equal(await as(alice, ...order(11n, 9n)), 0);
  const s = {ledgers, pending, funded, mark, blocks: await blocks(ledgers), decisions: [], stages: [],
    rev: await revision(as)};
  await commit(as, s, immediate(11n, 12n, 10n), 0);
  assert.equal(await as(alice, ...order(13n, 7n)), 0);
  s.rev++;
  const cut = await nowNs(pic) + 50n * second;
  await commit(as, s, stage(13n, 14n, 8n, 4n, false, cut), 0, 1n);
  assert.equal(await as(alice, ...order(15n, 2n)), 0);
  s.rev++;
  await commit(as, s, immediate(15n, 16n, 255n), 6);
  assert.equal(await as(alice, ...order(17n, 7n)), 0);
  s.rev++;
  await audit(ctx, baseline, s);
  await drain(ctx, baseline);
  return s;
}

async function unchanged(as, terms, evidence, code) {
  const r = await as(alice, ...request(terms, evidence));
  assert.deepEqual([r.code, r.cancelled, terms.parent_id ? r.parked : r.placed], [code, false, false]);
}

async function replay(ctx, s) {
  const {baseline, current} = ctx, as = client(ctx, current);
  for (const {receipt, evidence, result} of s.decisions) {
    // Both clients retain the legacy contract. A rule-1 update cannot
    // resolve or reinterpret a rule-2 key, even with matching order terms.
    for (const codec of [baseline, current]) {
      const call = client(ctx, codec);
      if (evidence) {
        await unchanged(call, receipt, null, 10);
      } else {
        assert.deepEqual({...await call(alice, ...request(receipt))}, result);
        await unchanged(call, {...receipt, price: receipt.price + 1n}, null, 10);
      }
    }
    if (evidence) {
      assert.deepEqual({...await as(alice, ...request(receipt, evidence))}, result);
      for (const field of ['round', 'mark', 'touch']) {
        await unchanged(as, receipt, {...evidence, [field]: evidence[field] + 1n}, 10);
      }
      if (receipt.parent_id) await unchanged(as, {...receipt, epoch: 2n}, evidence, 10);
      else await unchanged(as, receipt, {...evidence, epoch: 2n}, 10);
    } else {
      await unchanged(as, receipt, {epoch: 1n, round: 1n, mark: 100n * lot, touch: 105n * lot}, 10);
    }
  }
  assert.equal(await revision(as), s.rev);
  await observe(ctx, current, s);
}

async function enable(ctx, s) {
  const {current, baseline, pic} = ctx, as = client(ctx, current), old = client(ctx, baseline);
  const status = () => as(alice, 'price_guard', BTC, BUY, 106n * lot);
  assert.equal((await status()).rule, 0);
  assert.equal(await ctx.call(current, 'enable_test_price_guard', 1n), 22);
  assert.equal((await status()).rule, 0);
  await publish(ctx, current, 1n, 4, 25n);
  assert.equal(await as(alice, 'enable_test_price_guard', 1n), 1);
  assert.equal(await ctx.call(current, 'enable_test_price_guard', 2n), 22);
  assert.equal((await status()).rule, 0);
  assert.equal(await revision(as), s.rev);
  assert.equal(await ctx.call(current, 'enable_test_price_guard', 1n), 0);
  assert.equal(await ctx.call(current, 'enable_test_price_guard', 1n), 0);
  assert.equal(await revision(as), ++s.rev);
  assert.equal((await status()).code, 26);
  await replay(ctx, s);
  await pic.advanceTime(3_200);
  const deadline = await nowNs(pic) + 50n * second;
  const first = immediate(12n, 21n, 98n);
  const refusal = stage(14n, 22n, 106n, 1n, true, deadline);
  const waiting = stage(17n, 23n, 95n, 6n, false, deadline);
  // The same old-client keys and terms cannot cancel either parent anew.
  await unchanged(old, first, null, 23);
  await unchanged(old, refusal, null, 23);
  assert.equal(await old(alice, ...order(30n, 106n)), 26);
  await observe(ctx, current, s);
  await commit(as, s, first, 0, null, true);
  const r = await commit(as, s, refusal, 26, 0n, true);
  Object.assign(s.stages[0], {status: 52, final_ns: r.when_ns});
  await commit(as, s, waiting, 0, 2n, true);
  // The repeated KEEP must validate an ordinary active-profile journal
  // entry sent through the old client as well as both replacement shapes.
  assert.equal(await old(alice, ...order(18n, 6n)), 0);
  s.rev++;
  // This amount would also exceed the wallet. Price takes precedence.
  await commit(as, s, immediate(18n, 24n, 10_001n), 24, null, true);
  s.enabled = true;
  await replay(ctx, s);
  await audit(ctx, current, s);
}

async function rotateAndFill(ctx, s) {
  const {baseline, current, pic} = ctx, old = client(ctx, baseline), as = client(ctx, current);
  const quote = () => as(alice, 'price_guard', BTC, BUY, 120n * lot);
  const before = await quote();
  assert.deepEqual([before.rule, before.code, before.epoch, before.touch], [2, 26, 1n, 105n * lot]);
  // The rule and receipts must already have survived before reactivation,
  // a price update or any other command could change the venue.
  await replay(ctx, s);
  assert.equal(await old(alice, ...order(30n, 120n)), 26);
  await unchanged(old, immediate(21n, 31n, 95n), null, 23);
  await rotate(ctx, baseline, 2n);
  await pic.tick(20);
  const reset = await old(alice, 'stage_status', 23n);
  assert.ok(reset.final_ns >= s.stages[0].created_ns && reset.final_ns < reset.deadline_ns);
  Object.assign(s.stages[0], {status: 56, final_ns: reset.final_ns});
  s.reset = true;
  s.rev++;
  const empty = await quote();
  assert.deepEqual([empty.rule, empty.code, empty.conversion], [2, 22, 1]);
  assert.equal(await old(alice, ...order(30n, 120n)), 22);
  await unchanged(as, immediate(21n, 31n, 95n), before, 22);
  await replay(ctx, s);
  await audit(ctx, current, s);
  const refreshed = await publish(ctx, current, 2n, BTC, 120n);
  const fresh = await quote();
  assert.deepEqual([fresh.rule, fresh.code, fresh.epoch, fresh.round, fresh.mark, fresh.touch],
    [2, 0, 2n, 1n, refreshed.price, 105n * lot]);
  // The round ID is reused in epoch 2. Neither an old review nor an
  // unguarded replacement may cancel the current bid.
  await unchanged(as, immediate(21n, 31n, 95n), {...fresh, epoch: 1n}, 23);
  await unchanged(old, immediate(21n, 31n, 95n), null, 23);
  await observe(ctx, current, s);
  // The check is on the incoming limit. The older 105 ask executes at
  // its own price despite the new mark of 120. Record exact fees for both.
  assert.equal(await old(alice, ...order(30n, 120n)), 0);
  s.rev++;
  s.filled = true;
  await replay(ctx, s);
  await audit(ctx, current, s);
}

async function staleExit(ctx, s) {
  const {baseline, current, pic, canisterId} = ctx, usd = s.ledgers[USD];
  const old = client(ctx, baseline), as = client(ctx, current);
  await pic.advanceTime(181_000);
  await pic.tick(10);
  const q = await as(alice, 'price_guard', BTC, BUY, 120n * lot);
  assert.deepEqual([q.rule, q.code, q.conversion], [2, 22, 1]);
  assert.equal(await old(alice, ...order(30n, 120n)), 0);
  assert.equal(await old(alice, ...order(31n, 120n)), 22);
  assert.equal(await old(alice, 'cancel', 21n), 0);
  s.rev++;
  s.closed = true;
  await replay(ctx, s);
  const before = await usd.balance(alice);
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
  await replay(ctx, s);
  await audit(ctx, current, s);
}

export async function verify(ctx) {
  const {current, previous, step, state: s} = ctx;
  assert.ok(current.wire.replace_guarded && current.wire.replace_with_stage_guarded && current.wire.guard_evidence);
  await observe(ctx, current, s);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    await enable(ctx, s);
    await drain(ctx, current);
    return 'Changed KEEP preserved three legacy decisions. Four fresh marks enabled the guard once. Two guarded successors and two price refusals retained their evidence.';
  }
  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  await rotateAndFill(ctx, s);
  await staleExit(ctx, s);
  return 'Repeated KEEP preserved the guard. Publisher rotation refunded one waiting hold. Both clients replayed decisions. Five ledgers reconciled a fresh-price fill and a payout during stale pricing.';
}
