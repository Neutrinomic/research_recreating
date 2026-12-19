// Populate real local ledgers, hold a completed ledger payment in Takt, and
// restore the same exchange image with outstanding work. See upgrade.md.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from './ledgers.mjs';

const guest = Principal.anonymous();
const USD = 0, BTC = 1, ETH = 2, SOL = 4;
const PREPARED = 1, DISPATCHED = 2, UNCERTAIN = 3, CONFIRMED = 4;
const terminalKey = 400n, sharedKey = 401n, queuedKey = 402n, orderKey = 301n;
const queuedAmount = 10_000_000n;
const deadline = async pic => (await nowNs(pic)) + 600_000_000_000n;

export function args() { return [null]; }

function client(ctx, image, ledgers) {
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const wallet = who => as(who, 'wallet');
  const balance = async (who, asset) => (await wallet(who)).assets[asset];
  const status = (who, key) => as(who, 'transfer_status', key);
  const book = async who => {
    const {now_ns, ...fields} = await as(who, 'book', BTC);
    return fields;
  };
  const settle = async (who, key) => {
    for (let i = 0; i < 50; i++) {
      const row = await status(who, key);
      if (row.status === CONFIRMED) return row;
      assert.equal(row.status, DISPATCHED, 'unexpected transfer state for ' + key);
      await ctx.pic.tick(2);
    }
    assert.fail('Takt did not post the ledger receipt for ' + key);
  };
  return {...ctx, image, ledgers, as, admin, wallet, balance, status, book, settle};
}

async function pull(app, who, asset, amount, key) {
  const ledger = app.ledgers[asset];
  const expires = await deadline(app.pic);
  const before = (await app.balance(who, asset)).free;
  assert.equal(await app.as(who, 'prepare_pull', asset, amount, key, expires), 0);
  const approval = await ledger.approve(who, amount, key, expires);
  assert.equal(await app.as(who, 'execute_transfer', key), 0);
  const row = await app.settle(who, key);
  assert.equal(row.block, approval + 1n);
  assert.equal((await ledger.allowance(who, key)).allowance, 0n);
  assert.equal((await app.balance(who, asset)).free, before + amount);
  await checkReceipt(ledger, row.block, {
    from: who, to: app.canisterId, amount, key, pull: true, created: row.created,
  });
}

// Let the withdrawal leave the exchange, then pause outgoing SDK dispatch.
// The in-flight reply may enqueue its local continuation. The timer that
// posts it must wait. A successful ledger transfer alone cannot clear a lock.
async function interruptSettlement(app) {
  const {pic, canisterId, image, admin, as, status, ledgers} = app;
  const ledger = ledgers[USD];
  const before = await ledger.balance(alice);
  const firstFreeBlock = BigInt((await ledger.blocks()).length);
  assert.equal(await as(alice, 'prepare_withdraw', USD, queuedAmount, queuedKey, await deadline(pic)), 0);
  const method = image.wire.execute_transfer;
  const ticket = await pic.client.submitCall({
    canisterId, sender: alice, method: method.methodName, payload: method.encodeRequest([queuedKey]),
  });
  await pic.tick();
  assert.equal((await status(alice, queuedKey)).status, DISPATCHED);
  assert.equal((await admin('set_dispatch_paused', true)).paused, true);
  const reply = await pic.client.awaitCall(ticket);
  assert.equal(method.decodeResponse(new Uint8Array(reply.body)), 0);
  for (let i = 0; i < 30; i++) {
    await pic.tick(2);
    const paused = await admin('set_dispatch_paused', true);
    assert.ok(paused.paused);
    if (paused.pending_call_callbacks === 0n && paused.pending_timer_callbacks === 0) break;
    assert.ok(i < 29, 'SDK callbacks did not drain before KEEP');
  }
  const queued = await status(alice, queuedKey);
  assert.equal(queued.status, DISPATCHED, 'the local posting must still be queued');
  assert.equal(await ledger.balance(alice), before + queuedAmount);
  await checkReceipt(ledger, firstFreeBlock, {
    from: canisterId, to: alice, amount: queuedAmount, key: queuedKey, created: queued.created,
  });
  return {queued, block: firstFreeBlock};
}

const bid = ['order', BTC, orderKey, 0, 100_000_000n, 10_000_000_000n, 0, 0n];
const pushAmount = 100_000_001n, pushKey = 206n;
const preparedAmount = 20_000_000n, uncertainAmount = 10_000_000n;
const shutdownError = 'Takt shutdown requires drained physical and logical work';

async function audit(app, unclaimed = 0n) {
  const owners = [await app.wallet(alice), await app.wallet(bo)];
  for (const ledger of app.ledgers) {
    const {asset, canisterId} = ledger;
    const entries = owners.map(w => w.assets[asset]);
    for (const entry of entries) {
      assert.deepEqual(Buffer.from(entry.ledger), Buffer.from(canisterId.toUint8Array()));
    }
    const locked = entries[0].locked + entries[1].locked;
    const liabilities = entries.reduce((sum, a) => sum + a.free + a.held, locked);
    const actual = await ledger.reserve();
    const gap = asset === SOL ? unclaimed : 0n;
    assert.equal(actual, liabilities + gap, 'reserve gap for ' + ledger.symbol);
    const report = await app.admin('reserves', asset);
    assert.deepEqual([report.valid, report.asset, report.actual, report.liabilities, report.locked,
      report.fees, report.exact], [true, asset, actual, liabilities, locked, 0n, gap === 0n]);
    const outside = await ledger.balance(alice) + await ledger.balance(bo);
    assert.equal(outside + actual, await ledger.actor.icrc1_total_supply());
  }
}

// Compare every private order and transfer field, including creation and
// expiry timestamps. Only the two live query clocks change across calls.
async function snapshot(app) {
  const rows = [];
  for (const who of [alice, bo]) {
    const {now, ...wallet} = await app.wallet(who);
    rows.push({wallet, book: await app.book(who), transfers: await app.as(who, 'my_transfers')});
  }
  return rows;
}

async function payout(app, owner, key, attempts) {
  const {as, ledgers, status, settle, canisterId} = app;
  const saved = await status(owner, key);
  const ledger = ledgers[saved.asset];
  const before = await ledger.balance(owner);
  const priorLength = (await ledger.blocks()).length;
  assert.equal(await as(owner, 'execute_transfer', key), 0);
  const paid = await settle(owner, key);
  assert.deepEqual([paid.attempts, paid.created, paid.block], [attempts, saved.created, BigInt(priorLength)]);
  await checkReceipt(ledger, paid.block, {
    from: canisterId, to: owner, amount: saved.amount, key, created: saved.created,
  });
  assert.equal(await ledger.balance(owner), before + saved.amount);
  assert.equal(await as(owner, 'execute_transfer', key), 0);
  await app.pic.tick(4);
  assert.deepEqual(await status(owner, key), paid);
  assert.equal((await ledger.blocks()).length, priorLength + 1);
  return paid;
}

export async function seed(ctx) {
  const ledgers = await installLedgers(ctx, [], SOL);
  const app = client(ctx, ctx.baseline, ledgers);
  const {pic, admin, as, balance, status, sender} = app;
  assert.equal(new Set([sender, guest, alice, bo, cy].map(p => p.toText())).size, 5);
  for (const l of ledgers) {
    assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  }
  await pull(app, alice, USD, 250_000_000n, 101n);
  await pull(app, bo, SOL, 1_000_000_001n, 101n);
  await audit(app);

  // The fifth ckSOL block is routed to a ledger-created archive. Leave
  // the transfer unclaimed until after the exchange reopens.
  const sol = ledgers[SOL];
  const index = await sol.push(bo, pushAmount, pushKey);
  const page = await sol.actor.icrc3_get_blocks([{start: index, length: 1n}]);
  assert.deepEqual([page.blocks.length, page.archived_blocks.length], [0, 1]);
  await checkReceipt(sol, index, {from: bo, to: ctx.canisterId, amount: pushAmount, key: pushKey});

  const expires = await deadline(pic);
  assert.equal(await as(alice, 'prepare_withdraw', USD, 5_000_000n, terminalKey, expires), 0);
  const terminal = await payout(app, alice, terminalKey, 1);
  assert.equal(await as(alice, ...bid), 0);
  assert.equal(await as(alice, 'prepare_withdraw', USD, preparedAmount, sharedKey, expires), 0);
  assert.equal(await as(bo, 'prepare_withdraw', SOL, uncertainAmount, sharedKey, expires), 0);

  // A stopped peer cannot confirm the send. Keep Bo's full debit locked,
  // even though this fixture independently knows the ledger did not pay.
  const peer = {canisterId: sol.canisterId, sender};
  const prior = await sol.balance(bo);
  await pic.stopCanister(peer);
  try {
    assert.equal(await as(bo, 'execute_transfer', sharedKey), 16);
  } finally {
    await pic.startCanister(peer);
  }
  assert.equal(await sol.balance(bo), prior);
  assert.equal((await status(alice, sharedKey)).status, PREPARED);
  assert.equal((await status(bo, sharedKey)).status, UNCERTAIN);
  const aliceUSD = await balance(alice, USD);
  assert.deepEqual([aliceUSD.free, aliceUSD.held, aliceUSD.locked],
    [124_898_000n, 100_100_000n, preparedAmount + ledgers[USD].fee]);
  assert.equal((await balance(bo, SOL)).locked, uncertainAmount + sol.fee);
  await assert.rejects(as(alice, 'pause', true), /controller required/);
  assert.equal(await admin('pause', true), 0);
  await audit(app, pushAmount);

  const state = {ledgers, expires, terminal, index};
  if (ctx.expectedRejection) {
    assert.equal(ctx.expectedRejection, shutdownError);
    state.interruption = await interruptSettlement(app);
    assert.equal((await balance(alice, USD)).locked, preparedAmount + queuedAmount + 2n * ledgers[USD].fee);
  } else {
    await assert.rejects(as(bo, 'set_dispatch_paused', true), /controller required/);
    const drained = await admin('set_dispatch_paused', true);
    assert.deepEqual([drained.paused, drained.pending_call_callbacks, drained.pending_timer_callbacks],
      [true, 0n, 0]);
  }
  state.saved = await snapshot(app);
  state.blocks = (await ledgers[USD].blocks()).length;
  return state;
}

export async function verify(ctx) {
  const {ledgers, saved, terminal, expires, index, blocks} = ctx.state;
  assert.equal(ctx.step, 1);
  assert.equal(ctx.baseline.wasmSha256, ctx.current.wasmSha256, 'same-image rehearsal');
  const old = client(ctx, ctx.baseline, ledgers);
  const app = client(ctx, ctx.current, ledgers);
  const {admin, as, status, wallet, balance} = app;
  assert.deepEqual(await snapshot(old), saved);
  assert.deepEqual(await snapshot(app), saved);
  // SDK dispatch reopens automatically. The independent trading pause stays.
  assert.equal((await wallet(alice)).paused, true);
  await audit(app, pushAmount);
  assert.equal(await admin('configure', USD, ledgers[SOL].canisterId.toUint8Array()), 10);
  assert.equal(await as(alice, 'prepare_pull', ETH, 1n, 500n, expires), 3);
  assert.equal(await as(alice, 'order', BTC, 302n, ...bid.slice(3)), 3);
  assert.equal(await as(bo, 'cancel', orderKey), 8);
  assert.equal(await as(cy, 'execute_transfer', sharedKey), 4);
  assert.deepEqual(await as(cy, 'my_transfers'), []);
  assert.equal(await as(bo, 'cancel_transfer', sharedKey), 9);
  assert.equal(await as(bo, 'reconcile', sharedKey, index), 15);
  assert.equal(await as(alice, 'prepare_withdraw', USD, preparedAmount + 1n, sharedKey, expires), 10);
  assert.equal(await as(alice, 'prepare_withdraw', USD, 125_000_000n, 404n, expires), 6);
  assert.equal(await old.as(alice, 'execute_transfer', terminalKey), 0);
  await ctx.pic.tick(4);
  assert.deepEqual(await status(alice, terminalKey), terminal);
  assert.equal((await ledgers[USD].blocks()).length, blocks);
  assert.deepEqual(await snapshot(app), saved);

  // Owner cancellation only releases order collateral. A prepared send and
  // a dated retry can then complete with new Takt work while trading is paused.
  assert.equal(await as(alice, 'cancel', orderKey), 0);
  assert.equal(await old.as(alice, 'cancel', orderKey), 0);
  const unlocked = await balance(alice, USD);
  assert.deepEqual([unlocked.free, unlocked.held, unlocked.locked], [224_998_000n, 0n, 20_001_000n]);
  await payout(app, alice, sharedKey, 1);
  await payout(app, bo, sharedKey, 2);
  assert.equal((await old.balance(alice, USD)).locked, 0n);
  assert.equal((await old.balance(bo, SOL)).locked, 0n);
  await audit(app, pushAmount);

  const claim = ['claim_push', SOL, pushAmount, pushKey, index];
  assert.equal(await as(alice, ...claim), 15);
  assert.equal(await as(bo, ...claim), 0);
  assert.equal(await old.as(bo, ...claim), 0);
  assert.equal(await as(bo, 'claim_push', SOL, pushAmount, pushKey + 1n, index), 15);
  assert.equal((await old.balance(bo, SOL)).free, 1_089_995_002n);
  await audit(app);

  assert.equal(await admin('pause', false), 0);
  const amount = ledgers[ETH].unit + 1n;
  await pull(app, alice, ETH, amount, 500n);
  assert.equal((await old.balance(alice, ETH)).free, amount);
  await audit(old);
  return 'Paused KEEP retained a live order, a prepared payout and an uncertain debit. Both payouts settled once, the archived push was credited once and a fresh ckETH pull reconciled.';
}

// The exchange requires fully drained Takt work. The CLI separately checks
// that the rejected upgrade preserved the installed module and stable memory.
export async function rollback(ctx) {
  const {saved, ledgers, blocks, interruption: {queued, block}} = ctx.state;
  const app = client(ctx, ctx.baseline, ledgers);
  const {as, admin, status, balance} = app;
  await ctx.pic.tick(8);
  assert.deepEqual(await snapshot(app), saved);
  assert.equal(await as(alice, 'cancel_transfer', queuedKey), 9);
  assert.equal(await as(alice, 'execute_transfer', queuedKey), 9);
  assert.deepEqual(await status(alice, queuedKey), queued);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  const posted = await app.settle(alice, queuedKey);
  assert.deepEqual({...posted}, {...queued, status: CONFIRMED, block});
  assert.equal((await app.wallet(alice)).paused, true);
  assert.equal((await balance(alice, USD)).locked, preparedAmount + ledgers[USD].fee);
  assert.equal((await status(bo, sharedKey)).status, UNCERTAIN);
  assert.equal(await as(alice, 'execute_transfer', queuedKey), 0);
  await ctx.pic.tick(4);
  assert.equal((await ledgers[USD].blocks()).length, blocks);
  await audit(app, pushAmount);
  return 'Rejected KEEP retained the paid but unposted withdrawal. Manual SDK resume posted that block once, leaving the other locks and trading pause intact.';
}
