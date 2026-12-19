// The same Wire request can use either method, including after its deadline.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

export async function run(ctx) {
  const {baseline: {wire}} = ctx;
  const {pic, canisterId, as, desk, token0, expires} = await setup(ctx);
  const nobody = Principal.anonymous();
  const max = (1n << 64n) - 1n;
  const submit = intent(2, 4, 6000, {expires});
  const mint = {
    id: 4n, op: 1, position: 0n, lower: 60, upper: 180, desired0: 6000n, desired1: 0n,
    liquidity: [], minimum0: 0n, minimum1: 0n, other: nobody.toUint8Array(), limit: 0,
    order: 0n, fee0: 2n, fee1: 3n, expires, subaccount: [],
  };

  async function check(method, request, code, reason, high = 0n, client = desk) {
    const name = method + '_detailed';
    assert.deepEqual(wire[name].encodeRequest([request]), wire[method].encodeRequest([request]));
    const out = await client(name, request);
    assert.deepEqual([out.code, out.reason, out.fee0, out.fee1, out.high], [code, reason, 2n, 3n, high]);
    assert.ok(out.now > 0n);
    if (reason === 'expired') assert.ok(request.expires <= out.now);
    if (reason === 'expiry_too_far') assert.ok(request.expires > out.now + 3_600_000_000_000n);
    assert.equal(await client(method, request), out.code);
    assert.equal((await client('balances')).high, high);
    return out;
  }

  const state = async () => [
    await desk('metadata'), await desk('balances'), await desk('list_operations', 0n, 32),
    await token0.balance(alice), await token0.balance(canisterId), await token0.allowance(alice),
    await token0.history(),
  ];
  const before = await state();
  // Both entry points must be signable. Compare the full ICRC-21 message
  // after decoding the response tag independently.
  const consent = async (method, request) => {
    const metadata = IDL.Record({language: IDL.Text, utc_offset_minutes: IDL.Opt(IDL.Int16)});
    const spec = IDL.Record({metadata});
    const call = IDL.Record({method: IDL.Text, arg: IDL.Vec(IDL.Nat8), user_preferences: spec});
    const arg = IDL.encode([call], [{method, arg: wire[method].encodeRequest([request]),
      user_preferences: {metadata: {language: 'en', utc_offset_minutes: []}}}]);
    const reply = await pic.updateCall({canisterId, sender: alice,
      method: 'icrc21_canister_call_consent_message', arg});
    const [tag] = IDL.decode([IDL.Variant({Ok: IDL.Reserved, Err: IDL.Reserved})], reply);
    assert.ok('Ok' in tag, method);
    return reply;
  };
  for (const [name, request] of [['submit', submit], ['liquidity', mint]]) {
    assert.deepEqual(await consent(name + '_detailed', request), await consent(name, request));
  }
  await check('submit', submit, 1, 'unauthenticated', 0n, as(nobody));
  for (const [method, request] of [['submit', submit], ['liquidity', mint]]) {
    for (const [change, reason] of [
      [{expires: 1n}, 'expired'], [{expires: max}, 'expiry_too_far'],
      [{fee0: 7n}, 'stale_fee'], [{fee1: 8n}, 'stale_fee'],
      [{expires: 1n, fee0: 7n}, 'expired'], [{id: 0n}, 'invalid_request_id'],
      [{id: max}, 'invalid_request_id'], [{subaccount: [1]}, 'invalid_subaccount'],
    ]) await check(method, {...request, ...change}, 1, reason);
  }
  for (const [change, reason] of [
    [{route: 9}, 'invalid_route'], [{amount: 0n}, 'invalid_amount'],
    [{amount: 1_000_000_000_001n}, 'invalid_amount'], [{minimum: 3n}, 'invalid_terms'],
    [{amount: 2n}, 'amount_at_or_below_fee'],
    [{route: 5, amount: 3n, zero_for_one: false}, 'amount_at_or_below_fee'],
    [{route: 5, amount: 1n, fee0: 7n}, 'stale_fee'],
  ]) await check('submit', {...submit, ...change}, 1, reason);
  await check('submit', intent(2, 0, 2, {expires}), 5, 'insufficient');
  await check('liquidity', {...mint, liquidity: [1n, 2n, 3n]}, 1, 'invalid_terms');
  await check('liquidity', {...mint, lower: 61}, 1, 'invalid_terms');
  await check('liquidity', mint, 5, 'insufficient');
  assert.deepEqual(await state(), before);

  await token0.mint(alice, 6004n);
  await token0.approve(alice, 6002n);
  await check('submit', submit, 0, 'accepted', 2n);
  await waitFor(pic, desk, 2n);
  assert.equal((await desk('balances')).available0, 6000n);
  assert.equal(await token0.balance(alice), 0n);
  assert.equal((await token0.allowance(alice)).allowance, 0n);
  await check('submit', {...submit, amount: 5000n}, 2, 'conflict', 2n);
  await check('submit', {...submit, id: 1n}, 3, 'retired', 2n);
  await check('liquidity', {...mint, liquidity: [1006067n]}, 7, 'slippage', 2n);

  // Admit on the legacy endpoint first. Both forms of replay must find that
  // same LP position, including when a newer request already raised high.
  assert.equal(await desk('liquidity', mint), 0);
  await waitFor(pic, desk, 4n);
  await check('liquidity', mint, 0, 'accepted', 4n);
  await check('liquidity', {...mint, id: 3n}, 3, 'retired', 4n);
  await check('liquidity', {...mint, desired0: 6001n}, 2, 'conflict', 4n);
  await check('submit', {...submit, expires: 1n}, 1, 'expired', 0n, as(bob));
  assert.deepEqual(await desk('list_operations', 0n, 32), [2n, 4n]);
  const position = await desk('position', 1n);
  await pic.advanceTime(601_000);
  await pic.tick(1);
  // The ledger removes expired allowances as time advances. Compare a
  // snapshot taken at the new time, immediately before the first replay.
  const settled = await state();
  const replay = await check('submit', submit, 0, 'accepted', 4n);
  assert.ok(replay.now > expires);
  await check('liquidity', mint, 0, 'accepted', 4n);
  await check('submit', {...submit, amount: 1n}, 2, 'conflict', 4n);
  await check('liquidity', {...mint, fee0: 4n}, 2, 'conflict', 4n);
  await check('submit', {...submit, id: 3n}, 3, 'retired', 4n);
  await check('liquidity', {...mint, id: 3n}, 3, 'retired', 4n);
  await check('submit', {...submit, id: 5n}, 1, 'expired', 4n);
  assert.deepEqual(await state(), settled);
  assert.deepEqual(await desk('position', 1n), position);
}

export const seed = run;
