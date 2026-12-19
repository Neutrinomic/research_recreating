// Installed local regression. Only the exchange is restored from a snapshot.
// The ledger retains every transfer, block and fee throughout the test.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, checkReceipt, installLedgers, memo, nowNs} from './ledgers.mjs';

export const args = () => [null];

async function snapshot({pic, sender, canisterId}, restore) {
  const blob = IDL.Vec(IDL.Nat8);
  const params = {canisterId, sender};
  await pic.stopCanister(params);
  try {
    const type = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const value = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const response = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([type], [value]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], response);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister(params);
  }
}

export async function seed(ctx) {
  const {baseline, pic, canisterId, sender} = ctx;
  const [usd] = await installLedgers(ctx);
  const {asset, unit, fee, initial} = usd;
  const admin = (...args) => ctx.call(baseline, ...args);
  const user = (...args) => ctx.callAs(alice, baseline, ...args);
  const other = (...args) => ctx.callAs(bo, baseline, ...args);
  const status = key => user('transfer_status', key);
  const deadline = async () => await nowNs(pic) + 600_000_000_000n;
  const prepare = async (key, debit = unit) =>
    user('prepare_withdraw', asset, debit - fee, key, await deadline());
  const deposit = 7n * unit;
  const peer = {canisterId: usd.canisterId, sender};
  const outage = async work => {
    await pic.stopCanister(peer);
    try { return await work(); }
    finally { await pic.startCanister(peer); }
  };
  const advance = async ms => {
    await pic.advanceTime(ms);
    await pic.tick(2);
  };
  const settled = async (key, terminal = 4, recovering = false) => {
    for (let i = 0; i < 50; i++) {
      const row = await status(key);
      if (row.status === terminal) return row;
      assert.ok(row.status === 2 || (recovering && row.status === 3),
        'unexpected status ' + row.status + ' on payout ' + key);
      await pic.tick(2);
    }
    assert.fail('No confirmation for payout ' + key);
  };

  assert.equal(await admin('configure', asset, usd.canisterId.toUint8Array()), 0);
  const first = await usd.push(alice, deposit, 1n);
  assert.equal(await user('claim_push', asset, deposit, 1n, first), 0);
  const fundedBlocks = (await usd.blocks()).length;
  // Every genuine payout reduces custody by its amount plus one fee. Count
  // ledger payments independently of how many exchange receipts are visible.
  let custody = deposit, payoutCount = 0, unrelated = 0;
  const length = () => fundedBlocks + payoutCount + unrelated;
  // Create unrelated wallet payments so the proof spans multiple pages.
  // Even the same key, amount, time and beneficiary cannot substitute for
  // an exchange payout when the payer is another account.
  async function walletPayment(key, created) {
    const result = await usd.as(bo).icrc1_transfer({
      from_subaccount: [], to: account(alice), amount: unit - fee, fee: [fee],
      memo: [memo(key)], created_at_time: [created],
    });
    assert.deepEqual(result, {Ok: BigInt(length())});
    unrelated++;
    return result.Ok;
  }
  async function paid(key, debit = unit) {
    const before = await status(key);
    assert.equal(await user('execute_transfer', key), 0);
    const row = await settled(key);
    assert.equal(row.block, BigInt(length()));
    await checkReceipt(usd, row.block, {
      from: canisterId, to: alice, amount: debit - fee, key, created: before.created,
    });
    custody -= debit;
    payoutCount++;
    return row;
  }
  async function wallet(free, locked) {
    const row = (await user('wallet')).assets[asset];
    assert.deepEqual([row.free, row.held, row.locked], [free, 0n, locked]);
  }
  async function audit({locked = 0n, unresolved = 0, unposted = 0n} = {}) {
    const liabilities = custody + unposted;
    await wallet(liabilities - locked, locked);
    const totals = await admin('reserves', asset);
    assert.deepEqual([totals.valid, totals.exact, totals.actual, totals.liabilities],
      [true, unposted === 0n, custody, liabilities]);
    assert.deepEqual([totals.unresolved, totals.locked, totals.fees], [unresolved, locked, 0n]);
    assert.equal(await usd.reserve(), custody);
    const ownerFees = (1n + BigInt(payoutCount)) * fee;
    const external = BigInt(unrelated);
    assert.equal(await usd.balance(alice), initial - custody - ownerFees + external * (unit - fee));
    assert.equal(await usd.balance(bo), initial - external * unit);
    assert.equal(await usd.actor.icrc1_total_supply(), 2n * initial - ownerFees - external * fee);
    assert.equal((await usd.blocks()).length, length());
  }
  await audit();

  const expires = await deadline();
  for (let key = 2n; key <= 48n; key++) {
    assert.equal(await user('prepare_pull', asset, 1n, key, expires), 0);
  }
  assert.equal((await user('my_transfers')).length, 48);
  assert.equal(await user('prepare_pull', asset, 1n, 49n, expires), 7);
  assert.equal(await admin('pause', true), 0);
  await audit();

  // Cancellation followed by two successful withdrawals must not consume
  // the owner's ability to request the next one after ordinary slots run out.
  const cancelled = 51n;
  assert.equal(await prepare(cancelled), 0);
  assert.equal(await user('cancel_transfer', cancelled), 0);
  const retired = [await status(cancelled)];
  assert.equal(retired[0].status, 6);
  await audit();
  for (const key of [52n, 53n]) {
    assert.equal(await prepare(key), 0);
    assert.notEqual(await prepare(key + 1n), 0);
    await audit({locked: unit});
    const receipt = await paid(key);
    retired.push(receipt);
    assert.equal(await user('execute_transfer', key), 0);
    assert.deepEqual(await status(key), receipt);
    await audit();
  }
  async function archived(rows) {
    const active = await user('my_transfers');
    assert.equal(active.length, 49);
    for (const row of rows) {
      const {amount, key, expires} = row;
      assert.equal(active.some(r => r.key === key), false);
      assert.deepEqual(await status(key), row);
      assert.equal((await other('transfer_status', key)).status, 0);
      assert.equal(await user('prepare_withdraw', asset, amount, key, expires), 0);
      assert.equal(await user('prepare_withdraw', asset, amount + 1n, key, expires), 10);
      if (row.status === 4) assert.equal(await user('execute_transfer', key), 0);
      else assert.notEqual(await user('execute_transfer', key), 0);
      assert.deepEqual(await status(key), row);
    }
    assert.deepEqual(await user('my_transfers'), active);
  }
  await archived(retired.slice(0, 2));
  await audit();

  const unknown = async key => {
    assert.equal(await user('execute_transfer', key), 16);
    const row = await status(key);
    assert.deepEqual([row.status, row.attempts], [3, 1]);
    assert.equal(await user('cancel_transfer', key), 9);
    assert.notEqual(await prepare(key + 1n), 0);
    await wallet(custody - unit, unit);
    return row;
  };
  const recover = key => user('recover_transfer', key);
  const progress = async (key, next = 0n, tip = 0n) => {
    const cursor = await user('recovery_progress', key);
    assert.deepEqual([cursor.next, cursor.tip], [next, tip]);
  };
  async function scan(key, unposted) {
    const tip = BigInt(length());
    assert.ok(tip > 16n && tip < 24n, 'expected three pages of ledger history');
    const locked = {locked: unit, unresolved: 1, unposted};
    await progress(key);
    assert.notEqual(await other('recover_transfer', key), 0);
    for (const next of [8n, 16n]) {
      assert.equal(await recover(key), 17);
      await progress(key, next, tip);
      const stranger = await other('recovery_progress', key);
      assert.deepEqual([stranger.next, stranger.tip], [0n, 0n]);
      assert.equal((await status(key)).status, 3);
      await audit(locked);
      if (next === 8n && !unposted) {
        // A temporary gap cannot prove absence. A later unrelated payment
        // must not move the already fixed end of the search.
        await outage(async () => assert.equal(await recover(key), 15));
        await progress(key, next, tip);
        await walletPayment(300n, await nowNs(pic));
        await audit(locked);
      }
    }
    assert.equal(await recover(key), 0);
    const row = await settled(key, unposted ? 4 : 7, true);
    await progress(key);
    await audit();
    return row;
  }
  const dayPlusHour = 25 * 60 * 60 * 1000;
  const missing = 54n;
  for (let key = 200n; key < 212n; key++) await walletPayment(key, await nowNs(pic));
  assert.equal(await prepare(missing), 0);
  const created = (await status(missing)).created;
  const lookalike = await walletPayment(missing, created);
  await checkReceipt(usd, lookalike, {
    from: bo, to: alice, amount: unit - fee, key: missing, created,
  });
  const before = await usd.blocks();
  await outage(async () => {
    await unknown(missing);
    assert.equal(await user('execute_transfer', missing), 16);
    assert.equal((await status(missing)).attempts, 2);
    await advance(dayPlusHour - 56 * 60 * 1000);
    // The intent expired hours ago, but the ledger acceptance window and
    // drift allowance have not both elapsed.
    assert.equal(await recover(missing), 12);
    await progress(missing);
    await wallet(custody - unit, unit);
    await advance(56 * 60 * 1000);
    assert.equal(await recover(missing), 15);
    await wallet(custody - unit, unit);
  });
  assert.deepEqual(await usd.blocks(), before);
  assert.equal(await user('reconcile', missing, lookalike), 15);
  await audit({locked: unit, unresolved: 1});
  retired.push(await scan(missing, 0n));
  assert.notEqual(await user('execute_transfer', missing), 0);
  await audit();

  // Capture an Unknown before a real successful retry. Restoring only the
  // exchange simulates losing the confirmation while the payment survives.
  const found = 55n;
  assert.equal(await prepare(found), 0);
  const pending = await outage(() => unknown(found));
  const point = await snapshot(ctx);
  const posted = await paid(found);
  assert.equal(posted.attempts, 2);
  await audit();
  const finalBlocks = await usd.blocks();
  await snapshot(ctx, point);
  assert.deepEqual(await status(found), pending);
  assert.equal(await recover(found), 12);
  await audit({locked: unit, unresolved: 1, unposted: unit});
  await advance(dayPlusHour);
  assert.equal(await user('cancel_transfer', found), 9);
  assert.equal(await user('reconcile', found, first), 15);
  await audit({locked: unit, unresolved: 1, unposted: unit});

  const recovered = await scan(found, unit);
  assert.deepEqual([recovered.block, recovered.created], [posted.block, posted.created]);
  retired.push(recovered);
  assert.equal(await user('execute_transfer', found), 0);
  assert.deepEqual(await usd.blocks(), finalBlocks);
  assert.equal(await prepare(56n, custody), 0);
  await paid(56n, custody);
  assert.equal(custody, 0n);
  await archived(retired);
  const old=await user('my_retired_transfers',0n,64);
  assert.deepEqual(old,[...retired].sort((a,b)=>a.key<b.key?-1:1));
  assert.deepEqual(await user('my_retired_transfers',0n,2),old.slice(0,2));
  assert.deepEqual(await user('my_retired_transfers',old[1].key,255),old.slice(2));
  assert.deepEqual(await user('my_retired_transfers',(1n<<64n)-1n,64),[]);
  assert.deepEqual(await other('my_retired_transfers',0n,64),[]);
  await audit();
}
