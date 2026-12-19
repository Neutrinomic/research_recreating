// R-10. Two replacements with separate parent keys on a full book.
// Only the disposable baseline receives the seven interruptions and readback.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const summary = 'Seven traps preserved both wallets, the locked payout, funded pool, full book, '
  + 'replacement receipts, archive and Rechain tip. After KEEP one refusal and one placement '
  + 'left two archived parents and successor 129. All five ledger histories matched.';
const observer = identity(87), sentinel = 2n ** 64n - 1n;
const lot = 100_000_000n, cash = 15_000_000n, pooled = 25_000_000n, locked = 501_000n;
const first = cash + pooled + locked, second = 200_000_000n;
const hold = 4_004_000n, nextHold = 5_005_000n, otherHeld = 126_126_000n;
const refuse = ['replace_order', 11n, 21n, lot, 20n * lot, 0n];
const place = ['replace_order', 12n, 22n, lot, 5n * lot, 0n];
const orders = [11n, 12n, 21n, 22n];
const rivals = Array.from({length: 126}, (_, i) => BigInt(i + 1));
const user = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const decision = code => ({code, cancelled: true, placed: !code});
const empty = key => ({code: 0, cancelled: false, placed: false, key, rule: 0, old_key: 0n,
  asset: 0, side: 0, amount: 0n, price: 0n, deadline_ns: 0n, revision: 0n, when_ns: 0n});

function receipt(row, command, revision, code) {
  const [, old_key, key, amount, price, deadline_ns] = command;
  const {when_ns} = row;
  assert.ok(when_ns > 0n);
  const expected = {...decision(code), key, rule: 1, old_key, asset: 1, side: 0,
    amount, price, deadline_ns, revision, when_ns};
  assert.deepEqual({...row}, expected);
  return expected;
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

async function snapshot(call, s) {
  const n = s.results.length;
  const revision = s.base + BigInt(n);
  const held = [2n * hold, hold, nextHold][n];
  const a = await call(alice, 'pool_account'), b = await call(bo, 'pool_account');
  assert.deepEqual([a.code, a.revision, a.free, a.held, a.locked, a.cash, a.pools.length],
    [0, revision, cash - held, held, locked, pooled, 1]);
  assert.deepEqual([b.code, b.revision, b.free, b.held, b.locked, b.cash, b.pools.length],
    [0, revision, second - otherHeld, otherHeld, 0n, 0n, 0]);
  assert.deepEqual(a.pools[0], s.pool);
  assert.deepEqual(await call(alice, 'pool_receipt', 902n), s.top);
  assert.deepEqual(await call(alice, 'transfer_status', 903n), s.payout);
  const tickets = await call(alice, 'order_status', orders);
  for (let i = 0; i < 2; i++) {
    const expected = i < n ? {...s.parents[i], status: 3, held: 0n} : s.parents[i];
    assert.deepEqual({...tickets[i].some.order}, expected);
    const key = orders[i + 2];
    assert.deepEqual({...await call(alice, 'replacement_receipt', key)}, s.results[i] ?? empty(key));
    for (const who of [bo, cy]) {
      assert.deepEqual({...await call(who, 'replacement_receipt', key)}, empty(key));
    }
  }
  assert.equal(tickets[2], null);
  if (n === 2) {
    const t = tickets[3].some.order;
    assert.deepEqual([t.id, t.key, t.status, t.held, t.filled, t.amount, t.price, t.deadline_ns],
      [129n, 22n, 1, nextHold, 0n, lot, 5n * lot, 0n]);
  } else assert.equal(tickets[3], null);
  assert.deepEqual(await call(bo, 'order_status', rivals), s.other);
  for (const who of [alice, bo]) assert.deepEqual(await call(who, 'my_fills', 0n, 20), []);
  const archive = await call(alice, 'account_archive', revision, 0n, 0n);
  assert.deepEqual([archive.code, archive.fills, archive.has_more], [0, [], false]);
  assert.deepEqual(archive.orders.map(({order: t}) => [t.id, t.key, t.status, t.held]),
    n === 2 ? [[1n, 11n, 3, 0n], [2n, 12n, 3, 0n]] : []);
  assert.deepEqual(await ledgers(s.peers), s.history);
  return {a, b, tickets, archive};
}

// Only the test principal on the instrumented baseline sees this read. Compare
// the private hash, journal bytes, parent indices and full-return rights too.
async function journal(call, s) {
  const t = await call(observer, 'stage_status', sentinel);
  const n = BigInt(s.results.length), revision = s.base + n;
  assert.deepEqual([t.code, t.sequence, t.ordinal, t.order_id, t.epoch, t.created_ns, t.deadline_ns,
    t.final_ns, t.round, t.dispatch_ns, t.observed_ns, t.amount, t.reserved],
    [200, revision, revision, 128n, n, 0n, 0n, 0n, 128n, 1n, 128n, pooled, 1n]);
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
  const roles = [ctx.sender, canisterId, alice, bo, cy, observer];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [who, amount] of [[alice, first], [bo, second]]) {
    const key = 900n, block = await usd.push(who, amount, key);
    await checkReceipt(usd, block, {from: who, to: canisterId, amount, key});
    assert.equal(await call(who, 'claim_push', 0, amount, key, block), 0);
  }
  const history = await ledgers(peers);
  await pause(admin, pic);
  const start = (Math.floor(await pic.getTime() / 10_000) + 2) * 10_000;
  await pic.setTime(start);
  const expiry = BigInt(start + 600_000) * 1_000_000n;
  assert.equal(await call(alice, 'prepare_withdraw', 0, locked - usd.fee, 903n, expiry), 0);
  const payout = await call(alice, 'transfer_status', 903n);
  assert.deepEqual([payout.status, payout.attempts, payout.amount + payout.fee], [1, 0, locked]);
  const name = 'Protected collateral';
  const pool = await call(alice, 'create_pool', 901n, name, false);
  assert.deepEqual([pool.code, pool.pool_id], [0, 1n]);
  const top = await call(alice, 'fund_pool', 902n, 1n, pooled);
  assert.deepEqual([top.code, top.cash_after, top.wallet_after], [0, pooled, cash]);
  for (const key of [11n, 12n]) {
    assert.equal(await call(alice, 'order', 1, key, 0, lot, 4n * lot, 0, 0n), 0);
  }
  for (let i = 0; i < rivals.length; i += 32) {
    const items = rivals.slice(i, i + 32).map(key => ({
      key, asset: 1, side: 0, amount: lot, price: lot, post_only: false, deadline_ns: 0n,
    }));
    assert.deepEqual([...await call(bo, 'maker_batch', items)], items.map(() => 0));
  }
  const parents = (await call(alice, 'order_status', [11n, 12n])).map(t => ({...t.some.order}));
  assert.deepEqual(parents.map(t => [t.id, t.key, t.held, t.filled, t.status]),
    [[1n, 11n, hold, 0n, 1], [2n, 12n, hold, 0n, 1]]);
  const other = await call(bo, 'order_status', rivals);
  assert.deepEqual(other.map(({some: {order: t}}) => [t.id, t.key, t.status, t.held]),
    rivals.map(key => [key + 2n, key, 1, 1_001_000n]));
  const account = await call(alice, 'pool_account'), base = top.revision + 128n;
  assert.equal(account.revision, base);
  const s = {start, peers, history, payout, pool: account.pools[0], top, parents, other, base, results: []};
  const trap = async (second, name, command) => {
    if (!instrumented) return;
    await pic.setTime(start + second * 1000);
    const before = await snapshot(call, s), tip = await journal(call, s);
    const tag = 'LOCAL_REPLACE_' + name;
    await assert.rejects(call(alice, ...command), new RegExp(tag));
    assert.deepEqual(await journal(call, s), tip, 'journal or indexes changed at ' + tag);
    assert.deepEqual(await snapshot(call, s), before, 'customer state changed at ' + tag);
  };

  await trap(1, 'PLAN', refuse);
  await trap(2, 'REFUSED', refuse);
  await trap(3, 'REJECTED', refuse);
  await trap(4, 'REPLY', refuse);
  await pic.setTime(start + 5000);
  assert.deepEqual({...await call(alice, ...refuse)}, decision(6));
  s.results.push(receipt(await call(alice, 'replacement_receipt', 21n), refuse, base + 1n, 6));
  await trap(6, 'ARCHIVE', place);
  await trap(7, 'SUCCESS', place);
  await trap(8, 'RECORDED', place);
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
  assert.deepEqual({...await call(alice, ...refuse)}, decision(6));
  assert.equal((await call(alice, 'create_pool', 21n, 'Occupied', true)).code, 10);
  assert.deepEqual(await snapshot(call, s), s.before);
  assert.deepEqual({...await call(alice, ...place)}, decision(0));
  s.results.push(receipt(await call(alice, 'replacement_receipt', 22n), place, s.base + 2n, 0));
  const end = await snapshot(call, s);
  for (const [command, code] of [[refuse, 6], [place, 0]]) {
    assert.deepEqual({...await call(alice, ...command)}, decision(code));
    const changed = command.slice();
    changed[3] = 2n * lot;
    assert.deepEqual({...await call(alice, ...changed)}, {code: 10, cancelled: false, placed: false});
  }
  assert.deepEqual(await snapshot(call, s), end);
  for (const p of s.peers) {
    const r = await admin('reserve_status', p.asset), total = p.asset === 0 ? first + second : 0n;
    assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities,
      r.floor, r.fees, r.locked, r.unresolved], [true, true, false, s.base + 2n, total, total, total,
      0n, p.asset === 0 ? locked : 0n, 0]);
  }
  assert.deepEqual(await ledgers(s.peers), s.history);
  return {refused: s.results[0].code, successor: Number(end.tickets[3].some.order.id),
    archived: end.archive.orders.length, receipts: s.results.length,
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
