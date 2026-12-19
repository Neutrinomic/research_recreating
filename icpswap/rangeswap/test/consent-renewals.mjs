// ICRC-21 uses Candid around the exact request bytes from the installed client.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const anonymous = Principal.anonymous();
const metadata = IDL.Record({language: IDL.Text, utc_offset_minutes: IDL.Opt(IDL.Int16)});
const request = IDL.Record({
  method: IDL.Text, arg: IDL.Vec(IDL.Nat8), user_preferences: IDL.Record({metadata}),
});
const display = IDL.Variant({GenericDisplayMessage: IDL.Text, FieldsDisplayMessage: IDL.Reserved});
const response = IDL.Variant({Ok: IDL.Record({consent_message: display}), Err: IDL.Reserved});

async function preview({pic, canisterId, baseline: {wire}}, actor, method, args) {
  const arg = args instanceof Uint8Array ? args : wire[method].encodeRequest(args);
  const user_preferences = {metadata: {language: 'en', utc_offset_minutes: []}};
  const reply = await pic.updateCall({canisterId, sender: actor, method: 'icrc21_canister_call_consent_message',
    arg: IDL.encode([request], [{method, arg, user_preferences}])});
  return IDL.decode([response], reply)[0].Ok?.consent_message.GenericDisplayMessage;
}

export async function run(ctx) {
  const {desk, token0, token1, expires, pic} = await setup(ctx);
  // A real operation in the ordinary namespace must not suffice as evidence
  // for any renewal action, even with the same caller, asset and ID.
  await token0.mint(alice, 104n);
  await token0.approve(alice, 102n);
  assert.equal(await desk('submit', intent(1, 4, 100, {expires})), 0);
  await waitFor(pic, desk, 1n);
  const snapshot = async () => [
    await desk('balances'), await desk('list_operations', 0n, 32), await desk('operation', 1n),
    await desk('renewal_capacity', true), await desk('renewal_status', true, 1n),
    await token0.history(), await token1.history(),
  ];
  const before = await snapshot();
  assert.equal(before[0].high, 1n);
  assert.equal(before[3].reason, 'not_exhausted');
  assert.equal(before[4].id, 0n);
  const name = 'renew_withdrawal';
  for (const [zero_for_one, token, wrong] of [[true, token0, token1], [false, token1, token0]]) {
    const {epoch, next} = await desk('renewal_capacity', zero_for_one);
    const call = {zero_for_one, id:next, ledger:token.id.toUint8Array(), amount:100n,
      fee0:2n, fee1:3n, expires:expires - 360_000_000_000n, epoch};
    const cold = await preview(ctx, anonymous, name, [call]);
    for (const word of ['anonymous preview', token.id.toText(), '100 atoms', 'transfer fee 2 atoms',
      'transfer fee 3 atoms', (100n - token.fee) + ' atoms', 'default account',
      String(call.expires), '900 seconds', '300 seconds', '8 protected renewals', 'Exhaustion risk']) {
      assert.ok(cold.includes(word), word);
    }
    assert.ok(!cold.includes(alice.toText()) && !cold.includes('Exact replay'));
    for (const actor of [alice, bob]) assert.equal(await preview(ctx, actor, name, [call]), undefined);
    for (const change of [{id:0n}, {amount:token.fee}, {ledger:wrong.id.toUint8Array()},
      {fee1:9n}, {epoch:epoch + 1n}, {expires}, {expires:1n}]) {
      assert.equal(await preview(ctx, anonymous, name, [{...call, ...change}]), undefined);
    }
    const wire = ctx.baseline.wire[name].encodeRequest([call]);
    assert.equal(await preview(ctx, anonymous, name, wire.slice(0,-1)), undefined);
    assert.equal(await preview(ctx, anonymous, name, Uint8Array.from([...wire, 0])), undefined);
    for (const actor of [alice, bob, anonymous]) {
      for (const [method, args] of [
        ['resume_renewal', [zero_for_one, 1n]],
        ['verify_renewal_receipt', [zero_for_one, 1n, 0n]],
        ['reconcile_renewal_at', [zero_for_one, 1n, 0n]],
      ]) assert.equal(await preview(ctx, actor, method, args), undefined);
    }
  }
  assert.deepEqual(await snapshot(), before);
}
export const seed = run;
