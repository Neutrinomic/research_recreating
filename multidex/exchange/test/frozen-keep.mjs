import {guardedWallet} from './ledgers.mjs';
// Three KEEP upgrades of the same freeze-aware image. Only four transfer
// rows exist, so the latch must replay without any retired withdrawals.
// cdk-rsx upgrade rehearse --baseline "$m" --candidate "$m" --candidate "$m" \
//   --candidate "$m" --scenario test/frozen-keep.mjs --output "$out/keep-frozen.json"
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, checkReceipt, installLedgers, nowNs} from './ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1;
const depositKey = asset => 10n + BigInt(asset);
const payoutKey = asset => 20n + BigInt(asset);

// Roll back the disposable ledger alone. The exchange retains a confirmed
// deposit and a prepared payout. No test-only balance setter is involved.
async function snapshot({pic, sender, canisterId: exchange}, {canisterId}, restore) {
  assert.notEqual(canisterId.toText(), exchange.toText());
  const blob = IDL.Vec(IDL.Nat8);
  const type = IDL.Record({canister_id: IDL.Principal, ...(restore
    ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
  const input = {canister_id: canisterId, ...(restore
    ? {snapshot_id: restore} : {replace_snapshot: []})};
  await pic.stopCanister({canisterId, sender});
  try {
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([type], [input]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

function client(ctx, image) {
  const admin = (...args) => ctx.call(image, ...args);
  const user = (...args) => ctx.callAs(alice, image, ...args);
  const read = async () => {
    const {now, ...wallet} = await guardedWallet(user);
    const transfers = await user('my_transfers');
    assert.equal(transfers.length, 4);
    return {wallet, transfers};
  };
  return {admin, user, read};
}

async function checkpoint(app, state, paused, usdFrozen, btcFrozen) {
  const saved = await app.read();
  const {assets} = saved.wallet;
  assert.equal(saved.wallet.paused, paused);
  assert.deepEqual(assets.map(a => a.frozen), [usdFrozen, btcFrozen, false, false, false]);
  // The rejected BTC payment unwound. The prepared USD payment is still locked.
  for (const l of state.ledgers) {
    const row = assets[l.asset];
    const locked = l.asset === USD ? l.unit : 0n;
    assert.deepEqual([row.free, row.held, row.locked], [l.unit - locked, 0n, locked]);
    assert.equal(await l.reserve(), row.frozen ? 0n : l.unit);
  }
  state.saved = saved;
  const drain = await app.admin('set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks],
    [true, 0n, 0]);
}

export async function seed(ctx) {
  assert.ok(ctx.baseline.wire.repair_reserve, 'requires the freeze-aware image');
  const app = client(ctx, ctx.baseline);
  const ledgers = (await installLedgers(ctx)).slice(0, 2);
  const state = {ledgers};
  for (const l of ledgers) {
    const {asset, unit, fee, canisterId} = l;
    assert.equal(await app.admin('configure', asset, canisterId.toUint8Array()), 0);
    const point = await snapshot(ctx, l);
    const block = await l.push(alice, unit, depositKey(asset));
    assert.equal(await app.user('claim_push', asset, unit, depositKey(asset), block), 0);
    assert.equal(await app.user('prepare_withdraw', asset, unit - fee, payoutKey(asset),
      await nowNs(ctx.pic) + 600_000_000_000n), 0);
    await snapshot(ctx, l, point);
    assert.equal(await l.reserve(), 0n);
  }

  // Two independent recorded causes. BTC is frozen by a ledger refusal,
  // then the USD audit must latch even though trading is already paused.
  assert.equal(await app.user('execute_transfer', payoutKey(BTC)), 11);
  const rejected = await app.user('transfer_status', payoutKey(BTC));
  assert.deepEqual([rejected.status, rejected.attempts], [5, 1]);
  const first = await guardedWallet(app.user);
  assert.deepEqual([first.paused, first.assets[USD].frozen, first.assets[BTC].frozen],
    [true, false, true]);
  const audit = await app.admin('reserve_status', USD);
  assert.deepEqual([audit.valid, audit.actual, audit.floor, audit.frozen, audit.paused],
    [true, 0n, ledgers[USD].unit, true, true]);
  await checkpoint(app, state, true, true, true);
  return state;
}

async function repair(app, l) {
  const {asset, unit} = l;
  assert.equal(await app.admin('repair_reserve', asset), 9);
  // Restore backing only. The original deposit is already credited.
  const restored = await l.push(alice, unit, depositKey(asset));
  assert.equal(restored, (await app.user('transfer_status', depositKey(asset))).block);
  assert.equal(await l.reserve(), unit);
  assert.equal(await app.admin('pause', false), 18);
  assert.equal(await app.admin('repair_reserve', asset), 0);
  const audit = await app.admin('reserve_status', asset);
  assert.deepEqual([audit.valid, audit.exact, audit.liabilities, audit.frozen, audit.paused],
    [true, true, unit, false, true]);
}

export async function verify(ctx) {
  assert.equal(ctx.current.wasmSha256, ctx.baseline.wasmSha256);
  const {state, step} = ctx;
  const [usd, btc] = state.ledgers;
  const app = client(ctx, ctx.current);
  // Read before auditing. A new audit could silently recreate a missing latch.
  assert.deepEqual(await app.read(), state.saved);
  assert.deepEqual(await client(ctx, ctx.baseline).read(), state.saved);
  if (step === 1) {
    assert.equal(await app.admin('pause', false), 18);
    assert.equal(await app.user('execute_transfer', payoutKey(USD)), 18);
    assert.deepEqual(await app.read(), state.saved);
    await repair(app, usd);
    assert.equal(await app.admin('pause', false), 18);
    await checkpoint(app, state, true, false, true);
    return 'Both freezes survived KEEP. Repairing the audited asset left the other asset frozen.';
  }
  if (step === 2) {
    assert.equal(await app.admin('pause', false), 18);
    assert.equal(await app.user('prepare_withdraw', BTC, btc.unit - btc.fee, 31n,
      await nowNs(ctx.pic) + 600_000_000_000n), 18);
    assert.deepEqual(await app.read(), state.saved);
    await repair(app, btc);
    assert.equal(await app.admin('pause', false), 0);
    await checkpoint(app, state, false, false, false);
    return 'The first repair and the second freeze survived KEEP. Final repair allowed explicit reopening.';
  }
  assert.equal(step, 3);
  const key = payoutKey(USD);
  const prior = await app.user('transfer_status', key);
  assert.deepEqual([prior.status, prior.attempts], [1, 0]);
  const before = await usd.balance(alice);
  const blocks = await usd.blocks();
  assert.equal(await app.user('execute_transfer', key), 0);
  let paid = await app.user('transfer_status', key);
  for (let i = 0; i < 50 && paid.status === 2; i++) {
    await ctx.pic.tick(2);
    paid = await app.user('transfer_status', key);
  }
  assert.deepEqual({...paid}, {...prior, attempts: 1, status: 4, block: BigInt(blocks.length)});
  await checkReceipt(usd, paid.block, {
    from: ctx.canisterId, to: alice, key, amount: prior.amount, created: prior.created,
  });
  assert.equal(await app.user('execute_transfer', key), 0);
  assert.equal((await usd.blocks()).length, blocks.length + 1);
  assert.equal(await usd.balance(alice), before + prior.amount);
  assert.equal(await usd.reserve(), 0n);
  const final = await app.admin('reserve_status', USD);
  assert.deepEqual([final.valid, final.exact, final.liabilities, final.frozen, final.paused],
    [true, true, 0n, false, false]);
  return 'Reopening survived KEEP. The original USD payout reached its owner exactly once.';
}
