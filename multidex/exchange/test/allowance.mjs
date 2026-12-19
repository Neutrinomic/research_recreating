// Cancelling an exchange intent and revoking a wallet's ICRC-2 allowance
// are independent operations. Only the payer can sign the latter.
import assert from 'node:assert/strict';
import {alice, bo, installLedgers, memo, nowNs, spender} from './ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {pic, canisterId, baseline, call, callAs} = ctx;
  const [ledger] = await installLedgers(ctx);
  const admin = (...args) => call(baseline, ...args);
  const user = (...args) => callAs(alice, baseline, ...args);
  const seconds = 1_000_000_000n;
  const {asset, fee, unit} = ledger;
  assert.equal(await admin('configure', asset, ledger.canisterId.toUint8Array()), 0);
  const initial = await ledger.balance(alice);
  const supply = await ledger.actor.icrc1_total_supply();
  const first = (await ledger.blocks()).length;
  const payer = ledger.as(alice);
  const allowance = async key => (await ledger.allowance(alice, key)).allowance;
  const amount = 100n * unit;
  const grant = amount + fee;

  async function noCredit(approvalCount) {
    const costs = BigInt(approvalCount) * fee;
    assert.equal(await ledger.balance(alice), initial - costs);
    assert.equal(await ledger.actor.icrc1_total_supply(), supply - costs);
    assert.equal(await ledger.reserve(), 0n);
    const row = (await user('wallet')).assets[asset];
    assert.deepEqual([row.free, row.held, row.locked], [0n, 0n, 0n]);
    const totals = await admin('reserves', asset);
    assert.equal(totals.valid && totals.exact, true);
    assert.deepEqual([totals.actual, totals.liabilities, totals.fees], [0n, 0n, 0n]);
    const history = (await ledger.blocks()).slice(first);
    assert.equal(history.length, approvalCount);
    for (const {block} of history) {
      const tx = new Map(new Map(block.Map).get('tx').Map);
      assert.equal(tx.get('op').Text, 'approve');
      assert.equal(tx.get('fee').Nat, fee);
    }
  }

  const key = 701n;
  const expires = await nowNs(pic) + 600n * seconds;
  assert.equal(await user('prepare_pull', asset, amount, key, expires), 0);
  await ledger.approve(alice, amount, key, expires);
  await noCredit(1);
  assert.equal(await user('cancel_transfer', key), 0);
  assert.equal(await user('cancel_transfer', key), 0);
  assert.equal(await user('execute_transfer', key), 13);
  assert.equal((await user('transfer_status', key)).status, 6);
  assert.equal(await allowance(key), grant);
  assert.equal((await ledger.allowance(bo, key)).allowance, 0n);
  assert.equal(await allowance(key + 1n), 0n);
  await noCredit(1);

  const update = async (expected, next, nonce) => ({
    from_subaccount: [], spender: spender(canisterId, key), fee: [fee],
    expected_allowance: [expected], amount: next, expires_at: next ? [expires] : [],
    memo: [memo(nonce)], created_at_time: [await nowNs(pic)],
  });
  const reduced = 50n * unit + fee;
  // A stale confirmation must not overwrite a newer wallet decision.
  assert.deepEqual(await payer.icrc2_approve(await update(0n, reduced, 711n)),
    {Err: {AllowanceChanged: {current_allowance: grant}}});
  await noCredit(1);
  const change = await payer.icrc2_approve(await update(grant, reduced, 712n));
  assert.equal(change.Ok, BigInt(first + 1));
  assert.equal(await allowance(key), reduced);
  assert.deepEqual(await payer.icrc2_approve(await update(grant, 0n, 713n)),
    {Err: {AllowanceChanged: {current_allowance: reduced}}});
  assert.equal(await allowance(key), reduced);
  await noCredit(2);
  const revoke = await update(reduced, 0n, 714n);
  const revoked = await payer.icrc2_approve(revoke);
  assert.equal(revoked.Ok, BigInt(first + 2));
  assert.deepEqual(await payer.icrc2_approve(revoke), {Err: {Duplicate: {duplicate_of: revoked.Ok}}});
  assert.equal(await allowance(key), 0n);
  await noCredit(3);

  // The ledger grant expires while the exchange intent remains valid.
  const shortGrant = 702n;
  const until = await nowNs(pic) + 60n * seconds;
  assert.equal(await user('prepare_pull', asset, amount, shortGrant, expires), 0);
  await ledger.approve(alice, amount, shortGrant, until);
  assert.equal(await allowance(shortGrant), grant);
  await pic.advanceTime(61_000);
  await pic.tick();
  assert.equal(await allowance(shortGrant), 0n);
  assert.equal(await user('execute_transfer', shortGrant), 11);
  const refused = await user('transfer_status', shortGrant);
  assert.deepEqual([refused.status, refused.attempts], [5, 1]);
  assert.equal(await user('execute_transfer', shortGrant), 13);
  await noCredit(4);

  // Conversely, an expired exchange intent must never spend a still-live
  // wallet grant. Only its separate ledger expiry removes that authorization.
  const shortIntent = 703n;
  const start = await nowNs(pic);
  assert.equal(await user('prepare_pull', asset, amount, shortIntent, start + 60n * seconds), 0);
  await ledger.approve(alice, amount, shortIntent, start + 120n * seconds);
  await pic.advanceTime(61_000);
  await pic.tick();
  assert.equal(await user('execute_transfer', shortIntent), 12);
  assert.equal((await user('transfer_status', shortIntent)).attempts, 0);
  assert.equal(await user('cancel_transfer', shortIntent), 0);
  assert.equal(await allowance(shortIntent), grant);
  await noCredit(5);
  await pic.advanceTime(60_000);
  await pic.tick();
  assert.equal(await allowance(shortIntent), 0n);
  await noCredit(5);
}
