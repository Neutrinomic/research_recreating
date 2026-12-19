// Standalone PocketIC scenario using the directory layout in paths.sh.
// Snapshots inject two independent faults into these disposable canisters.
// No peer is rewound during the history scan or after a payout dispatch
// in the shortage case.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {
  account, alice, bo, checkReceipt, guardedWallet, installLedgers, memo, nowNs,
} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

async function stopped({pic, sender}, canisterId, work) {
  const peer = {canisterId, sender};
  await pic.stopCanister(peer);
  try { return await work(); }
  finally { await pic.startCanister(peer); }
}

async function snapshot(ctx, canisterId, restore) {
  const {pic, sender} = ctx;
  return stopped(ctx, canisterId, async () => {
    const blob = IDL.Vec(IDL.Nat8);
    const input = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const request = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [request]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  });
}

export async function seed(ctx) {
  const {pic, baseline, canisterId} = ctx;
  const [usd, btc] = await installLedgers(ctx);
  const {asset, unit, fee, initial} = usd;
  const admin = (...args) => ctx.call(baseline, ...args);
  const call = who => (...args) => ctx.callAs(who, baseline, ...args);
  const a = call(alice), b = call(bo);
  const status = key => a('transfer_status', key);
  const deadline = async () => await nowNs(pic) + 600_000_000_000n;
  const wallet = async (customer, free, locked, frozen = false, paused = frozen) => {
    const w = await guardedWallet(customer);
    const row = w.assets[asset];
    assert.deepEqual([row.free, row.held, row.locked, row.frozen, w.paused],
      [free, 0n, locked, frozen, paused]);
    assert.equal(w.assets[btc.asset].frozen, false);
  };
  // Only call this when an actual audit is intended. A failed retry must
  // be seen to freeze withdrawals independently of the balance observer.
  const audit = async (actual, liabilities, debit, frozen = false, paused = frozen) => {
    assert.equal(await usd.reserve(), actual);
    const r = await admin('reserve_status', asset);
    assert.deepEqual([r.asset, r.valid, r.exact, r.actual, r.liabilities],
      [asset, true, actual === liabilities, actual, liabilities]);
    assert.deepEqual([r.unresolved, r.in_flight_debit, r.locked, r.floor, r.fees, r.pending_pushes],
      [debit ? 1 : 0, debit, debit, liabilities - debit, 0n, 0]);
    assert.deepEqual([r.frozen, r.paused], [frozen, paused]);
  };
  const posted = async (customer, key) => {
    for (let i = 0; i < 50; i++) {
      const r = await customer('transfer_status', key);
      if (r.status === 4) return r;
      assert.ok(r.status === 2 || r.status === 3);
      if (i === 4) await pic.advanceTime(2000);
      await pic.tick(2);
    }
    assert.fail('No local confirmation for key ' + key);
  };
  const uncertain = async (key, gross) => {
    assert.equal(await a('prepare_withdraw', asset, gross - fee, key, await deadline()), 0);
    const ticket = await status(key);
    assert.deepEqual([ticket.status, ticket.attempts, ticket.amount, ticket.fee],
      [1, 0, gross - fee, fee]);
    await stopped(ctx, usd.canisterId, async () => {
      assert.equal(await a('execute_transfer', key), 16);
    });
    const first = await status(key);
    assert.deepEqual({...first}, {...ticket, status: 3, attempts: 1});
    return first;
  };
  for (const ledger of [usd, btc]) {
    assert.equal(await admin('configure', ledger.asset, ledger.canisterId.toUint8Array()), 0);
  }
  const funded = 5n * unit;
  const first = await usd.push(alice, funded, 1n);
  assert.equal(await a('claim_push', asset, funded, 1n, first), 0);
  const other = await btc.push(bo, btc.unit, 1n);
  assert.equal(await b('claim_push', btc.asset, btc.unit, 1n, other), 0);

  // The ledger pays Alice on retry. Restoring only the exchange to the
  // uncertain point models loss of the local result after ledger commit.
  const lost = await uncertain(2n, unit);
  const point = await snapshot(ctx, canisterId);
  assert.equal(await a('execute_transfer', 2n), 0);
  const paid = await posted(a, 2n);
  assert.equal(paid.attempts, 2);
  await checkReceipt(usd, paid.block, {
    from: canisterId, to: alice, amount: unit - fee, key: 2n, created: lost.created,
  });
  await snapshot(ctx, canisterId, point);
  assert.deepEqual(await status(2n), lost);
  await wallet(a, funded - unit, unit);
  await audit(funded - unit, funded, unit);

  // Bo sends exactly the gross debit without claiming it. The aggregate
  // now matches even though the two individual transactions are unposted.
  const offset = await usd.push(bo, unit, 2n);
  assert.equal(offset, paid.block + 1n);
  await checkReceipt(usd, offset, {from: bo, to: canisterId, amount: unit, key: 2n});
  const offsetHistory = await usd.blocks();
  await audit(funded, funded, unit);
  assert.deepEqual(await status(2n), lost);
  assert.equal((await b('transfer_status', 2n)).status, 0);
  await wallet(a, funded - unit, unit);
  await wallet(b, 0n, 0n);
  assert.equal(await a('reconcile', 2n, offset), 15);
  assert.deepEqual(await status(2n), lost);
  assert.equal(await a('reconcile', 2n, paid.block), 0);
  const reconciled = await posted(a, 2n);
  assert.deepEqual({...reconciled}, {...lost, status: 4, block: paid.block});
  await audit(funded, funded - unit, 0n);
  await wallet(b, 0n, 0n);
  assert.equal(await b('claim_push', asset, unit, 2n, offset), 0);
  assert.equal(await b('claim_push', asset, unit, 2n, offset), 0);
  assert.equal(await a('execute_transfer', 2n), 0);
  await audit(funded, funded, 0n);
  await wallet(a, funded - unit, 0n);
  await wallet(b, unit, 0n);
  assert.deepEqual(await usd.blocks(), offsetHistory);
  assert.equal(await usd.balance(alice), initial - funded + unit - 2n * fee);
  assert.equal(await usd.balance(bo), initial - unit - fee);

  // Independently remove the backing of a newly confirmed deposit on the
  // local ledger before dispatch. Retain the exact request for restoration.
  const beforeDeposit = await snapshot(ctx, usd.canisterId);
  const gross = 10n * unit, total = funded + gross;
  assert.equal(await a('prepare_push', asset, gross, 3n, await deadline()), 0);
  const ticket = await status(3n);
  const fund = async () => {
    const result = await usd.as(alice).icrc1_transfer({
      from_subaccount: [], to: account(canisterId), amount: gross, fee: [fee],
      memo: [memo(3n)], created_at_time: [ticket.created],
    });
    assert.ok('Ok' in result);
    await checkReceipt(usd, result.Ok, {
      from: alice, to: canisterId, amount: gross, key: 3n, created: ticket.created,
    });
    return result.Ok;
  };
  const depositBlock = await fund();
  assert.equal(await a('claim_push', asset, gross, 3n, depositBlock), 0);
  const credit = await status(3n);
  assert.equal(credit.status, 4);
  await audit(total, total, 0n);
  await snapshot(ctx, usd.canisterId, beforeDeposit);
  assert.deepEqual(await usd.blocks(), offsetHistory);
  assert.deepEqual(await status(3n), credit);

  // A stopped first send creates uncertainty. At 5 held against 15 owed,
  // the possible 10 debit exactly explains the difference. Only the retry
  // encounters InsufficientFunds. Observe its latch before the next audit.
  const original = await uncertain(4n, gross);
  await audit(funded, total, gross);
  await wallet(a, funded - unit, gross);
  const beforeRetry = await usd.balance(alice);
  assert.equal(await a('execute_transfer', 4n), 16);
  const failed = await status(4n);
  assert.deepEqual({...failed}, {...original, attempts: 2});
  await wallet(a, funded - unit, gross, true);
  await wallet(b, unit, 0n, true);
  assert.equal(await usd.balance(alice), beforeRetry);
  assert.deepEqual(await usd.blocks(), offsetHistory);
  await audit(funded, total, gross, true);
  assert.equal(await a('cancel_transfer', 4n), 9);
  assert.equal(await a('execute_transfer', 4n), 18);
  assert.equal(await b('prepare_withdraw', asset, unit - fee, 3n, await deadline()), 18);
  assert.equal((await b('transfer_status', 3n)).status, 0);
  assert.equal(await admin('repair_reserve', asset), 9);
  assert.equal(await admin('pause', false), 18);
  assert.deepEqual(await status(4n), failed);

  // Bo can still exit in full on the independently solvent BTC ledger.
  const net = btc.unit - btc.fee;
  assert.equal(await b('prepare_withdraw', btc.asset, net, 4n, await deadline()), 0);
  assert.equal(await b('execute_transfer', 4n), 0);
  const healthy = await posted(b, 4n);
  assert.equal(healthy.attempts, 1);
  await checkReceipt(btc, healthy.block, {
    from: canisterId, to: bo, amount: net, key: 4n, created: healthy.created,
  });
  assert.equal(await btc.balance(bo), btc.initial - 2n * btc.fee);
  assert.equal(await btc.reserve(), 0n);
  const backup = await admin('reserve_status', btc.asset);
  assert.deepEqual([backup.valid, backup.exact, backup.liabilities, backup.frozen, backup.paused],
    [true, true, 0n, false, true]);
  await wallet(a, funded - unit, gross, true);
  assert.deepEqual(await status(4n), failed);

  // Replay the missing fixture deposit once at its original index. An
  // exact audit still cannot close the open instruction or lift the latch.
  assert.equal(await fund(), depositBlock);
  assert.equal(await a('claim_push', asset, gross, 3n, depositBlock), 0);
  assert.deepEqual(await status(3n), credit);
  const restored = await usd.blocks();
  assert.equal(restored.length, offsetHistory.length + 1);
  assert.ok(restored.length <= 8);
  await audit(total, total, gross, true);
  await wallet(a, funded - unit, gross, true);
  assert.equal(await admin('repair_reserve', asset), 9);
  assert.equal(await a('recover_transfer', 4n), 12);
  await pic.advanceTime(25 * 60 * 60 * 1000);
  await pic.tick(2);
  assert.equal(await a('recover_transfer', 4n), 0);
  assert.deepEqual({...await status(4n)}, {...failed, status: 7});
  assert.equal(await a('recover_transfer', 4n), 0);
  assert.equal(await a('execute_transfer', 4n), 13);
  await wallet(a, total - unit, 0n, true);
  await wallet(b, unit, 0n, true);
  await audit(total, total, 0n, true);
  assert.equal(await admin('pause', false), 18);
  assert.equal(await admin('repair_reserve', asset), 0);
  await wallet(a, total - unit, 0n, false, true);
  assert.equal(await admin('pause', false), 0);
  await audit(total, total, 0n);
  assert.deepEqual(await usd.blocks(), restored);
  assert.equal(await usd.balance(alice), initial - total + unit - 3n * fee);
  assert.equal(await usd.balance(bo), initial - unit - fee);
  assert.equal(await usd.actor.icrc1_total_supply(), 2n * initial - 4n * fee);
  console.log(JSON.stringify({offsetMatchedTotals: true, retryAttempts: failed.attempts,
    releasedGross: String(gross), absenceStatus: 7, healthyExit: String(net)}));
}
