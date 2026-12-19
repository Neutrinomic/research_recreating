// C6, J-05, J-14 and M-01. Move one existing venue into the pool schema,
// then recover both the old orders and new pool receipts through a second KEEP.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, unit = 1_000_000n, lot = 100_000_000n, price = 10n * lot;
const bidHold = 5_005_000n, sellerNet = 4_997_500n, locked = unit, payout = 910n;
const aFree = 250n * unit, bFree = 9n * unit;
const deposits = [aFree + bidHold * 2n + locked, bFree - sellerNet];
// Alice can close her own key 66 even while Bo's sale uses that exact key.
const bid = key => [BTC, key, 0, lot, price, 0, 0n];
const sale = [BTC, 66n, 1, lot / 2n, price, 0, 0n];
const ask = [BTC, 99n, 1, lot / 4n, price + lot, 0, 0n];
const owners = [alice, bo];
const methods = ['', 'create_pool', 'fund_pool', 'return_pool_cash'];
const longName = '🪙'.repeat(64); // 64 Unicode scalars, 256 bytes
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const heads = ledgers => Promise.all(ledgers.map(l => l.blocks()));

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([p.paused, p.pending_call_callbacks, p.pending_timer_callbacks], [true, 0n, 0]);
}

// Keep independent expectations for the wallet, each pool and the external
// ledgers. Reconstruct the free balance from deposits, fills and pool cash.
function wallet(s, who) {
  const pools = s.pools.filter(p => p.who === who).map(({who, ...row}) => row);
  const cash = pools.reduce((sum, p) => sum + p.cash, 0n);
  const held = s.cancelled ? 0n : who === alice ? bidHold : 0n;
  const free = (who === alice ? aFree + bidHold - held : bFree) - cash;
  return {code: 0, revision: s.rev, free, held, locked: who === alice && !s.paid ? locked : 0n, cash, pools};
}

async function checkAccounts(ctx, image, s) {
  const as = client(ctx, image), old = client(ctx, ctx.baseline);
  for (const who of owners) {
    const expected = wallet(s, who);
    const snapshot = await old(who, 'account_snapshot');
    assert.equal(snapshot.revision, s.rev);
    assert.equal(snapshot.wallet.wallet.paused, s.paused);
    const askHold = who === bo && !s.cancelled ? lot / 4n : 0n;
    assert.deepEqual(snapshot.wallet.wallet.assets.map(r => [r.free, r.held, r.locked]), [
      [expected.free, expected.held, expected.locked], [lot / 2n - askHold, askHold, 0n],
      [0n, 0n, 0n], [0n, 0n, 0n], [0n, 0n, 0n],
    ]);
    assert.deepEqual(await as(who, 'account_snapshot'), snapshot);
    if (image !== ctx.baseline) {
      const {pools, ...account} = await as(who, 'pool_account');
      assert.deepEqual({...account, pools: pools.map(p => ({...p}))}, expected);
    }
    const terms = who === alice ? [bid(77n)] : [sale, ask];
    const rows = await old(who, 'order_status', terms.map(t => t[1]));
    for (const [i, t] of terms.entries()) {
      const r = await as(who, 'order_recovery', ...t);
      assert.deepEqual([r.code, r.state, r.revision, r.order.some], [0, 2, s.rev, rows[i].some.order]);
      const id = who === alice ? 2 : i === 0 ? 1 : 3;
      assert.deepEqual([r.key, r.order.some.id, r.order.some.key], [t[1], BigInt(id), t[1]]);
      const original = s.orders[id - 1];
      assert.deepEqual({...r.order.some}, s.cancelled && id !== 1 ?
        {...original, status: 3, held: 0n} : original);
    }
    assert.deepEqual(await old(who, 'my_fills', 0n, 10), s.fills[owners.indexOf(who)]);
  }
  assert.deepEqual(await old(alice, 'transfer_status', payout), s.paid ?? s.pending);
  assert.equal((await as(bo, 'transfer_status', payout)).status, 0);
  assert.deepEqual(await old(alice, 'order_recovery', ...bid(66n)), s.sealed);
  assert.deepEqual(await as(alice, 'close_unused_order', ...bid(66n)), s.sealed);
  assert.equal((await as(alice, 'account_snapshot')).revision, s.rev);
}

async function audit(ctx, image, s) {
  await checkAccounts(ctx, image, s);
  for (const l of s.ledgers) {
    const asset = l.asset;
    const total = [deposits[0] + deposits[1] - (s.paid ? locked : 0n), lot, 0n, 0n, 0n][asset];
    const r = await ctx.call(image, 'reserve_status', asset);
    assert.deepEqual({...r}, {
      asset, valid: true, exact: true, paused: s.paused, frozen: false, revision: s.rev,
      actual: total, liabilities: total, floor: total, fees: asset === USD ? 7_500n : 0n,
      locked: asset === USD && !s.paid ? locked : 0n, unresolved: 0, pending_pushes: 0, in_flight_debit: 0n,
    });
    assert.equal(await l.reserve(), total);
    assert.equal(await l.actor.icrc1_total_supply(), total + await l.balance(alice) + await l.balance(bo));
  }
  assert.deepEqual(await heads(s.ledgers), s.blocks);
}

export async function seed(ctx) {
  const {baseline, pic} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.close_unused_order && !baseline.wire.create_pool);
  assert.equal(new Set([...owners, cy, ctx.sender].map(p => p.toText())).size, 4);
  const ledgers = await installLedgers(ctx);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  for (const [who, k, amount, key] of [[alice, USD, deposits[0], 900n], [bo, USD, deposits[1], 900n], [bo, BTC, lot, 901n]]) {
    const l = ledgers[k], block = await l.push(who, amount, key);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, key, amount});
    assert.equal(await as(who, 'claim_push', k, amount, key, block), 0);
  }
  assert.equal(await as(alice, 'prepare_withdraw', USD, locked - ledgers[USD].fee, payout,
    await nowNs(pic) + 600_000_000_000n), 0);
  const pending = await as(alice, 'transfer_status', payout);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, locked]);
  assert.equal(await as(bo, 'order', ...sale), 0);
  assert.equal(await as(alice, 'order', ...bid(77n)), 0);
  assert.equal(await as(bo, 'order', ...ask), 0);
  const sealed = await as(alice, 'close_unused_order', ...bid(66n));
  assert.deepEqual([sealed.code, sealed.state, sealed.key, sealed.order], [0, 1, 66n, null]);
  const [sold, resting] = await as(bo, 'order_status', [66n, 99n]);
  const [partial] = await as(alice, 'order_status', [77n]);
  const orders = [sold, partial, resting].map(r => ({...r.some.order}));
  assert.deepEqual(orders.map(t => [t.id, t.status, t.filled, t.held, t.fee]), [
    [1n, 2, lot / 2n, 0n, 2_500n], [2n, 1, lot / 2n, bidHold, 5_000n], [3n, 1, 0n, lot / 4n, 0n],
  ]);
  const fills = [];
  for (const who of owners) fills.push(await as(who, 'my_fills', 0n, 10));
  assert.deepEqual(fills.map(rows => rows.map(({fill: f}) => [f.id, f.key, f.amount, f.price, f.fee])),
    [[[1n, 77n, lot / 2n, price, 5_000n]], [[1n, 66n, lot / 2n, price, 2_500n]]]);
  const s = {ledgers, pending, orders, fills, sealed, rev: sealed.revision, paused: false,
    blocks: await heads(ledgers), pools: [], events: []};
  await audit(ctx, baseline, s);
  await drain(ctx, baseline);
  return s;
}

// Expected results are calculated before checking any returned cash or ID.
async function move(ctx, s, who, op, key, pool_id, value, isolated = false, lose = false) {
  const {current, pic} = ctx, as = client(ctx, current);
  const args = op === 1 ? [key, value, isolated] : [key, pool_id, value];
  const method = methods[op], start = await nowNs(pic);
  let reply;
  if (lose) {
    const wire = current.wire[method];
    await pic.client.submitCall({canisterId: ctx.canisterId, sender: who,
      method: wire.methodName, payload: wire.encodeRequest(args)});
    await pic.tick(10);
  } else reply = await as(who, method, ...args);
  const receipt = await as(who, 'pool_receipt', key);
  if (!lose) assert.deepEqual(reply, receipt);
  const {when_ns} = receipt;
  assert.ok(when_ns >= start && when_ns < await nowNs(pic) + 1_000_000n);
  if (op === 1) {
    assert.equal(pool_id, BigInt(s.pools.length + 1));
    s.pools.push({who, pool_id, name: value, isolated, cash: 0n});
  }
  const pool = s.pools.find(p => p.pool_id === pool_id && p.who === who);
  pool.revision = ++s.rev;
  const amount = op === 1 ? 0n : value;
  pool.cash += op === 3 ? -amount : amount;
  assert.deepEqual({...receipt}, {code: 0, op, key, pool_id, name: pool.name, isolated: pool.isolated, amount,
    wallet_after: wallet(s, who).free, cash_after: pool.cash, revision: s.rev, when_ns});
  s.events.push({who, method, args, receipt});
  await checkAccounts(ctx, current, s);
}

async function replay(ctx, s) {
  const as = client(ctx, ctx.current);
  const missing = async (who, key) => {
    const hidden = await as(who, 'pool_receipt', key);
    assert.deepEqual({...hidden}, {code: 0, op: 0, key, pool_id: 0n, name: '', isolated: false,
      amount: 0n, wallet_after: 0n, cash_after: 0n, revision: 0n, when_ns: 0n});
  };
  for (const {who, method, args, receipt} of s.events) {
    assert.deepEqual(await as(who, 'pool_receipt', receipt.key), receipt);
    assert.deepEqual(await as(who, method, ...args), receipt);
    await missing(cy, receipt.key);
  }
  // Bo has a funded seat and keys 11 and 12 in common with Alice. Her
  // second pool's key is absent in his own namespace.
  await missing(bo, 15n);
  assert.deepEqual({...await as(cy, 'pool_account')}, {code: 0, revision: 0n,
    free: 0n, held: 0n, locked: 0n, cash: 0n, pools: []});
  await checkAccounts(ctx, ctx.current, s);
}

async function pay(ctx, s) {
  const old = client(ctx, ctx.baseline), l = s.ledgers[USD];
  const before = await l.balance(alice);
  assert.equal(await old(alice, 'execute_transfer', payout), 0);
  for (let n = 0; n < 50; n++) {
    await ctx.pic.tick(2);
    s.paid = await old(alice, 'transfer_status', payout);
    if (s.paid.status === 4) break;
    assert.equal(s.paid.status, 2);
  }
  const block = BigInt(s.blocks[USD].length);
  assert.deepEqual({...s.paid}, {...s.pending, status: 4, attempts: 1, block});
  await checkReceipt(l, block, {from: ctx.canisterId, to: alice, key: payout,
    amount: locked - l.fee, created: s.pending.created});
  assert.equal(await l.balance(alice), before + locked - l.fee);
  assert.equal(await old(alice, 'execute_transfer', payout), 0);
  assert.equal(await ctx.callAs(alice, ctx.current, 'execute_transfer', payout), 0);
  await ctx.pic.tick(10);
  const blocks = await l.blocks();
  assert.equal(blocks.length, s.blocks[USD].length + 1);
  assert.deepEqual(blocks.slice(0, -1), s.blocks[USD]);
  s.blocks[USD] = blocks;
  s.rev += 2n; // dispatch, then the authenticated Takt post
}

export async function verify(ctx) {
  const {current, previous, step, state: s} = ctx;
  const as = client(ctx, current), old = client(ctx, ctx.baseline);
  for (const method of [...methods.slice(1), 'pool_account', 'pool_receipt', 'close_unused_pool_key']) assert.ok(current.wire[method]);
  await audit(ctx, current, s);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    for (const key of [66n, 77n, payout, 900n]) {
      assert.equal((await as(alice, 'create_pool', key, 'Occupied', false)).code, 10);
    }
    await move(ctx, s, bo, 1, 11n, 1n, '東京·ETH', true);
    await move(ctx, s, alice, 1, 11n, 2n, longName);
    await move(ctx, s, alice, 1, 15n, 3n, longName);
    await move(ctx, s, bo, 2, 12n, 1n, bFree);
    await move(ctx, s, bo, 3, 13n, 1n, bFree - 1n);
    await move(ctx, s, alice, 2, 12n, 2n, 50n * unit, false, true);
    const receipt = await as(alice, 'close_unused_pool_key', 18n);
    assert.ok(receipt.when_ns > 0n);
    assert.deepEqual({...receipt},{op:4, code:0, key:18n, pool_id:0n, amount:0n, cash_after:0n, wallet_after:0n,
      name:'', isolated:false, revision:++s.rev, when_ns:receipt.when_ns});
    s.events.push({who:alice,method:'close_unused_pool_key',args:[18n],receipt});
    assert.equal(wallet(s, alice).free, 200n * unit);
    assert.equal(wallet(s, bo).cash, 1n);
    await audit(ctx, current, s);
    await drain(ctx, current);
    return 'Changed-image KEEP preserved a closure, partial bid, fill and payout lock. Alice funded pool 2 with 50 ckUSDC despite a lost reply. Bo funded pool 1 with all 9 and left one atom.';
  }
  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  await replay(ctx, s);
  assert.equal((await as(alice, 'fund_pool', 18n, 2n, 50n * unit)).code, 10);
  assert.equal(await old(alice, 'order', ...bid(18n)), 10);
  assert.deepEqual(await as(alice,'close_unused_pool_key',12n), await as(alice,'pool_receipt',12n));
  const changed = longName.slice(0, -2) + '🏦';
  assert.equal((await as(alice, 'create_pool', 11n, changed, false)).code, 10);
  assert.equal((await as(bo, 'create_pool', 11n, '東京·ETH', false)).code, 10);
  assert.equal((await as(alice, 'fund_pool', 12n, 3n, 50n * unit)).code, 10);
  assert.equal((await as(bo, 'return_pool_cash', 14n, 2n, 1n)).code, 8);
  assert.equal((await as(alice, 'fund_pool', 14n, 1n, 10n * unit)).code, 8);
  assert.equal(await old(alice, 'order', ...bid(66n)), 10);
  assert.equal(await old(alice, 'order', ...bid(12n)), 10);
  assert.equal((await old(alice, 'close_unused_order', ...bid(11n))).code, 10);
  assert.equal(await old(alice, 'prepare_withdraw', USD, unit, 15n, s.pending.expires), 10);
  await checkAccounts(ctx, current, s);
  assert.equal(await ctx.call(current, 'pause', true), 0);
  s.rev++;
  s.paused = true;
  assert.equal((await as(alice, 'fund_pool', 17n, 3n, 10n * unit)).code, 3);
  await replay(ctx, s);
  await move(ctx, s, alice, 3, 13n, 2n, 50n * unit);
  await move(ctx, s, bo, 3, 14n, 1n, 1n);
  await audit(ctx, current, s);
  assert.equal(await old(alice, 'cancel', 77n), 0);
  assert.equal(await old(bo, 'cancel', 99n), 0);
  s.rev += 2n;
  s.cancelled = true;
  await pay(ctx, s);
  await replay(ctx, s);
  await audit(ctx, current, s);
  return 'Same-image KEEP retained three named pools and both owners’ receipts. Both returned their cash while paused. The old client cancelled the bid and paid out once. All five ledgers reconciled.';
}
