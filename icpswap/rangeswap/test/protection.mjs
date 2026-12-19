// The standard build must have no seeded install route, even for controllers.
// Exercise re-pricing and a real exit from the original retired canister.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {market} from './automation.mjs';
import {bob, intent, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

export async function seed(ctx) {
  const {baseline, pic, sender, canisterId} = ctx;
  assert.equal(baseline.wire.configure, undefined);
  const metadata = baseline.wire.metadata;
  const before = metadata.decodeResponse(await pic.queryCall({
    canisterId, sender, method: metadata.methodName, arg: metadata.encodeRequest([]),
  }));
  assert.deepEqual([before.inventory0, before.inventory1, before.records], [0n, 0n, 0n]);
  await assert.rejects(pic.updateCall({canisterId, sender, method: 'configure', arg: new Uint8Array()}),
    /no update method|not found|has no .*method|does not export/i);
  const {factory, admin, as, taker, left, right, expires} = await market(ctx, false);
  assert.equal(await factory('retire_pool', 1n), true);
  assert.equal((await taker('pool_terms')).can_deposit, false);
  assert.equal(await as(Principal.anonymous())('request_fee_refresh'), false);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await taker('request_fee_refresh'), false);
  assert.equal(await admin('set_mode', 1), true);
  assert.equal(await admin('set_access', bob.toUint8Array(), 1), true);
  assert.equal(await taker('request_fee_refresh'), false);
  assert.equal(await admin('set_access', bob.toUint8Array(), 0), true);
  const fee = left.fee + 2n;
  await left.changeFee(fee);
  const withdraw = intent(3, 5, 100, {fee0: fee, fee1: right.fee, expires});
  assert.equal((await taker('submit_detailed', withdraw)).reason, 'stale_fee');
  assert.equal(await taker('request_fee_refresh'), true);
  assert.equal(await taker('request_fee_refresh'), false);
  assert.equal((await taker('submit_detailed', withdraw)).reason, 'accepted');
  const op = await waitFor(pic, taker, 3n);
  assert.deepEqual([op.output.state, op.output.fee, op.output.gross], [4, fee, 100n]);
  assert.equal(await left.balance(bob), 100n - fee);
  const after = await taker('metadata');
  await pic.advanceTime(61_000);
  assert.equal(await taker('request_fee_refresh'), true);
  assert.equal((await taker('metadata')).records, after.records, 'unchanged read costs no history');
  assert.equal((await taker('submit_detailed', withdraw)).reason, 'accepted');
  assert.equal(await left.balance(bob), 100n - fee);
}
