// Debt-free pool funding, J-05, J-14 and the ownership part of M-01.
// Only the disposable baseline contains interruptions and a raw journal query.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const summary = 'Six traps preserved both wallets, holds, payout locks, closed keys, pool indexes and '
  + 'the Rechain tip. After KEEP one full return restored 250 ckUSDC. The next pool received ID 3. '
  + 'All five ledger histories matched.';
const observer = identity(86), sentinel = 2n ** 64n - 1n;
const USD = 0, BTC = 1, NAME = 'Markets 🪙', PRICE = 1_000_000_000n;
const aliceFree = 250_000_000n, topUp = 50_000_000n, boFree = 9_000_000n;
const owners = [
  {who: alice, free: aliceFree, lot: 40_000_000n, held: 4_004_000n, locked: 501_000n, order: 1n},
  {who: bo, free: boFree, lot: 30_000_000n, held: 3_003_000n, locked: 101_000n, order: 2n},
];
const backing = owners.reduce((n, o) => n + o.free + o.held + o.locked, 0n);
const totalLocked = owners[0].locked + owners[1].locked;
const bid = (key, lot) => [BTC, key, 0, lot, PRICE, 0, 0n];
const create = ['create_pool', 11n, NAME, false];
const fund = ['fund_pool', 12n, 2n, topUp];
const withdraw = ['return_pool_cash', 13n, 2n, topUp];
const fixture = (ctx, image) => ({
  call: (who, ...args) => ctx.callAs(who, image, ...args),
  admin: (...args) => ctx.call(image, ...args),
});

async function ledgers(peers) {
  const history = [];
  for (const p of peers) {
    const a = await p.balance(alice), b = await p.balance(bo);
    const reserve = await p.reserve(), supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, p.asset === USD ? backing : 0n);
    assert.equal(supply, a + b + reserve);
    history.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return history;
}

function missing(key, code = 0) {
  return {code, op: 0, key, pool_id: 0n, name: '', isolated: false, amount: 0n,
    wallet_after: 0n, cash_after: 0n, revision: 0n, when_ns: 0n};
}

// The original top-up receipt must survive the full return. Alice and Bo use
// exactly the same creation and funding keys, name and payment memo.
async function wallet(call, role, cash, ids, receipts, seals) {
  const {who, held, locked, lot, free, order} = role;
  const account = await call(who, 'pool_account');
  const {revision} = account;
  assert.deepEqual({...account, pools: account.pools.map(row => ({...row}))},
    {code: 0, revision, free: free - cash, held, locked, cash, pools: ids.map(id => ({
      pool_id: id, name: NAME, isolated: who === bo, cash: id === 3n ? 0n : cash,
      revision: receipts.filter(r => r.pool_id === id).at(-1).revision,
    }))});
  for (const key of [11n, 12n, 13n, 14n]) {
    const expected = receipts.find(r => r.key === key) ?? missing(key);
    assert.deepEqual({...await call(who, 'pool_receipt', key)}, expected);
  }
  const state = await call(who, 'account_snapshot');
  assert.equal(state.revision, revision);
  assert.deepEqual([...state.owner], [...who.toUint8Array()]);
  const {now, ...w} = state.wallet.wallet;
  assert.ok(now > 0n && w.member && !w.paused);
  assert.deepEqual(w.assets.map(a => [a.free, a.held, a.locked]), [
    [free - cash, held, locked], ...Array.from({length: 4}, () => [0n, 0n, 0n]),
  ]);
  assert.ok(state.markets.every(m => !m.fills.length && (m.asset === BTC || !m.orders.length)));
  const [ticket] = state.markets[0].orders;
  assert.equal(state.markets[0].orders.length, 1);
  assert.deepEqual([ticket.id, ticket.key, ticket.amount, ticket.remaining, ticket.held, ticket.status],
    [order, 2n, lot, lot, held, 1]);
  const payout = await call(who, 'transfer_status', 3n);
  assert.deepEqual([payout.kind, payout.status, payout.attempts, payout.amount + payout.fee], [2, 1, 0, locked]);
  const seal = await call(who, 'order_recovery', ...bid(4n, lot));
  assert.deepEqual(seal, seals[Number(order - 1n)]);
  return {account, w, ticket, payout, seal};
}

async function snapshot(call, state) {
  const {aliceReceipts: records, boReceipts, seals, peers} = state;
  const cash = records.at(-1)?.cash_after ?? 0n;
  const ids = records.filter(r => r.op === 1).map(r => r.pool_id);
  const a = await wallet(call, owners[0], cash, ids, records, seals);
  const b = await wallet(call, owners[1], boFree, [1n], boReceipts, seals);
  const revision = boReceipts[1].revision + BigInt(records.length);
  assert.equal(a.account.revision, revision);
  assert.equal(b.account.revision, revision);
  assert.deepEqual({...await call(cy, 'pool_account')},
    {code: 0, revision: 0n, free: 0n, held: 0n, locked: 0n, cash: 0n, pools: []});
  assert.deepEqual({...await call(cy, 'pool_receipt', 12n)}, missing(12n));
  const history = await ledgers(peers);
  assert.deepEqual(history, state.history);
  return {a, b, revision};
}

// Only the local observer on the instrumented image can inspect this projection.
// Include the raw tip, byte count and individual private indexes in each comparison.
async function journal(call, state) {
  const t = await call(observer, 'stage_status', sentinel);
  const n = state.aliceReceipts.length;
  const revision = state.boReceipts[1].revision + BigInt(n);
  const count = n > 0 ? 2n : 1n, cash = n === 2 ? topUp : 0n;
  assert.deepEqual([t.code, t.sequence, t.ordinal, t.order_id, t.epoch, t.created_ns, t.deadline_ns,
    t.final_ns, t.round, t.dispatch_ns, t.observed_ns, t.amount, t.reserved, t.price, t.mark],
    [200, revision, revision, 2n, count, count, count, 2n + BigInt(n), 2n,
      count - 1n, 1n, boFree + cash, cash > 0n ? 2n : 1n, cash, boFree]);
  assert.ok(t.key > 0n && (t.gross !== 0n || t.fee !== 0n));
  return t;
}

function receipt(row, key, op, id, amount, free, cash, revision) {
  assert.ok(row.when_ns > 0n);
  const expected = {code: 0, op, key, pool_id: id, name: NAME, isolated: id === 1n, amount,
    wallet_after: free, cash_after: cash, revision, when_ns: row.when_ns};
  assert.deepEqual({...row}, expected);
  return expected;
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
  const {pic, canisterId} = ctx, {call, admin} = fixture(ctx, ctx.baseline);
  const peers = await installLedgers(ctx), usd = peers[USD];
  const roles = [ctx.sender, canisterId, alice, bo, cy, observer];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const {who, free, held, locked} of owners) {
    const amount = free + held + locked, key = 1n;
    const block = await usd.push(who, amount, key);
    await checkReceipt(usd, block, {from: who, to: canisterId, key, amount, pull: false});
    assert.equal(await call(who, 'claim_push', USD, amount, key, block), 0);
  }
  const history = await ledgers(peers);
  await pause(admin, pic);
  const start = (Math.floor(await pic.getTime() / 10_000) + 2) * 10_000;
  await pic.setTime(start);
  const expiry = BigInt(start + 600_000) * 1_000_000n;
  const seals = [];
  for (const {who, locked, lot} of owners) {
    assert.equal(await call(who, 'prepare_withdraw', USD, locked - usd.fee, 3n, expiry), 0);
    assert.equal(await call(who, 'order', ...bid(2n, lot)), 0);
    const seal = await call(who, 'close_unused_order', ...bid(4n, lot));
    assert.deepEqual([seal.code, seal.state, seal.order], [0, 1, null]);
    seals.push(seal);
  }
  const r = seals[1].revision;
  const boReceipts = [
    receipt(await call(bo, 'create_pool', 11n, NAME, true), 11n, 1, 1n, 0n, boFree, 0n, r + 1n),
    receipt(await call(bo, 'fund_pool', 12n, 1n, boFree), 12n, 2, 1n, boFree, 0n, boFree, r + 2n),
  ];
  const aliceReceipts = [];
  const state = {start, peers, history, seals, boReceipts, aliceReceipts};
  const trap = async (second, name, command) => {
    if (!instrumented) return;
    await pic.setTime(start + second * 1000);
    const before = await snapshot(call, state), tip = await journal(call, state);
    const tag = 'LOCAL_POOL_' + name;
    await assert.rejects(call(alice, ...command), new RegExp(tag));
    assert.deepEqual(await journal(call, state), tip, 'journal or indexes changed at ' + tag);
    assert.deepEqual(await snapshot(call, state), before, 'customer state changed at ' + tag);
  };

  await trap(1, 'CREATE', create);
  await pic.setTime(start + 2000);
  // A trapped creation must leave ID 2 available and the name unregistered.
  aliceReceipts.push(receipt(await call(alice, ...create), 11n, 1, 2n, 0n, aliceFree, 0n, r + 3n));
  await trap(3, 'PLAN', fund);
  await trap(4, 'APPLY', fund);
  await trap(5, 'RECORDED', fund);
  await pic.setTime(start + 6000);
  await call(alice, ...fund); // Drop the reply. Recover the exact decision by key.
  aliceReceipts.push(receipt(await call(alice, 'pool_receipt', 12n),
    12n, 2, 2n, topUp, aliceFree - topUp, topUp, r + 4n));
  await trap(7, 'RETURN', withdraw);
  await trap(8, 'REPLY', withdraw);
  state.before = await snapshot(call, state);
  await pause(admin, pic);
  return state;
}

export const seed = ctx => setup(ctx, true);

async function recover(ctx, image, state) {
  const {call, admin} = fixture(ctx, image);
  const {before, aliceReceipts, peers} = state;
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  await ctx.pic.setTime(state.start + 9000);
  assert.deepEqual(await snapshot(call, state), before);
  for (const [command, saved] of [[create, aliceReceipts[0]], [fund, aliceReceipts[1]]]) {
    assert.deepEqual({...await call(alice, ...command)}, saved);
  }
  assert.deepEqual({...await call(bo, 'return_pool_cash', 13n, 2n, topUp)}, missing(13n, 8));
  assert.deepEqual({...await call(alice, 'fund_pool', 14n, 1n, topUp)}, missing(14n, 8));
  assert.deepEqual(await snapshot(call, state), before);

  const paid = receipt(await call(alice, ...withdraw),
    13n, 3, 2n, topUp, aliceFree, 0n, before.revision + 1n);
  aliceReceipts.push(paid);
  const returned = await snapshot(call, state);
  assert.deepEqual({...await call(alice, ...withdraw)}, paid);
  assert.deepEqual({...await call(alice, ...fund)}, aliceReceipts[1]);
  assert.deepEqual(await snapshot(call, state), returned);
  const next = receipt(await call(alice, 'create_pool', 14n, NAME, false),
    14n, 1, 3n, 0n, aliceFree, 0n, returned.revision + 1n);
  aliceReceipts.push(next);
  const end = await snapshot(call, state);
  assert.deepEqual(end.a.payout, before.a.payout);
  assert.deepEqual(end.b.payout, before.b.payout);
  assert.deepEqual(end.a.ticket, before.a.ticket);
  assert.deepEqual(end.b.ticket, before.b.ticket);
  for (const p of peers) {
    const a = await admin('reserve_status', p.asset), total = p.asset === USD ? backing : 0n;
    assert.deepEqual([a.valid, a.exact, a.frozen, a.revision, a.actual, a.liabilities, a.floor,
      a.fees, a.locked, a.unresolved], [true, true, false, end.revision, total, total, total,
      0n, p.asset === USD ? totalLocked : 0n, 0]);
  }
  assert.deepEqual(await ledgers(peers), state.history);
  return {pool: Number(paid.pool_id), next: Number(next.pool_id), funded: Number(aliceReceipts[1].amount),
    returned: Number(paid.amount), free: Number(end.a.account.free), held: Number(end.a.account.held),
    locked: Number(end.a.account.locked), otherCash: Number(end.b.account.cash),
    commits: Number(end.revision - state.boReceipts[1].revision),
    closures: state.seals.length, ledgers: peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx, false))));
}
