// M-01 (ownership) and the funding steps of J-05/J-14. All funds are local
// ICRC test assets. The two open orders per user belong to their wallets.
// Borrowing and position entry are outside this debt-free rehearsal.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, cy, checkReceipt, identity, installLedgers, memo, nowNs}
  from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ICP = 3, SECOND = 1_000_000_000n;
const U = 1_000_000n, LOT = 100_000_000n, TOP = 50n * U, ALL = 250n * U;
const CREATE = 'create_pool', FUND = 'fund_pool', BACK = 'return_pool_cash';
const methods = [null, CREATE, FUND, BACK];
const OPEN = [CREATE, 11n, 'Markets', false];
const MAX = (1n << 64n) - 1n;

function emptyReceipt(key, code = 0) {
  return {code, op: 0, key, pool_id: 0n, name: '', isolated: false, amount: 0n,
    wallet_after: 0n, cash_after: 0n, revision: 0n, when_ns: 0n};
}

// Fork only the pristine local exchange to check both registration orders.
// Later rewind the test ledger alone, before dispatch, to remove one atom.
async function snapshot({pic, sender}, canisterId, restore) {
  await pic.stopCanister({canisterId, sender});
  try {
    const blob = IDL.Vec(IDL.Nat8);
    const input = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const request = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const reply = await pic.updateCall({canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [request])});
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

// Submit without advancing time or consuming a reply. This lets two signed
// updates contend in one round, and lets the test lose a reply altogether.
async function submit({pic, canisterId, baseline}, sender, [method, ...terms]) {
  const wire = baseline.wire[method];
  const ticket = await pic.client.submitCall({canisterId, sender, method: wire.methodName,
    payload: wire.encodeRequest(terms)});
  const messageId = {effective_principal: {CanisterId: Buffer.from(canisterId.toUint8Array()).toString('base64')},
    message_id: ticket.messageId};
  return async () => {
    const result = await pic.client.ingressStatus({messageId});
    assert.ok(result?.body, 'expected a completed local update');
    return wire.decodeResponse(new Uint8Array(result.body));
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));
  const roles = [alice, bo, cy, sender, canisterId, ...publishers];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const a = (...cmd) => call(alice, ...cmd);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  assert.equal(await admin('configure_prices', 1n, publishers.map(p => p.toUint8Array())), 0);
  const until = await nowNs(pic) + 600n * SECOND;
  const history = () => Promise.all(peers.map(p => p.blocks()));
  const receipt = async (who, key) => ({...await call(who, 'pool_receipt', key)});
  async function accountOf(who) {
    const row = await call(who, 'pool_account');
    return {...row, pools: row.pools.map(p => ({...p}))};
  }
  async function privateReads() {
    for (const [who, code] of [[cy, 0], [sender, 1], [Principal.anonymous(), 1]]) {
      assert.deepEqual(await accountOf(who), {code, revision: 0n, free: 0n, held: 0n, locked: 0n, cash: 0n, pools: []});
      assert.deepEqual(await receipt(who, 11n), emptyReceipt(11n, code));
      for (const cmd of [OPEN, [FUND, 12n, 1n, TOP], [BACK, 13n, 1n, 1n]])
        assert.deepEqual({...await call(who, ...cmd)}, emptyReceipt(cmd[1], code || 8));
    }
    assert.equal((await call(cy, 'wallet')).member, false);
  }

  // Set up PoolFunding.tla with real held bids, asks and payout locks.
  const lots = [
    {who: alice, free: ALL, held: 4_004_000n, locked: 501_000n, ask: LOT, price: 4n * LOT},
    {who: bo, free: 9n * U, held: 3_003_000n, locked: 101_000n, ask: LOT / 4n, price: 3n * LOT},
  ];
  for (const user of lots) {
    const {who, free, held, locked, ask, price} = user;
    for (const [peer, key, amount] of [[usd, 900n, free + held + locked], [btc, 901n, ask]]) {
      const block = await peer.push(who, amount, key);
      await checkReceipt(peer, block, {from: who, to: canisterId, key, amount});
      assert.equal(await call(who, 'claim_push', peer.asset, amount, key, block), 0);
    }
    assert.equal(await call(who, 'prepare_withdraw', USD, locked - usd.fee, 902n, until), 0);
    assert.equal(await call(who, 'order', BTC, 903n, 0, LOT, price, 0, 0n), 0);
    assert.equal(await call(who, 'order', BTC, 904n, 1, ask, 20n * LOT, 0, 0n), 0);
    user.payout = await call(who, 'transfer_status', 902n);
    user.orders = await call(who, 'order_status', [903n, 904n]);
    assert.deepEqual([user.payout.status, user.payout.amount, user.payout.fee], [1, locked - usd.fee, usd.fee]);
    assert.deepEqual(user.orders.map(t => [t.some.order.status, t.some.order.held]), [[1, held], [1, ask]]);
  }
  const initial = await history();
  const baseRevision = (await a('account_snapshot')).revision;
  const point = await snapshot(ctx, canisterId);
  let A, B, revision, head;

  // Independent expected projection. Calculate balances from the signed
  // request, never from a returned balance, ID or amount.
  function reset() {
    [A, B] = lots.map(u => ({...u, pools: [], records: new Map()}));
    revision = baseRevision;
    head = 0n;
  }
  const cash = u => u.pools.reduce((n, p) => n + p.cash, 0n);
  async function frame() {
    for (const u of [A, B]) {
      const {who, free, held, locked, pools, ask} = u;
      assert.deepEqual(await accountOf(who), {code: 0, revision, free, held, locked, cash: cash(u), pools});
      assert.deepEqual((await call(who, 'wallet')).assets.map(x => [x.free, x.held, x.locked]),
        [[free, held, locked], [0n, ask, 0n], ...Array(3).fill([0n, 0n, 0n])]);
      assert.deepEqual(await call(who, 'transfer_status', 902n), u.payout);
      assert.deepEqual(await call(who, 'order_status', [903n, 904n]), u.orders);
    }
    assert.equal((await a('account_snapshot')).revision, revision);
  }
  async function audit(expected, {paused = false, frozen = false, short = 0n} = {}) {
    await frame();
    const due = [A, B].reduce((n, u) => n + u.free + u.held + u.locked + cash(u), 0n);
    for (const p of peers) {
      const r = await admin('reserve_status', p.asset);
      const total = p === usd ? due : p === btc ? A.ask + B.ask : 0n;
      const actual = p === usd ? due - short : total;
      assert.deepEqual({...r}, {valid: true, exact: actual === total, frozen: p === usd && frozen,
        asset: p.asset, paused, actual, liabilities: total, floor: total, in_flight_debit: 0n,
        locked: p === usd ? A.locked + B.locked : 0n, fees: 0n, unresolved: 0, pending_pushes: 0, revision});
      assert.equal(await p.reserve(), actual);
    }
    assert.deepEqual(await history(), expected);
  }
  async function commit(u, cmd, result) {
    const [method, key, target, input] = cmd;
    const op = methods.indexOf(method);
    assert.ok(op > 0 && !u.records.has(key));
    assert.equal(result.code, 0, cmd.join(' '));
    const amount = op === 1 ? 0n : input;
    ++revision;
    if (op === 1) u.pools.push({pool_id: ++head, name: target, isolated: input, cash: 0n, revision});
    const row = op === 1 ? u.pools.at(-1) : u.pools.find(p => p.pool_id === target);
    const delta = op === 3 ? -amount : amount;
    row.cash += delta;
    row.revision = revision;
    u.free -= delta;
    assert.ok(u.free >= 0n && row.cash >= 0n);
    const {pool_id, name, isolated} = row;
    assert.ok(result.when_ns > 0n && result.when_ns <= (await call(u.who, 'wallet')).now);
    const value = {code: 0, op, key, pool_id, name, isolated, amount, wallet_after: u.free,
      cash_after: row.cash, revision, when_ns: result.when_ns};
    assert.deepEqual({...result}, value);
    assert.deepEqual(await receipt(u.who, key), value);
    u.records.set(key, {cmd, value});
    return value;
  }
  const send = async (u, ...cmd) => commit(u, cmd, await call(u.who, ...cmd));
  async function replay(u, key) {
    const {cmd, value} = u.records.get(key);
    assert.deepEqual({...await call(u.who, ...cmd)}, value);
    assert.deepEqual(await receipt(u.who, key), value);
    assert.equal((await accountOf(u.who)).revision, revision);
  }
  async function refuse(u, code, ...cmd) {
    const key = cmd[1];
    const before = await receipt(u.who, key);
    assert.deepEqual({...await call(u.who, ...cmd)}, emptyReceipt(key, code), cmd.join(' '));
    assert.deepEqual(await receipt(u.who, key), before);
    assert.equal((await accountOf(u.who)).revision, revision);
  }
  async function pair(left, right) {
    const x = await submit(ctx, alice, left), y = await submit(ctx, alice, right);
    await pic.tick();
    return [await x(), await y()];
  }

  // Check both ID assignments and opposite exit orderings of the model.
  // Never send a top-up because of an empty read or a missing callback.
  const schedules = [];
  let original;
  for (const boFirst of [false, true]) {
    if (boFirst) await snapshot(ctx, canisterId, point);
    reset();
    await audit(initial);
    const order = boFirst ? [B, A] : [A, B];
    for (const u of order) await send(u, CREATE, 11n, 'Markets', u === B);
    await privateReads();
    const id = A.pools[0].pool_id, other = B.pools[0].pool_id;
    assert.deepEqual([id, other], boFirst ? [2n, 1n] : [1n, 2n]);
    await replay(A, 11n);
    await replay(B, 11n);
    await refuse(A, 10, CREATE, 11n, 'Markets', true);
    await refuse(A, 10, CREATE, 11n, 'Other', false);
    const top = [FUND, 12n, id, TOP];
    const early = await receipt(alice, 12n);
    assert.deepEqual(early, emptyReceipt(12n));
    await submit(ctx, alice, top);
    await pic.tick(2);
    original = await commit(A, top, await receipt(alice, 12n));
    assert.deepEqual([original.wallet_after, original.cash_after], [200n * U, TOP]);
    assert.deepEqual(await receipt(bo, 12n), early);
    await replay(A, 12n);
    await refuse(A, 10, FUND, 12n, id, TOP - 1n);
    await refuse(A, 10, FUND, 12n, other, TOP);
    await refuse(A, 10, BACK, 12n, id, TOP);
    await refuse(B, 8, FUND, 12n, id, 9n * U);
    await refuse(B, 8, BACK, 13n, id, 1n);
    for (const missing of [0n, MAX]) {
      await refuse(A, 8, FUND, 15n, missing, TOP);
      await refuse(A, 8, BACK, 15n, missing, 1n);
    }
    await refuse(A, 5, CREATE, 0n, 'Null', false);
    for (const method of [FUND, BACK]) {
      await refuse(A, 5, method, 0n, id, TOP);
      await refuse(A, 5, method, 15n, id, 0n);
    }
    await refuse(A, 5, FUND, 15n, id, 10n * U - 1n);
    await refuse(A, 6, FUND, 15n, id, 200n * U + 1n);
    await refuse(A, 6, BACK, 15n, id, TOP + 1n);
    await audit(initial);

    // Bo can move all nine free even though total wallet claims exceed
    // ten. The unspent atom makes the smaller request inadmissible.
    await refuse(B, 5, FUND, 12n, other, 9n * U - 1n);
    await send(B, FUND, 12n, other, 9n * U);
    assert.equal(B.free, 0n);
    assert.deepEqual(await receipt(alice, 12n), original);
    await replay(B, 12n);
    await audit(initial);

    // A manual pause rejects new risk. Retained success receipts replay,
    // a partial return is allowed and the final one atom remains spendable.
    assert.equal(await admin('pause', true), 0);
    ++revision;
    await refuse(A, 3, CREATE, 16n, 'New', false);
    await refuse(A, 3, FUND, 16n, id, TOP);
    await replay(A, 11n);
    await replay(A, 12n);
    await replay(B, 12n);
    if (boFirst) {
      await send(A, BACK, 14n, id, TOP - 1n);
      await replay(A, 14n);
      await refuse(A, 6, BACK, 13n, id, 2n);
      assert.equal(cash(A), 1n);
      await audit(initial, {paused: true});
    }
    for (const u of order) {
      await send(u, BACK, 13n, u.pools[0].pool_id, cash(u));
      await replay(u, 13n);
      await replay(u, 12n);
      await audit(initial, {paused: true});
    }
    assert.equal(await admin('pause', false), 0);
    ++revision;
    assert.deepEqual([A.free, B.free, cash(A), cash(B)], [ALL, 9n * U, 0n, 0n]);
    await audit(initial);
    schedules.push([Number(id), Number(other), Number(A.records.get(13n).value.amount)]);
  }

  // The original Motoko cash fixture reserves 231 from 250. A resting
  // ckSOL bid for 230.769230 needs exactly 231 with its rounded fee.
  const id = A.pools[0].pool_id;
  async function lock(key, gross, code) {
    assert.equal(code, 0);
    A.locked += gross;
    A.free -= gross;
    ++revision;
    const t = await a('transfer_status', key);
    assert.deepEqual([t.status, t.amount, t.fee, t.attempts], [1, gross - usd.fee, usd.fee, 0]);
  }
  async function release(key, gross) {
    assert.equal(await a('cancel_transfer', key), 0);
    A.locked -= gross;
    A.free += gross;
    ++revision;
    assert.equal((await a('transfer_status', key)).status, 6);
  }
  const payout = (key, gross) => ['prepare_withdraw', USD, gross - usd.fee, key, until];
  const sol = peers[4], hold = 231n * U;
  assert.equal(await a('order', sol.asset, 20n, 0, sol.unit, 23_076_923_000n, 0, 0n), 0);
  A.held += hold;
  A.free -= hold;
  ++revision;
  const quote = await a('order_status', [20n]);
  assert.equal(quote[0].some.order.held, hold);
  assert.equal(A.free, 19n * U);
  await refuse(A, 5, FUND, 21n, id, 0n);
  await refuse(A, 5, FUND, 21n, id, 10n * U - 1n);
  await refuse(A, 6, FUND, 21n, id, 19n * U + 1n);
  await send(A, FUND, 21n, id, 10n * U);
  await refuse(A, 5, FUND, 22n, id, 9n * U - 1n);
  await send(A, FUND, 22n, id, 9n * U);
  assert.equal(await a(...payout(23n, U)), 6);
  assert.equal((await a('transfer_status', 23n)).status, 0);
  await audit(initial);
  await refuse(A, 6, BACK, 24n, id, 19n * U + 1n);
  await refuse(A, 5, BACK, 24n, id, 0n);
  assert.equal(await admin('pause', true), 0);
  ++revision;
  await refuse(A, 3, CREATE, 24n, 'closed', false);
  await refuse(A, 3, FUND, 24n, id, U);
  await send(A, BACK, 24n, id, 1n);
  await send(A, BACK, 25n, id, 19n * U - 1n);
  await refuse(A, 6, BACK, 26n, id, 1n);
  assert.deepEqual(await a('order_status', [20n]), quote);
  await audit(initial, {paused: true});
  assert.equal(await a('cancel', 20n), 0);
  A.held -= hold;
  A.free += hold;
  ++revision;
  assert.equal(await admin('pause', false), 0);
  ++revision;

  // The original actor would debit twice for two identical messages.
  // Here one key can identify one decision only, even when two different
  // amounts are both otherwise affordable and arrive in the same round.
  const terms = [[FUND, 30n, id, TOP], [FUND, 30n, id, TOP + 1n]];
  const racers = await pair(...terms);
  assert.deepEqual(racers.map(r => r.code).sort((a, b) => a - b), [0, 10]);
  const won = racers.findIndex(r => !r.code);
  await commit(A, terms[won], racers[won]);
  assert.deepEqual({...racers[1 - won]}, emptyReceipt(30n, 10));
  await replay(A, 30n);
  await refuse(A, 10, ...terms[1 - won]);
  await audit(initial);
  await send(A, BACK, 31n, id, cash(A));

  // Independent keys compete for the same cash. Test each serial result
  // followed by both requests submitted before advancing PocketIC.
  const contests = [];
  for (const [i, sequence] of ['FP', 'PF', 'both'].entries()) {
    const key = 40n + 10n * BigInt(i), payKey = key + 1n;
    const fund = [FUND, key, id, ALL], pay = payout(payKey, ALL);
    let funded, reserved;
    if (sequence === 'both') [funded, reserved] = await pair(fund, pay);
    else if (sequence === 'FP') [funded, reserved] = [await a(...fund), await a(...pay)];
    else [reserved, funded] = [await a(...pay), await a(...fund)];
    const codes = [funded.code, reserved];
    if (sequence === 'both') assert.deepEqual([...codes].sort(), [0, 6]);
    else assert.deepEqual(codes, sequence === 'FP' ? [0, 6] : [6, 0]);
    if (funded.code === 0) {
      await commit(A, fund, funded);
      assert.equal((await a('transfer_status', payKey)).status, 0);
    } else {
      await lock(payKey, ALL, reserved);
      assert.deepEqual({...funded}, emptyReceipt(key, 6));
      assert.deepEqual(await receipt(alice, key), emptyReceipt(key));
    }
    assert.equal(A.free, 0n);
    await audit(initial);
    if (funded.code) await release(payKey, ALL);
    else await send(A, BACK, key + 2n, id, ALL);
    await audit(initial);
    contests.push(sequence);
  }

  // No other API can reuse a successful pool key or cancel a parent order
  // while attempting to replace it with a pool key. Check both route legs.
  const short = await nowNs(pic) + 10n * SECOND;
  const bid = k => [BTC, k, 0, LOT, 4n * LOT, 0, 0n];
  assert.equal((await a('close_unused_order', ...bid(910n))).state, 1);
  ++revision;
  assert.equal(await a('stage_limit', BTC, 911n, 0, LOT, 4n * LOT, 1n, short), 0);
  ++revision;
  const stage = await a('stage_status', 911n);
  assert.equal(stage.reserved, 4_004_000n);
  await refuse(A, 6, FUND, 912n, id, ALL - stage.reserved + 1n);
  const externalKeys = [900n, 901n, 902n, 903n, 904n, 910n, 911n, 51n];
  for (const k of externalKeys) {
    assert.deepEqual(await receipt(alice, k), emptyReceipt(k, 10));
    await refuse(A, 10, CREATE, k, 'Clash', true);
    await refuse(A, 10, FUND, k, id, 10n * U);
    await refuse(A, 10, BACK, k, id, 1n);
  }
  assert.deepEqual(await a('stage_status', 911n), stage);
  assert.equal(await a('cancel_stage', 911n), 14);
  assert.deepEqual(await a('stage_status', 911n), stage);
  await pic.advanceTime(3_000);
  await pic.tick(2);
  assert.equal(await a('cancel_stage', 911n), 0);
  ++revision;
  const used = [11n, 12n, 13n];
  for (const k of used) {
    assert.equal(await a('order', ...bid(k)), 10);
    for (const method of ['close_unused_order', 'order_recovery']) {
      const row = await a(method, ...bid(k));
      assert.deepEqual([row.code, row.state, row.order], [10, 0, null]);
    }
    for (const method of ['prepare_push', 'prepare_pull', 'prepare_withdraw'])
      assert.equal(await a(method, USD, U, k, until), 10);
    assert.equal(await a('claim_push', USD, U, k, 2n), 10);
    assert.deepEqual({...await a('replace_order', 903n, k, LOT, 4n * LOT, 0n)},
      {code: 10, cancelled: false, placed: false});
    assert.equal(await a('stage_limit', BTC, k, 0, LOT, 4n * LOT, 1n, short), 10);
    assert.equal(await a('direct_swap', BTC, 0, true, k, LOT, 4n * LOT, 1n, short), 10);
    for (const [x, y] of [[k, 930n], [930n, k]]) {
      assert.equal(await a('cross_swap', BTC, ICP, x, y, LOT, 4n * LOT, LOT / 2n, 4n * LOT, short), 10);
      assert.equal(await a('partial_swap', BTC, ICP, x, y, LOT, 4n * LOT, 4n * LOT, 1n, 1n, short), 10);
    }
    assert.equal((await a('transfer_status', k)).status, 0);
    await replay(A, k);
  }
  assert.deepEqual(await a('order_status', [...used, 930n]), [null, null, null, null]);
  await audit(initial);

  // Registry boundaries from the Motoko replay. Count Unicode scalar
  // values, including four-byte characters, rather than UTF-16 units.
  const longest = '🪙'.repeat(64);
  const invalid = [longest + 'a', '=SUM(A1)', '+trade', '-trade', '@name',
    'x\0y', '\t', 'a\rb', 'x\ny', '\x1b', 'x\x7f', 'a\x80', 'x\x9f'];
  for (const name of invalid) await refuse(A, 5, CREATE, 100n, name, false);
  const names = ['', 'a=b', 'BTC-swing', 'نقد', ' SOL ', 'e\u0301', longest];
  for (let i = 0; i < 63; ++i) {
    const name = names[i] ?? '🪙'.repeat(63) + String.fromCodePoint(0x1f300 + i);
    await send(A, CREATE, i === 62 ? MAX : 100n + BigInt(i), name, i % 2 === 0);
  }
  await refuse(A, 7, CREATE, 200n, 'Too many', false);
  await replay(A, MAX);
  await replay(A, 11n);
  await refuse(A, 10, CREATE, MAX, 'Mismatch', false);
  const second = await send(B, CREATE, 200n, 'Markets', true);
  assert.deepEqual([A.pools.length, B.pools.length, second.pool_id], [64, 2, 66n]);
  await privateReads();
  await audit(initial);

  // Split wallet cash over the first and last pool. A one-atom deficit
  // would be invisible to an audit or repair gate omitting pool claims.
  const last = A.pools.at(-1).pool_id;
  await send(A, FUND, 301n, id, TOP);
  await send(A, FUND, 302n, last, ALL - TOP);
  await refuse(A, 6, BACK, 303n, id, TOP + 1n);
  await refuse(B, 8, BACK, 303n, last, TOP);
  await audit(initial);
  const before = await snapshot(ctx, usd.canisterId);
  assert.equal(await a('prepare_push', USD, 1n, 310n, until), 0);
  ++revision;
  const payment = await a('transfer_status', 310n);
  const payOne = async () => {
    const reply = await usd.as(alice).icrc1_transfer({
      from_subaccount: [], to: account(canisterId), amount: 1n, fee: [usd.fee],
      memo: [memo(310n)], created_at_time: [payment.created],
    });
    assert.ok('Ok' in reply);
    await checkReceipt(usd, reply.Ok, {from: alice, to: canisterId, amount: 1n, key: 310n, created: payment.created});
    return reply.Ok;
  };
  const block = await payOne();
  assert.equal(block, BigInt(initial[0].length));
  const claim = () => a('claim_push', USD, 1n, 310n, block);
  assert.equal(await claim(), 0);
  ++revision;
  A.free += 1n;
  await send(A, FUND, 311n, last, 1n);
  const backed = await history();
  assert.deepEqual(backed[0].slice(0, -1), initial[0]);
  assert.deepEqual(backed.slice(1), initial.slice(1));
  assert.equal(A.free, 0n);
  await audit(backed);

  await snapshot(ctx, usd.canisterId, before);
  const deficit = {paused: true, frozen: true, short: 1n};
  const r = await admin('reserve_status', USD);
  ++revision;
  assert.deepEqual([r.valid, r.exact, r.frozen, r.paused, r.liabilities - r.actual, r.revision],
    [true, false, true, true, 1n, revision]);
  await audit(initial, deficit);
  assert.equal(await admin('repair_reserve', USD), 9);
  assert.equal(await admin('pause', false), 18);
  await replay(A, 311n);
  await send(A, BACK, 312n, last, ALL - TOP);
  await send(A, BACK, 313n, last, 1n);
  assert.equal(await a(...payout(314n, U)), 18);
  assert.equal((await a('transfer_status', 314n)).status, 0);
  assert.equal(cash(A), TOP);
  await refuse(A, 3, FUND, 315n, id, TOP);
  assert.equal(await admin('repair_reserve', USD), 9);
  await audit(initial, deficit);

  // Restore that exact payment at the same ledger index. Reclaiming
  // cannot credit again and the numerical match alone cannot unfreeze.
  assert.equal(await payOne(), block);
  assert.equal(await claim(), 0);
  const restored = await history();
  assert.deepEqual(restored[0].slice(0, -1), initial[0]);
  assert.deepEqual(restored.slice(1), initial.slice(1));
  await audit(restored, {paused: true, frozen: true});
  assert.equal(await admin('repair_reserve', USD), 0);
  ++revision;
  await send(A, BACK, 316n, id, TOP);
  await audit(restored, {paused: true});
  assert.equal(await admin('pause', false), 0);
  ++revision;
  assert.equal(A.free, ALL + 1n);
  await replay(A, 12n);
  await replay(A, 311n);
  await replay(A, 316n);
  assert.deepEqual(await receipt(alice, 12n), original);

  // Explicitly withdraw the released cash once. A replay must not
  // duplicate the payout, touch either order or use the prior lock.
  const gross = ALL + 1n, net = gross - usd.fee, key = 320n;
  await lock(key, gross, await a(...payout(key, gross)));
  await audit(restored);
  const pending = await a('transfer_status', key);
  assert.equal(await a('execute_transfer', key), 0);
  let paid = await a('transfer_status', key);
  for (let i = 0; i < 50 && paid.status !== 4; ++i) {
    await pic.tick(2);
    paid = await a('transfer_status', key);
  }
  assert.deepEqual({...paid}, {...pending, status: 4, attempts: 1, block: block + 1n});
  await checkReceipt(usd, paid.block, {from: canisterId, to: alice, amount: net, key, created: pending.created});
  revision += 2n;
  A.locked -= gross;
  assert.equal(await a('execute_transfer', key), 0);
  assert.deepEqual(await a('transfer_status', key), paid);
  await replay(A, 316n);
  const final = await history();
  assert.equal(final[0].length, restored[0].length + 1);
  assert.deepEqual(final[0].slice(0, -1), restored[0]);
  assert.deepEqual(final.slice(1), initial.slice(1));
  await audit(final);
  assert.equal(await usd.balance(alice), usd.initial - A.held - A.locked - 3n * usd.fee);
  assert.equal(await usd.balance(bo), usd.initial - B.free - B.held - B.locked - usd.fee);
  assert.equal(await usd.actor.icrc1_total_supply(), 2n * usd.initial - 4n * usd.fee);
  assert.equal(await usd.reserve(), 16_609_000n);
  assert.equal(await btc.actor.icrc1_total_supply(), 2n * btc.initial - 2n * btc.fee);
  assert.deepEqual([A.free, B.free, cash(A), cash(B)], [0n, 9n * U, 0n, 0n]);

  const result = {journeys: ['J-05', 'J-14', 'M-01'], schedules, contests,
    lostReplies: schedules.length, walletAfter: String(original.wallet_after), cashAfter: String(original.cash_after),
    held: String(A.held + B.held), locked: String(A.locked + B.locked), concurrent: 2,
    conflictingKeys: externalKeys.length + used.length, rejectedNames: invalid.length,
    pools: [A.pools.length, B.pools.length], deficit: String(r.liabilities - r.actual),
    paid: String(net), remainingUSD: String(await usd.reserve()), reconciled: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
