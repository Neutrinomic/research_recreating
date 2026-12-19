import {guardedWallet} from './ledgers.mjs';
// Fresh PocketIC fixture. Only the disposable ledger is rolled back, so the
// exchange retains a confirmed customer liability after its backing disappears.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, checkReceipt, installLedgers, memo, nowNs} from './ledgers.mjs';

export const args = () => [null];

async function stopped({pic, sender}, {canisterId}, work) {
  const peer = {canisterId, sender};
  await pic.stopCanister(peer);
  try { return await work(); }
  finally { await pic.startCanister(peer); }
}

async function ledgerSnapshot(ctx, ledger, restore) {
  const {pic, sender} = ctx;
  const {canisterId} = ledger;
  assert.notEqual(canisterId.toText(), ctx.canisterId.toText());
  return stopped(ctx, ledger, async () => {
    const blob = IDL.Vec(IDL.Nat8);
    const input = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const record = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [record]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  });
}

export async function seed(ctx) {
  const {pic, baseline} = ctx;
  const [usd, btc] = await installLedgers(ctx);
  const {asset, unit, fee, initial} = usd;
  const admin = (...args) => ctx.call(baseline, ...args);
  const user = (...args) => ctx.callAs(alice, baseline, ...args);
  const other = (...args) => ctx.callAs(bo, baseline, ...args);
  const status = key => user('transfer_status', key);
  const deadline = async () => await nowNs(pic) + 600_000_000_000n;
  const wallet = async (paused, free, locked, frozen = false, customer = user) => {
    const view = await guardedWallet(customer);
    const row = view.assets[asset];
    assert.deepEqual([view.paused, row.free, row.held, row.locked, row.frozen],
      [paused, free, 0n, locked, frozen]);
    assert.equal(view.assets[btc.asset].frozen, false);
  };
  const audit = async (actual, liabilities, locked, {
    pending = 0, debit = 0n, frozen = false, paused = frozen,
  } = {}) => {
    assert.equal(await usd.reserve(), actual);
    const row = await admin('reserve_status', asset);
    assert.deepEqual([row.asset, row.valid, row.exact, row.actual, row.liabilities],
      [asset, true, actual === liabilities, actual, liabilities]);
    assert.deepEqual([row.locked, row.unresolved, row.fees, row.pending_pushes],
      [locked, debit ? 1 : 0, 0n, pending]);
    assert.deepEqual([row.floor, row.in_flight_debit, row.frozen, row.paused],
      [liabilities - debit, debit, frozen, paused]);
  };
  for (const ledger of [usd, btc]) {
    assert.equal(await admin('configure', ledger.asset, ledger.canisterId.toUint8Array()), 0);
  }

  // Both errors concern Alice's wallet. The second approval covers the full
  // debit, but its own fee leaves the payer short by exactly one fee.
  for (const [key, amount] of [[1n, unit], [2n, initial - fee]]) {
    const expires = await deadline();
    assert.equal(await user('prepare_pull', asset, amount, key, expires), 0);
    if (key === 1n) {
      assert.equal((await usd.allowance(alice, key)).allowance, 0n);
      assert.ok(await usd.balance(alice) >= amount + fee);
    } else {
      await usd.approve(alice, amount, key, expires);
      assert.equal((await usd.allowance(alice, key)).allowance, amount + fee);
      assert.equal(await usd.balance(alice), amount);
    }
    const blocks = await usd.blocks();
    assert.equal(await user('execute_transfer', key), 11);
    assert.equal((await status(key)).status, 5);
    await wallet(false, 0n, 0n);
    assert.deepEqual(await usd.blocks(), blocks);
  }

  // Keep enough backing in the snapshot to pay Bo in full. If the guard
  // only checks the amount requested, Bo could drain Alice's remaining cover.
  const share = 2n * unit, deposit = 3n * unit, total = share + deposit;
  const bBlock = await usd.push(bo, share, 1n);
  assert.equal(await other('claim_push', asset, share, 1n, bBlock), 0);
  const before = await usd.blocks();
  const point = await ledgerSnapshot(ctx, usd);
  const block = await usd.push(alice, deposit, 3n);
  assert.equal(await user('claim_push', asset, deposit, 3n, block), 0);
  const confirmed = await status(3n);
  assert.equal(confirmed.status, 4);
  await wallet(false, deposit, 0n);

  // The pending push is a separate, unposted credit. Even at exact backing
  // this intent must be resolved before the controller can clear a freeze.
  assert.equal(await other('prepare_push', asset, unit, 2n, await deadline()), 0);
  const ticket = await other('transfer_status', 2n);
  const pushTicket = async () => {
    const result = await usd.as(bo).icrc1_transfer({
      from_subaccount: [], to: account(ctx.canisterId), amount: unit, fee: [fee],
      memo: [memo(ticket.key)], created_at_time: [ticket.created],
    });
    assert.ok('Ok' in result);
    return result.Ok;
  };

  // These locks include the ledger fees. Neither ticket has ever been sent.
  assert.equal(await user('prepare_withdraw', asset, deposit - fee, 4n, await deadline()), 0);
  assert.equal(await other('prepare_withdraw', asset, unit - fee, 3n, await deadline()), 0);
  const prepared = await status(4n);
  const bPrepared = await other('transfer_status', 3n);
  assert.deepEqual([prepared.status, prepared.attempts, bPrepared.status, bPrepared.attempts], [1, 0, 1, 0]);
  const locked = deposit + unit;
  await audit(total, total, locked, {pending: 1});
  const btcBlock = await btc.push(alice, btc.unit, 10n);
  assert.equal(await user('claim_push', btc.asset, btc.unit, 10n, btcBlock), 0);
  await ledgerSnapshot(ctx, usd, point);
  assert.deepEqual(await usd.blocks(), before);
  assert.deepEqual(await status(3n), confirmed);
  await wallet(false, 0n, deposit);
  await audit(share, total, locked, {pending: 1, frozen: true});
  await wallet(true, 0n, deposit, true);
  await wallet(true, unit, unit, true, other);
  assert.equal(await user('prepare_pull', asset, unit, 5n, await deadline()), 3);
  assert.equal(await other('prepare_withdraw', asset, unit - fee, 4n, await deadline()), 18);
  assert.equal((await other('transfer_status', 4n)).status, 0);
  assert.equal(await other('execute_transfer', 3n), 18);
  assert.equal(await user('execute_transfer', 4n), 18);
  assert.deepEqual(await status(4n), prepared);
  assert.deepEqual(await other('transfer_status', 3n), bPrepared);
  assert.deepEqual(await usd.blocks(), before);
  await assert.rejects(user('pause', false), /controller required/);
  await assert.rejects(user('repair_reserve', asset), /controller required/);
  assert.equal(await admin('repair_reserve', asset), 9);
  assert.equal(await admin('pause', true), 0);
  assert.equal(await admin('pause', true), 0);
  assert.equal(await admin('pause', false), 18);

  // The independently solvent ledger still services a full withdrawal.
  // Check its actual recipient, block and balance with the USD latch live.
  const net = btc.unit - btc.fee;
  assert.equal(await user('prepare_withdraw', btc.asset, net, 11n, await deadline()), 0);
  assert.equal(await user('execute_transfer', 11n), 0);
  let paid = await status(11n);
  for (let i = 0; i < 50 && paid.status === 2; i++) {
    await pic.tick(2);
    paid = await status(11n);
  }
  assert.deepEqual([paid.status, paid.attempts], [4, 1]);
  await checkReceipt(btc, paid.block, {
    from: ctx.canisterId, to: alice, amount: net, key: 11n, created: paid.created,
  });
  assert.equal(await btc.balance(alice), btc.initial - 2n * btc.fee);
  assert.equal(await btc.reserve(), 0n);
  const backup = await admin('reserve_status', btc.asset);
  assert.deepEqual([backup.valid, backup.exact, backup.actual, backup.liabilities,
    backup.frozen, backup.paused], [true, true, 0n, 0n, false, true]);
  await wallet(true, 0n, deposit, true);
  assert.deepEqual(await usd.blocks(), before);

  // Replenishment alone leaves the pending push and the freeze intact.
  assert.equal(await usd.push(alice, deposit, 3n), block);
  await audit(total, total, locked, {pending: 1, frozen: true});
  assert.equal(await admin('repair_reserve', asset), 9);
  const pushBlock = await pushTicket();
  const funded = total + unit;
  await audit(funded, total, locked, {pending: 1, frozen: true});
  assert.equal(await admin('repair_reserve', asset), 9);
  assert.equal(await other('claim_push', asset, unit, ticket.key, pushBlock), 0);
  await audit(funded, funded, locked, {frozen: true});
  assert.equal(await admin('pause', false), 18);
  assert.equal(await admin('repair_reserve', asset), 0);
  await audit(funded, funded, locked, {paused: true});
  await wallet(true, 0n, deposit);
  assert.equal(await user('prepare_pull', asset, unit, 5n, await deadline()), 3);
  assert.equal(await admin('pause', false), 0);
  await wallet(false, 0n, deposit);
  assert.equal(await other('cancel_transfer', 3n), 0);
  await wallet(false, share + unit, 0n, false, other);

  // A second rollback occurs only after repair and reopening. No intervening
  // audit can trigger this pause. The ledger refuses Alice's full debit.
  await ledgerSnapshot(ctx, usd, point);
  assert.equal(await user('execute_transfer', 4n), 11);
  const refused = await status(4n);
  assert.deepEqual([refused.status, refused.attempts], [5, 1]);
  await wallet(true, deposit, 0n, true);
  assert.equal(await user('execute_transfer', 4n), 13);
  assert.deepEqual(await status(4n), refused);
  assert.deepEqual(await usd.blocks(), before);
  assert.equal(await admin('pause', false), 18);
  assert.equal(await admin('repair_reserve', asset), 9);
  assert.equal(await usd.push(alice, deposit, 3n), block);
  assert.equal(await pushTicket(), pushBlock);
  assert.equal(await admin('repair_reserve', asset), 0);
  await wallet(true, deposit, 0n);
  assert.equal(await admin('pause', false), 0);

  // A transport failure leaves a potentially paid gross debit. Only this
  // amount may explain a shortfall. Failed balance reads provide no proof.
  const gross = unit, floor = funded - gross;
  assert.equal(await user('prepare_withdraw', asset, gross - fee, 6n, await deadline()), 0);
  await stopped(ctx, usd, async () => {
    assert.equal(await user('execute_transfer', 6n), 16);
    assert.equal((await status(6n)).status, 3);
    assert.equal((await admin('reserve_status', asset)).valid, false);
    await wallet(false, deposit - gross, gross);
  });
  const uncertain = await status(6n);
  await ledgerSnapshot(ctx, usd, point);
  // The gross debit, including its fee, explains equality at the floor.
  await usd.push(bo, floor - share, 7n);
  await audit(floor, funded, gross, {debit: gross});
  await wallet(false, deposit - gross, gross);

  // Repeat with one atom missing. Replenishing custody without a claim
  // must not reopen an existing freeze, even when the totals match.
  await ledgerSnapshot(ctx, usd, point);
  await usd.push(bo, floor - share - 1n, 7n);
  await audit(floor - 1n, funded, gross, {debit: gross, frozen: true});
  await usd.push(bo, 1n, 8n);
  await audit(floor, funded, gross, {debit: gross, frozen: true});
  assert.equal(await admin('repair_reserve', asset), 9);
  await usd.push(bo, gross, 9n);
  await audit(funded, funded, gross, {debit: gross, frozen: true});
  assert.equal(await admin('repair_reserve', asset), 9);
  assert.equal(await admin('pause', false), 18);
  const frozenBlocks = await usd.blocks();
  assert.equal(await user('execute_transfer', 6n), 18);
  assert.equal(await user('cancel_transfer', 6n), 9);
  assert.deepEqual(await status(6n), uncertain);
  await wallet(true, deposit - gross, gross, true);
  assert.deepEqual(await usd.blocks(), frozenBlocks);

  // A frozen asset still accepts evidence. The stopped ledger received no
  // withdrawal. Its complete history fits in one page after the send window.
  assert.equal(await user('recover_transfer', 6n), 12);
  await pic.advanceTime(25 * 60 * 60 * 1000);
  await pic.tick(2);
  assert.equal(await user('recover_transfer', 6n), 0);
  assert.equal((await status(6n)).status, 7);
  await wallet(true, deposit, 0n, true);
  await audit(funded, funded, 0n, {frozen: true});
  assert.equal(await admin('repair_reserve', asset), 0);
  await wallet(true, deposit, 0n);
  assert.equal(await admin('pause', false), 0);
  await wallet(false, deposit, 0n);
  await wallet(false, share + unit, 0n, false, other);
  assert.deepEqual(await usd.blocks(), frozenBlocks);
}
