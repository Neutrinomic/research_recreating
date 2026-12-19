// Test-only recovery with asymmetric state loss. Snapshots belong exclusively
// to the disposable exchange that cdk-rsx installed for this scenario.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, installLedgers, nowNs, checkReceipt} from './ledgers.mjs';

export const args = () => [null];
const blob = IDL.Vec(IDL.Nat8);

async function snapshot({pic, sender, canisterId}, restore) {
  const params = {canisterId, sender};
  await pic.stopCanister(params);
  try {
    const input = restore
      ? IDL.Record({canister_id: IDL.Principal, snapshot_id: blob})
      : IDL.Record({canister_id: IDL.Principal, replace_snapshot: IDL.Opt(blob)});
    const record = restore
      ? {canister_id: canisterId, snapshot_id: restore}
      : {canister_id: canisterId, replace_snapshot: []};
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [record]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length > 0);
      return id;
    }
  } finally {
    await pic.startCanister(params);
  }
}

export async function seed(ctx) {
  const {pic, canisterId, baseline, call, callAs} = ctx;
  const [ledger] = await installLedgers(ctx);
  const admin = (...args) => call(baseline, ...args);
  const user = (...args) => callAs(alice, baseline, ...args);
  const status = key => user('transfer_status', key);
  const account = async () => (await user('wallet')).assets[ledger.asset];
  assert.equal(await admin('configure', ledger.asset, ledger.canisterId.toUint8Array()), 0);
  const execute = async key => {
    assert.equal(await user('execute_transfer', key), 0);
    for (let i = 0; i < 30; i++) {
      const receipt = await status(key);
      if (receipt.status === 4) return receipt;
      assert.equal(receipt.status, 2);
      // Ticking under a frozen wall clock advances only nanoseconds.
      // Let the scheduler deliver a delayed local posting after restore.
      // Never re-send the ledger call or replace the dated request here.
      if (i === 4) {
        const pending = (await user('transfer_inbox')).find(x => x.receipt.key === key);
        assert.deepEqual([pending.posting, pending.retry], [1, false]);
        await pic.advanceTime(2000);
      }
      await pic.tick(2);
    }
    assert.fail('Settlement not posted after ledger response');
  };

  for (const [pull, key, amount] of [[true, 501n, 250_000_000n], [false, 502n, 80_000_001n]]) {
    const expires = await nowNs(pic) + 600_000_000_000n;
    const method = pull ? 'prepare_pull' : 'prepare_withdraw';
    assert.equal(await user(method, ledger.asset, amount, key, expires), 0);
    if (pull) await ledger.approve(alice, amount, key, expires);
    const prepared = await status(key);
    assert.equal(prepared.status, 1);
    const held = await account();
    const before = await ledger.blocks();
    const point = await snapshot(ctx);
    const paid = await execute(key);
    const committed = await account();
    const reserve = await ledger.reserve();
    const wallet = await ledger.balance(alice);
    const finalBlocks = await ledger.blocks();
    assert.equal(finalBlocks.length, before.length + 1);
    assert.equal(paid.block, BigInt(before.length));
    await checkReceipt(ledger, paid.block, {
      from: pull ? alice : canisterId, to: pull ? canisterId : alice,
      key, amount, pull, created: prepared.created,
    });

    // Restore only the exchange. A real ledger transaction and its fees have
    // survived. The historical block cannot disappear with the local receipt.
    await snapshot(ctx, point);
    assert.deepEqual(await status(key), prepared);
    assert.deepEqual(await account(), held);
    assert.equal(await ledger.reserve(), reserve);
    assert.equal(await ledger.balance(alice), wallet);
    if (pull) assert.equal((await ledger.allowance(alice, key)).allowance, 0n);
    // Measure the discrepancy independently. Alice is the only customer,
    // and there are no trading fees. The restored image incorrectly labels
    // the paid withdrawal as never sent. A pre-retry audit would freeze it.
    // This artificial rollback has no competing cancellation, audit or
    // other controller action before the original dated call is retried.
    assert.equal(reserve - (held.free + held.held + held.locked), pull ? amount : -(amount + ledger.fee));
    if (pull) {
      const surplus = await admin('reserve_status', ledger.asset);
      assert.deepEqual([surplus.valid, surplus.exact, surplus.actual - surplus.liabilities,
        surplus.frozen, surplus.paused], [true, false, amount, false, false]);
    }

    // Replaying the original dated transfer must recover its earlier block
    // through the ledger's Duplicate reply, not perform a second transfer.
    const recovered = await execute(key);
    assert.deepEqual(recovered, paid);
    assert.deepEqual(await account(), committed);
    assert.deepEqual(await ledger.blocks(), finalBlocks);
    assert.equal(await ledger.balance(alice), wallet);
    const audit = await admin('reserve_status', ledger.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.floor, audit.in_flight_debit,
      audit.frozen, audit.paused], [true, true, reserve, reserve, 0n, false, false]);
  }
}
