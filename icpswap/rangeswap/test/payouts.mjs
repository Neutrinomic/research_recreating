// Registry-activated pools must recover unsent work through Takt. No drive
// or resume updates are used to make the pending payment progress.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {market, pulse} from './automation.mjs';
import {bob, intent, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

export const request = (f, id, amount, route = 5) => intent(id, route, amount, {
  expires: f.expires, fee0: f.left.fee, fee1: f.right.fee,
});

async function held(f, id) {
  const {left, taker, pic, admin} = f;
  await left.mint(bob, 1000n + 2n * left.fee);
  await left.approve(bob, 1000n + left.fee);
  await left.fault(2);
  assert.equal(await taker('submit', request(f, id, 1000n, 2)), 0);
  await waitFor(pic, taker, id, op => op.funding.state === 3);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await taker('reconcile', BigInt(id), 0), true);
  const op = await waitFor(pic, taker, id, op => op.refund.state === 1);
  assert.deepEqual([op.refund.gross, op.refund.execution], [1000n, null]);
  await pulse(pic);
  assert.deepEqual(await taker('operation', BigInt(id)), op);
}

async function restore(ctx, f, eligible = false) {
  const {pic, admin, pool, left, taker} = f;
  await held(f, 3);
  const before = await admin('operator_health');
  assert.equal(before.workflow_pending, 0);
  assert.equal(before.pending_operations, 1);
  const {baseline, sender} = ctx;
  if (eligible) {
    // Freeze before Reactor's self-call can process the reopened exits.
    assert.equal(await admin('set_mode', 1), true);
    assert.equal((await admin('set_dispatch_paused', true)).paused, true);
    assert.equal((await admin('operator_health')).workflow_pending, 0);
    assert.equal((await taker('operation', 3n)).refund.execution, null);
  } else {
    await admin('set_dispatch_paused', true);
  }
  await pic.upgradeCanister({
    canisterId: pool, sender, wasm: baseline.wasm, arg: baseline.constructor.encode([null]),
    upgradeModeOptions: {skip_pre_upgrade: [], wasm_memory_persistence: [{keep: null}]},
  });
  const reply = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(pool),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: pool}]),
  });
  const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
  assert.equal(Buffer.from(status.module_hash[0]).toString('hex'), baseline.wasmSha256);
  const after = await admin('operator_health');
  assert.equal(after.dispatch_paused, false);
  assert.equal(after.mode, eligible ? 1 : 2);
  if (!eligible) {
    assert.equal(after.records, before.records);
    assert.equal(await left.balance(bob), 0n);
    assert.equal(await admin('set_mode', 1), true);
  }
  const paid = await waitFor(pic, taker, 3, op => op.settled);
  assert.deepEqual([paid.refund.state, paid.refund.gross], [4, 1000n]);
  await pulse(pic, 90_000);
  assert.equal(await left.balance(bob), 1000n - left.fee);
  assert.equal((await admin('operator_health')).pending_operations, 0);
}

async function blockedPrefix(f) {
  const {pic, admin, taker, left} = f;
  await left.changeFee(left.fee + 1n);
  for (let id = 3; id <= 18; ++id) {
    assert.equal(await taker('submit', request(f, id, 10n)), 0);
    await waitFor(pic, taker, id, op => op.output.state === 7);
  }
  await left.changeFee(left.fee);
  await left.fault(2);
  assert.equal(await taker('submit', request(f, 19, 10n)), 0);
  const unknown = await waitFor(pic, taker, 19, op => op.output.state === 3);
  await held(f, 20);
  assert.equal((await admin('open_obligations', 0, 16)).length, 16);
  assert.equal(await admin('set_access', bob.toUint8Array(), 1), true);
  assert.equal(await admin('set_mode', 1), true);
  await pulse(pic, 15_000);
  assert.equal((await taker('operation', 20n)).refund.execution, null);
  const before = await admin('operator_health');
  assert.equal(before.pending_operations, 18);
  assert.equal(await admin('set_access', bob.toUint8Array(), 0), true);
  const paid = await waitFor(pic, taker, 20);
  assert.equal(paid.refund.state, 4);
  const after = await admin('operator_health');
  assert.equal(after.pending_operations, 17);
  await pulse(pic, 90_000);
  assert.equal((await admin('operator_health')).records, after.records);
  for (let id = 3n; id <= 18n; ++id) {
    assert.equal((await taker('operation', id)).output.state, 7);
  }
  assert.deepEqual(await taker('operation', 19n), unknown);
  assert.equal(await left.balance(bob), 1010n - 2n * left.fee);
  assert.equal((await taker('balances')).reserved0, 170n);
}

// The withdrawal is admitted first. Queue the policy change before the
// physical timer callback. One extra NO_SEND and reassignment must appear.
async function stale(f) {
  const {pic, admin, taker, left} = f;
  // Drain wakeups from market setup without advancing the order deadline.
  await pic.tick(10);
  const before = await admin('operator_health');
  assert.equal(await taker('submit', request(f, 3, 100n)), 0);
  const held = (await taker('operation', 3n)).output;
  assert.equal(held.state, 1);
  assert.equal(typeof held.execution.some, 'bigint');
  assert.equal(await admin('set_mode', 1), true);
  const op = await waitFor(pic, taker, 3);
  assert.equal(op.output.state, 4);
  assert.ok(op.output.execution.some > held.execution.some);
  assert.equal((await admin('operator_health')).records - before.records, 7n);
  assert.equal(await left.balance(bob), 100n - left.fee);
  await pulse(pic, 60_000);
  assert.equal(await left.balance(bob), 100n - left.fee);
}

export async function seed(ctx) {
  await restore(ctx, await market(ctx, false));
  await restore(ctx, await market(ctx), true);
  await blockedPrefix(await market(ctx));
  await stale(await market(ctx));
}
