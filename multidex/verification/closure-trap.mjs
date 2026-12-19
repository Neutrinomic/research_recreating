// D-06. The same key belongs to Bo's live bid and Alice's lost placement.
// Only the disposable baseline receives the five named interruptions.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const summary = 'Five traps preserved both wallets, the withdrawal lock, all 128 orders, the lease and '
  + 'Rechain tip. After KEEP one closure consumed no order ID. The next bid received ID 257. '
  + 'All five ledger histories matched.';
const sites = ['LIVE', 'DRAFT', 'APPLY', 'LISTENER', 'REPLY'];
const observer = identity(86), sentinel = 2n ** 64n - 1n;
const BTC = 1, USD = 0, KEY = 135n, NEXT = 136n, PAYOUT = 910n;
const LOT = 100_000_000n, PRICE = 1_000_000_000n, LOCK = 1_000_000n;
const HOLD = 10_010_000n, CASH = 2_000_000_000n;
const terms = key => [BTC, key, 0, LOT, PRICE, 0, 0n];
const as = (ctx, image) => (who, ...cmd) => ctx.callAs(who, image, ...cmd);

function withoutClock({now_ns, ...fields}) {
  assert.ok(now_ns > 0n);
  return fields;
}

async function ledgerState(peers) {
  const rows = [];
  for (const p of peers) {
    const a = await p.balance(alice), b = await p.balance(bo), reserve = await p.reserve();
    const supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, p.asset === USD ? 2n * CASH : 0n);
    assert.equal(supply, a + b + reserve);
    rows.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return rows;
}

async function account(call, who, live) {
  const head = await call(who, 'account_snapshot');
  const {now, ...wallet} = head.wallet.wallet;
  assert.ok(now > 0n && wallet.member && !wallet.paused);
  assert.deepEqual([...head.owner], [...who.toUint8Array()]);
  const held = BigInt(live) * HOLD, lock = who === alice ? LOCK : 0n;
  assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), [
    [CASH - held - lock, held, lock], ...Array.from({length: 4}, () => [0n, 0n, 0n]),
  ]);
  assert.ok(head.markets.every(m => !m.fills.length && (m.asset === BTC || !m.orders.length)));
  const orders = head.markets[0].orders;
  assert.equal(orders.filter(o => o.status === 1).length, live);
  const lease = withoutClock(await call(who, 'maker_state'));
  assert.ok(now < (who === alice ? lease.cutoff_ns : 2n ** 64n));
  return {revision: head.revision, wallet, orders, lease};
}

function checkReceiptTerms(r, key, state, revision, order) {
  assert.deepEqual([r.asset, r.key, r.side, r.amount, r.price, r.kind, r.deadline_ns], terms(key));
  assert.deepEqual([r.code, r.state, r.revision, r.order?.some ?? null], [0, state, revision, order]);
}

async function snapshot(call, peers, phase, sealRevision = 0n) {
  const placed = phase === 'placed', vacated = placed || phase === 'room';
  const a = await account(call, alice, placed ? 1 : 0), b = await account(call, bo, vacated ? 127 : 128);
  const revision = a.revision;
  assert.equal(revision, b.revision);
  assert.deepEqual([a.lease.generation, a.lease.seconds, a.lease.fired_ns, a.lease.through, b.lease.through],
    [1n, 60, 0n, placed ? 257n : 256n, placed ? 257n : 256n]);
  const payout = await call(alice, 'transfer_status', PAYOUT);
  assert.deepEqual([payout.kind, payout.status, payout.attempts, payout.amount + payout.fee], [2, 1, 0, LOCK]);
  const keys = Array.from({length: 128}, (_, i) => BigInt(i + 129));
  const all = (await call(bo, 'order_status', keys)).map(row => row.some.order);
  const check = (o, id, key, live) => {
    assert.deepEqual([o.id, o.key, o.side, o.status, o.kind, o.amount, o.price, o.held, o.remaining,
      o.filled, o.fee, o.gross, o.route_peer, o.deadline_ns],
      [id, key, 0, live ? 1 : 3, 0, LOT, PRICE, live ? HOLD : 0n, LOT, 0n, 0n, 0n, 0n, 0n]);
  };
  all.forEach((o, i) => check(o, keys[i], keys[i], !vacated || i > 0));
  assert.deepEqual(b.orders, placed ? all.slice(1) : all);
  const [missing, fresh] = await call(alice, 'order_status', [KEY, NEXT]);
  assert.equal(missing, null);
  if (placed) check(fresh.some.order, 257n, NEXT, true);
  else assert.equal(fresh, null);
  assert.deepEqual(a.orders, placed ? [fresh.some.order] : []);
  const mine = await call(alice, 'order_recovery', ...terms(KEY));
  const other = await call(bo, 'order_recovery', ...terms(KEY));
  checkReceiptTerms(mine, KEY, sealRevision ? 1 : 0, sealRevision || revision, null);
  checkReceiptTerms(other, KEY, 2, revision, all[6]);
  const book = withoutClock(await call(cy, 'book', BTC));
  const live = vacated && !placed ? 127 : 128;
  assert.deepEqual([book.orders, book.fills, book.asks, book.bids.map(x => [x.price, x.amount])],
    [[], [], [], [[PRICE, BigInt(live) * LOT]]]);
  for (const p of peers) {
    const f = await call(alice, 'protocol_fees', p.asset);
    assert.deepEqual([f.code, f.revision, f.vault, f.treasury], [0, revision, 0n, 0n]);
  }
  return {a, b, revision, payout, all, mine, other, book, live, ledgers: await ledgerState(peers)};
}

async function journal(call, revision) {
  const tip = await call(observer, 'stage_status', sentinel);
  assert.deepEqual([tip.code, tip.sequence, tip.ordinal, tip.order_id, tip.amount, tip.reserved, tip.price, tip.mark],
    [200, revision, revision, 256n, 0n, 0n, 0n, 128n]);
  assert.ok(tip.key > 0n && (tip.gross !== 0n || tip.fee !== 0n));
  return tip;
}

async function setup(ctx) {
  const {baseline, canisterId, pic} = ctx, call = as(ctx, baseline);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), usd = peers[USD];
  const roles = [ctx.sender, canisterId, alice, bo, cy, observer];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const from of [alice, bo]) {
    const key = 900n, block = await usd.push(from, CASH, key);
    await checkReceipt(usd, block, {from, to: canisterId, key, amount: CASH, pull: false});
    assert.equal(await call(from, 'claim_push', USD, CASH, key, block), 0);
  }
  const funded = await ledgerState(peers);
  let stop = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && stop.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    stop = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);

  // Retire one book of 128 orders before recreating Admission.tla's
  // full book and 1 ckUSDC payout lock. Key 135 exists only for Bo.
  const start = (Math.floor(await pic.getTime() / 10_000) + 2) * 10_000;
  await pic.setTime(start);
  const expiry = BigInt(start + 600_000) * 1_000_000n;
  assert.equal(await call(alice, 'prepare_withdraw', USD, LOCK - usd.fee, PAYOUT, expiry), 0);
  assert.equal(await call(alice, 'cancel_after', 0n, {some: 60}), 0);
  for (let offset = 0; offset < 256; offset += 32) {
    if (offset === 128) {
      const r = await call(bo, 'cancel_orders', BTC, 128n);
      assert.deepEqual([r.code, r.count], [0, 128]);
    }
    const rows = Array.from({length: 32}, (_, i) => ({
      key: BigInt(offset + i + 1), asset: BTC, side: 0, amount: LOT, price: PRICE, post_only: false, deadline_ns: 0n,
    }));
    assert.deepEqual([...await call(bo, 'maker_batch', rows)], Array(32).fill(0));
  }
  const before = await snapshot(call, peers, 'absent');
  assert.deepEqual(before.ledgers, funded);
  // Only the harness sees the refusal. No key is consumed by this attempt.
  assert.equal(await call(alice, 'order', ...terms(KEY)), 7);
  assert.deepEqual(await snapshot(call, peers, 'absent'), before);
  return {peers, before, start};
}

export async function seed(ctx) {
  const state = await setup(ctx), call = as(ctx, ctx.baseline);
  const tip = await journal(call, state.before.revision);
  for (const [i, name] of sites.entries()) {
    await ctx.pic.setTime(state.start + (3 + i) * 1000);
    const tag = 'LOCAL_SEAL_' + name;
    const owner = name === 'LIVE' ? bo : alice;
    await assert.rejects(call(owner, 'close_unused_order', ...terms(KEY)), new RegExp(tag));
    assert.deepEqual(await journal(call, state.before.revision), tip, 'journal or quota changed at ' + tag);
    assert.deepEqual(await snapshot(call, state.peers, 'absent'), state.before, 'state changed at ' + tag);
  }
  const stop = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

// Admission!Probe. Repeat the exact terms plus one mutation per field
// for both owners, first as an ordinary order, then as an explicit close.
async function probes(call, room) {
  let checked = 0;
  const changes = [[0, 2], [2, 1], [3, LOT + 1n], [4, PRICE - 1n], [5, 3], [6, 10n]];
  for (const who of [alice, bo]) {
    for (const change of [null, ...changes]) {
      const cmd = terms(KEY);
      if (change) cmd[change[0]] = change[1];
      assert.equal(await call(who, 'order', ...cmd), change || who === alice ? 10 : 0);
      const close = await call(who, 'close_unused_order', ...cmd);
      if (change) assert.deepEqual([close.code, close.state, close.order], [10, 0, null]);
      else assert.deepEqual(close, who === alice ? room.mine : room.other);
      checked += 2;
    }
  }
  return checked;
}

async function recover(ctx, image, {peers, before, start}) {
  const call = as(ctx, image);
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal((await ctx.call(image, 'set_dispatch_paused', false)).paused, false);
  await ctx.pic.setTime(start + 8000);
  assert.deepEqual(await call(bo, 'close_unused_order', ...terms(KEY)), before.other);
  assert.deepEqual(await snapshot(call, peers, 'absent'), before);

  // The intent is resolved only by a matching receipt. Discard Alice's
  // successful update reply and recover its single commit from a query.
  await call(alice, 'close_unused_order', ...terms(KEY));
  const revision = before.revision + 1n;
  const sealed = await snapshot(call, peers, 'sealed', revision);
  assert.equal(sealed.revision, revision);
  assert.deepEqual(sealed.a, {...before.a, revision});
  assert.deepEqual(sealed.b, {...before.b, revision});
  assert.deepEqual(sealed.payout, before.payout);
  assert.deepEqual(sealed.ledgers, before.ledgers);
  assert.deepEqual(await call(alice, 'close_unused_order', ...terms(KEY)), sealed.mine);
  assert.deepEqual(await snapshot(call, peers, 'sealed', revision), sealed);

  assert.equal(await call(bo, 'cancel', 129n), 0);
  const room = await snapshot(call, peers, 'room', revision);
  assert.equal(room.revision, revision + 1n);
  assert.deepEqual(room.mine, sealed.mine);
  const checked = await probes(call, room);
  assert.deepEqual(await snapshot(call, peers, 'room', revision), room);
  assert.equal(checked, 28);

  // A fresh authorization under another key now fits. It takes the very
  // next permanent ID. Trying to close this key must return the live bid.
  assert.equal(await call(alice, 'order', ...terms(NEXT)), 0);
  const end = await snapshot(call, peers, 'placed', revision);
  assert.equal(end.revision, revision + 2n);
  assert.deepEqual(end.payout, before.payout);
  assert.deepEqual(end.ledgers, before.ledgers);
  assert.deepEqual(end.mine, sealed.mine);
  const existing = await call(alice, 'close_unused_order', ...terms(NEXT));
  checkReceiptTerms(existing, NEXT, 2, end.revision, end.a.orders[0]);
  assert.deepEqual(await call(alice, 'order_recovery', ...terms(NEXT)), existing);
  assert.deepEqual(await snapshot(call, peers, 'placed', revision), end);
  for (const p of peers) {
    const audit = await ctx.call(image, 'reserve_status', p.asset);
    const total = p.asset === USD ? 2n * CASH : 0n;
    assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.revision, audit.actual,
      audit.liabilities, audit.fees, audit.locked, audit.unresolved],
      [true, true, false, end.revision, total, total, 0n, p.asset === USD ? LOCK : 0n, 0]);
  }
  assert.deepEqual(await ledgerState(peers), before.ledgers);
  const cash = end.a.wallet.assets[USD];
  return {key: Number(end.mine.key), existingKey: Number(existing.key), existingId: Number(existing.order.some.id),
    boId: Number(end.other.order.some.id), held: Number(cash.held), locked: Number(cash.locked),
    free: Number(cash.free), commits: Number(sealed.revision - before.revision), fills: end.book.fills.length,
    ledgers: end.ledgers.length, live: sealed.live, probes: checked};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx))));
}

