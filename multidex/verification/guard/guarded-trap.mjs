// D-06. The rollback harness copies this standalone scenario to the
// disposable verification directory. Leave the v13 control untouched.
// With all 128 slots occupied, a new limit at the mark can park after
// cancellation. One tick above 100 times the mark must refuse before funding.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const summary = 'Seven traps preserved both wallets, the locked payout, funded pool, full queue, '
  + 'price evidence and Rechain tip. After KEEP one placement and one price refusal '
  + 'left 127 staged limits and successor 129. All five ledger histories matched.';
const observer = identity(87), sentinel = 2n ** 64n - 1n;
const lot = 100_000_000n, cash = 15_000_000n, pooled = 25_000_000n, locked = 501_000n;
const mark = 5n * lot, tooHigh = 100n * mark + 1n;
const first = cash + pooled + locked, second = 200_000_000n;
const hold = 4_004_000n, nextHold = 5_005_000n, otherHeld = 126_126_000n;
const rivals = Array.from({length: 126}, (_, i) => BigInt(226 - i));
const user = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const empty = (key, code = 0) => ({code, cancelled: false, parked: false, key, rule: 0,
  old_key: 0n, parent_id: 0n, waiting: false, asset: 0, side: 0, amount: 0n,
  price: 0n, epoch: 0n, deadline_ns: 0n, extended: false, sequence: 0n, revision: 0n, when_ns: 0n});

function receipt(row, command, revision, code) {
  const [, old_key, parent_id, waiting, key, asset, side, amount, price, epoch, deadline_ns, extended] = command;
  const {when_ns} = row;
  assert.ok(when_ns > 0n && when_ns < deadline_ns);
  const expected = {code, cancelled: true, parked: !code, key, rule: 2, old_key, parent_id, waiting,
    asset, side, amount, price, epoch, deadline_ns, extended, sequence: code ? 0n : 129n, revision, when_ns};
  assert.deepEqual({...row}, expected);
  return expected;
}

// Derive the observation clock from the five accepted reports. Do not use
// the stored replacement to determine the publication it should have seen.
async function publish(admin, call, reporters) {
  assert.equal(await admin('configure_prices', 1n, reporters.map(p => p.toUint8Array())), 0);
  for (let asset = 1; asset <= 4; ++asset) {
    assert.equal(await admin('begin_prices', asset, 1n, 1n), 0);
    for (let i = 0; i < 5; ++i) {
      assert.equal(await call(reporters[i], 'report_price', asset, 1n, 1n, i, mark), 0);
    }
    const m = await call(alice, 'market_mark', asset);
    assert.deepEqual([m.code, m.epoch, m.published, m.price, m.source, m.active], [0, 1n, 1n, mark, 1, []]);
  }
  const sample = await call(alice, 'price_sample', 1, 1n, 1n);
  assert.deepEqual([sample.code, sample.outcome, sample.decision_mask], [0, 1, 31]);
  const observed_ns = sample.arrivals.slice(0, 5).reduce((a, b) => a < b ? a : b);
  const applied_ns = sample.closed_ns;
  assert.ok(observed_ns > 0n && observed_ns <= applied_ns);
  assert.equal(await admin('enable_test_price_guard', 1n), 0);
  return {rule: 2, asset: 1, side: 0, epoch: 1n, round: 1n, mark, touch: 0n,
    observed_ns, applied_ns, source: 1, conversion: 1};
}

async function review(call, publication, price, code) {
  const quote = await call(alice, 'price_guard', 1, 0, price);
  const {now_ns, ...fields} = quote;
  assert.deepEqual(fields, {...publication, price, code});
  assert.ok(now_ns >= publication.applied_ns && now_ns - publication.observed_ns <= 180_000_000_000n);
  return [quote.round, quote.mark, quote.touch];
}

function absent(saved) {
  // An empty result must reveal no private limit or decision evidence.
  assert.deepEqual([saved.rule, saved.asset, saved.side, saved.price, saved.epoch, saved.round,
    saved.mark, saved.touch, saved.observed_ns, saved.applied_ns, saved.source, saved.conversion],
    [0, 0, 0, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0, 0]);
}

async function ledgers(peers) {
  const history = [];
  for (const p of peers) {
    const a = await p.balance(alice), b = await p.balance(bo);
    const reserve = await p.reserve(), supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, p.asset === 0 ? first + second : 0n);
    assert.equal(supply, a + b + reserve);
    history.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return history;
}

async function stages(call, who, revision, count) {
  const rows = [];
  let before = 0n;
  do {
    const page = await call(who, 'stage_page', before, 32);
    const remaining = Math.max(0, count - rows.length - 32);
    before = remaining ? BigInt(remaining + 1) : 0n;
    assert.deepEqual([page.code, page.revision, page.next, page.rows.length],
      [0, revision, before, Math.min(32, count - rows.length)]);
    rows.push(...page.rows.map(row => ({...row})));
  } while (before);
  return rows.reverse();
}

async function snapshot(call, s) {
  const n = s.results.length;
  const revision = s.base + BigInt(n);
  const held = [2n * hold, hold + nextHold, nextHold][n];
  const a = await call(alice, 'pool_account'), b = await call(bo, 'pool_account');
  assert.deepEqual([a.code, a.revision, a.free, a.held, a.locked, a.cash, a.pools.length],
    [0, revision, cash - held, held, locked, pooled, 1]);
  assert.deepEqual([b.code, b.revision, b.free, b.held, b.locked, b.cash, b.pools.length],
    [0, revision, second - otherHeld, otherHeld, 0n, 0n, 0]);
  assert.deepEqual(a.pools[0], s.pool);
  assert.deepEqual(await call(alice, 'pool_receipt', 902n), s.top);
  assert.deepEqual(await call(alice, 'transfer_status', 903n), s.payout);
  const rows = await stages(call, alice, revision, n ? 3 : 2), evidence = [];
  for (const [i, parent] of s.parents.entries()) {
    const outcome = s.results[i];
    const expected = outcome ? {...parent, status: 20, final_ns: outcome.when_ns} : parent;
    assert.deepEqual(rows[i], expected);
    assert.deepEqual({...await call(alice, 'stage_status', parent.key)}, expected);
    const key = BigInt(i + 21);
    assert.deepEqual({...await call(alice, 'stage_replacement', key)}, outcome ?? empty(key));
    const saved = await call(alice, 'guard_evidence', key);
    if (outcome) {
      assert.deepEqual({...saved}, {...s.publication, code: outcome.code, price: outcome.price,
        now_ns: outcome.when_ns});
      evidence.push(saved);
    } else absent(saved);
    for (const who of [bo, cy]) {
      assert.deepEqual({...await call(who, 'stage_replacement', key)}, empty(key));
      absent(await call(who, 'guard_evidence', key));
    }
  }
  const successor = await call(alice, 'stage_status', 21n);
  if (n) {
    const expected = {...s.parents[0], key: 21n, sequence: 129n, ordinal: 3n,
      price: 5n * lot, reserved: nextHold, created_ns: s.results[0].when_ns};
    assert.deepEqual(rows[2], expected);
    assert.deepEqual({...successor}, expected);
  } else assert.equal(successor.code, 8);
  assert.equal((await call(alice, 'stage_status', 22n)).code, 8);
  const other = await stages(call, bo, revision, rivals.length);
  assert.deepEqual(other, s.other);
  const queue = [...rows, ...other].filter(r => r.status === 17)
    .sort((x, y) => Number(x.sequence - y.sequence));
  // Reverse-sorted rival keys must retain FIFO order. Cancellation never
  // lends a predecessor's position to its successor.
  assert.deepEqual(queue.map(r => [r.sequence, r.key]), [
    ...s.parents.slice(n).map(p => [p.sequence, p.key]),
    ...rivals.map((key, i) => [BigInt(i + 3), key]),
    ...(n ? [[129n, 21n]] : []),
  ]);
  assert.equal(queue.length, n === 2 ? 127 : 128);
  const book = await call(alice, 'book', 1);
  assert.deepEqual([book.orders, book.bids, book.asks, book.fills], [[], [], [], []]);
  for (const who of [alice, bo]) assert.deepEqual(await call(who, 'my_fills', 0n, 20), []);
  assert.deepEqual(await ledgers(s.peers), s.history);
  return {a, b, rows, queue, evidence};
}

// Query only present on the instrumented baseline. Include both halves of
// the raw journal tip, byte count and full live-prefix order check.
async function journal(call, s) {
  const t = await call(observer, 'stage_status', sentinel);
  const n = BigInt(s.results.length), revision = s.base + n;
  assert.deepEqual([t.code, t.sequence, t.ordinal, t.order_id, t.epoch, t.created_ns, t.deadline_ns,
    t.final_ns, t.round, t.dispatch_ns, t.observed_ns, t.amount, t.reserved],
    [200, revision, revision, 128n + n, n, 128n + n, 128n + n, n, 128n, 128n, 128n, pooled, 1n]);
  assert.ok(t.key > 0n && (t.gross !== 0n || t.fee !== 0n));
  return t;
}

async function pause(admin, pic) {
  let stop = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && stop.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    stop = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
}

async function setup(ctx, instrumented) {
  const {pic, canisterId, baseline} = ctx;
  const call = user(ctx, baseline), admin = (...args) => ctx.call(baseline, ...args);
  const peers = await installLedgers(ctx), usd = peers[0];
  const reporters = Array.from({length: 9}, (_, i) => identity(i + 40));
  const roles = [ctx.sender, canisterId, alice, bo, cy, observer, ...reporters];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  const publication = await publish(admin, call, reporters);
  for (const [who, amount] of [[alice, first], [bo, second]]) {
    const key = 900n, block = await usd.push(who, amount, key);
    await checkReceipt(usd, block, {from: who, to: canisterId, amount, key});
    assert.equal(await call(who, 'claim_push', 0, amount, key, block), 0);
  }
  const history = await ledgers(peers);
  await pause(admin, pic);
  // Publication precedes all stages, so it cannot release a parent.
  // The 15-second deadline is unchanged across KEEP.
  const start = (Math.floor(await pic.getTime() / 10_000) + 2) * 10_000;
  await pic.setTime(start - 3000);
  const expiry = BigInt(start + 600_000) * 1_000_000n;
  const deadline = BigInt(start + 12_000) * 1_000_000n;
  assert.equal(await call(alice, 'prepare_withdraw', 0, locked - usd.fee, 903n, expiry), 0);
  const payout = await call(alice, 'transfer_status', 903n);
  assert.deepEqual([payout.status, payout.attempts, payout.amount + payout.fee], [1, 0, locked]);
  const pool = await call(alice, 'create_pool', 901n, 'Protected collateral', false);
  assert.deepEqual([pool.code, pool.pool_id], [0, 1n]);
  const top = await call(alice, 'fund_pool', 902n, 1n, pooled);
  assert.deepEqual([top.code, top.cash_after, top.wallet_after], [0, pooled, cash]);
  for (const key of [11n, 12n]) {
    assert.equal(await call(alice, 'stage_limit', 1, key, 0, lot, 4n * lot, 1n, deadline), 0);
  }
  for (const key of rivals) {
    assert.equal(await call(bo, 'stage_limit', 1, key, 0, lot, lot, 1n, deadline), 0);
  }
  const base = top.revision + 128n;
  const parents = await stages(call, alice, base, 2), other = await stages(call, bo, base, rivals.length);
  assert.deepEqual(parents.map(t => [t.sequence, t.ordinal, t.key, t.reserved, t.status]),
    [[1n, 1n, 11n, hold, 17], [2n, 2n, 12n, hold, 17]]);
  assert.deepEqual(other.map(t => [t.sequence, t.ordinal, t.key, t.reserved, t.status]),
    rivals.map((key, i) => [BigInt(i + 3), BigInt(i + 1), key, 1_001_000n, 17]));
  const place = ['replace_with_stage_guarded', 11n, 1n, true, 21n, 1, 0, lot, mark, 1n,
    deadline, false, ...await review(call, publication, mark, 0)];
  const refuse = ['replace_with_stage_guarded', 12n, 2n, true, 22n, 1, 0, lot, tooHigh, 1n,
    deadline, false, ...await review(call, publication, tooHigh, 24)];
  const account = await call(alice, 'pool_account');
  const s = {start, peers, history, payout, pool: account.pools[0], top, parents, other, base,
    publication, place, refuse, results: []};
  const trap = async (second, name, command) => {
    if (!instrumented) return;
    await pic.setTime(start + second * 1000);
    const before = await snapshot(call, s), tip = await journal(call, s);
    const tag = 'LOCAL_GUARDED_' + name;
    await assert.rejects(call(alice, ...command), new RegExp(tag));
    assert.deepEqual(await journal(call, s), tip, 'journal or indexes changed at ' + tag);
    assert.deepEqual(await snapshot(call, s), before, 'customer state changed at ' + tag);
  };

  await snapshot(call, s);
  await trap(1, 'PLAN', place);
  await trap(2, 'COMPACT', place);
  await trap(3, 'PARKED', place);
  await trap(4, 'RECORDED', place);
  await pic.setTime(start + 5000);
  const original = await snapshot(call, s);
  const differentTouch = place.with(-1, mark);
  assert.deepEqual({...await call(alice, ...differentTouch)}, empty(21n, 23));
  assert.deepEqual({...await call(alice, 'replace_with_stage', ...place.slice(1, 12))}, empty(21n, 23));
  assert.deepEqual(await snapshot(call, s), original);
  s.results.push(receipt(await call(alice, ...place), place, base + 1n, 0));
  await trap(6, 'REFUSED', refuse);
  await trap(7, 'REJECTED', refuse);
  await trap(8, 'REPLY', refuse);
  s.before = await snapshot(call, s);
  await pause(admin, pic);
  return s;
}

export const seed = ctx => setup(ctx, true);

async function recover(ctx, image, s) {
  const call = user(ctx, image), admin = (...args) => ctx.call(image, ...args);
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  await ctx.pic.setTime(s.start + 9000);
  assert.deepEqual(await snapshot(call, s), s.before);
  assert.deepEqual({...await call(alice, ...s.place)}, s.results[0]);
  assert.deepEqual(await snapshot(call, s), s.before);
  s.results.push(receipt(await call(alice, ...s.refuse), s.refuse, s.base + 2n, 24));
  const end = await snapshot(call, s);
  for (const [i, command] of [s.place, s.refuse].entries()) {
    assert.deepEqual({...await call(alice, ...command)}, s.results[i]);
    for (const index of [7, 9, 12, 13, 14]) {
      const changed = command.with(index, command[index] + 1n);
      assert.deepEqual({...await call(alice, ...changed)}, empty(command[4], 10));
    }
    assert.deepEqual({...await call(alice, 'replace_with_stage', ...command.slice(1, 12))}, empty(command[4], 10));
    assert.equal(await call(alice, 'stage_limit', 1, command[4], 0, ...command.slice(7, 11)), 10);
  }
  assert.deepEqual(await snapshot(call, s), end);
  for (const p of s.peers) {
    const r = await admin('reserve_status', p.asset), total = p.asset === 0 ? first + second : 0n;
    assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities,
      r.floor, r.fees, r.locked, r.unresolved], [true, true, false, s.base + 2n, total, total, total,
      0n, p.asset === 0 ? locked : 0n, 0]);
  }
  assert.deepEqual(await ledgers(s.peers), s.history);
  return {refused: s.results[1].code, successor: Number(end.queue.at(-1).sequence),
    waiting: end.queue.length, receipts: s.results.length, evidence: end.evidence.length,
    held: Number(end.a.held), locked: Number(end.a.locked), pooled: Number(end.a.cash),
    free: Number(end.a.free), otherHeld: Number(end.b.held), commits: Number(end.a.revision - s.base),
    ledgers: s.peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx, false))));
}
