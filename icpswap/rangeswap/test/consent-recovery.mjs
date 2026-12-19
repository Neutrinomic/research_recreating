// Additional ICRC-21 checks against the installed RSX client and local ledgers.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, ledger, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const anonymous = Principal.anonymous();
const bytes = p => p.toUint8Array();
const metadata = IDL.Record({language: IDL.Text, utc_offset_minutes: IDL.Opt(IDL.Int16)});
const device = IDL.Variant({GenericDisplay: IDL.Null, FieldsDisplay: IDL.Null});
const request = IDL.Record({
  method: IDL.Text, arg: IDL.Vec(IDL.Nat8),
  user_preferences: IDL.Record({metadata, device_spec: IDL.Opt(device)}),
});
const display = IDL.Variant({
  GenericDisplayMessage: IDL.Text,
  FieldsDisplayMessage: IDL.Record({intent: IDL.Text, fields: IDL.Vec(IDL.Tuple(IDL.Text,
    IDL.Variant({Text: IDL.Record({content: IDL.Text})})))}),
});
const response = IDL.Variant({Ok: IDL.Record({metadata, consent_message: display}), Err: IDL.Reserved});

export async function run(ctx) {
  const {baseline: {wire}} = ctx;
  const {pic, canisterId, admin, desk, token0, token1, expires} = await setup(ctx);
  const encode = (name, args) => wire[name].encodeRequest(args);
  async function render(method, args, sender = alice, fields = false) {
    const arg = args instanceof Uint8Array ? args : encode(method, args);
    const user_preferences = {metadata: {language: 'en', utc_offset_minutes: []},
      device_spec: fields ? [{FieldsDisplay: null}] : []};
    const reply = await pic.updateCall({canisterId, sender, method: 'icrc21_canister_call_consent_message',
      arg: IDL.encode([request], [{method, arg, user_preferences}])});
    const result = IDL.decode([response], reply)[0];
    if ('Err' in result) return null;
    const message = result.Ok.consent_message;
    if (!fields) return message.GenericDisplayMessage;
    return Object.fromEntries(message.FieldsDisplayMessage.fields.map(([k, v]) => [k, v.Text.content]));
  }
  const rejected = async (...args) => assert.equal(await render(...args), null);
  const fields = (method, args, who = alice) => render(method, args, who, true);
  const swap = intent(1, 2, 100, {expires, minimum: 0n});
  const zero = await fields('submit', [swap]);
  assert.match(zero['Zero minimum'], /no minimum price protection/);
  assert.match(zero['Dust warning'], /entire output/);
  assert.equal(zero['Minimum wallet receipt on delivery'], '0 atoms of token 1');
  const atFee = await fields('submit_detailed', [{...swap, minimum: 3n}]);
  assert.ok(atFee['Dust warning'] && !atFee['Zero minimum']);
  const positive = await fields('submit', [{...swap, route:1, zero_for_one:false, minimum:5n}]);
  assert.equal(positive['Minimum wallet receipt on delivery'], '3 atoms of token 0');
  assert.equal(positive['Dust warning'], undefined);
  const direct = await fields('submit', [{...swap, route:0}]);
  assert.ok(direct['Zero minimum']);
  assert.equal(direct['Minimum available pool credit on fill'], '0 atoms of token 1');
  assert.equal(direct['Minimum wallet receipt on delivery'], undefined);

  const other = await ledger(ctx, canisterId, 4n);
  const pair = [bytes(token0.id), 1n, 100n, 2n, expires];
  const foreign = [bytes(other.id), 1n, 100n, 4n, expires];
  await rejected('withdraw_mistransfer', foreign);
  await rejected('withdraw_mistransfer', pair);
  await rejected('return_staged', foreign);
  assert.equal(await admin('trust_foreign', bytes(other.id), true), true);
  assert.equal(await admin('set_mode', 1), true);
  const staging = Uint8Array.from(await desk('staging_subaccount'));
  for (const [name, status, token, args] of [
    ['return_staged', 'staged_return_status', token0, pair],
    ['withdraw_mistransfer', 'mistransfer_status', other, foreign],
  ]) {
    await token.mint(alice, 100n + token.fee);
    await token.stage(alice, 100n);
    const snapshot = async () => [await desk(status, args[0]), await token.history(),
      await token.balance(canisterId, staging), await token.balance(alice)];
    const before = await snapshot();
    const details = await fields(name, args);
    assert.equal(details.Account, alice.toText());
    assert.equal(details.Pool, canisterId.toText());
    assert.equal(details.Ledger, token.id.toText());
    assert.equal(details['Pool staging subaccount'], '0x' + Buffer.from(staging).toString('hex'));
    assert.equal(details['Staged debit including fee'], '100 atoms');
    assert.equal(details['Transfer fee'], token.fee + ' atoms');
    assert.equal(details['Net receipt if delivered'], (100n - token.fee) + ' atoms');
    assert.equal(details['Expires at (Unix nanoseconds)'], String(expires));
    assert.match(details.Recipient, /default account/);
    const cold = await render(name, args, anonymous);
    assert.ok(cold.includes('anonymous preview') && !cold.includes(alice.toText()));
    for (const change of [{1:0n}, {2:token.fee}, {4:1n}]) await rejected(name, Object.assign([...args], change));
    const valid = encode(name, args);
    await rejected(name, valid.slice(0, -1));
    await rejected(name, Uint8Array.from([...valid,1]));
    // More than the probe budget. Previews never spend the recovery quota.
    for (let i=0; i<10; i++) assert.ok(await render(name, args));
    assert.deepEqual(await snapshot(), before);
    assert.equal((await desk(name, ...args)).state, 3);
    assert.equal(await token.balance(alice), 100n - token.fee);
    assert.ok((await fields(name, args))['Exact replay']);
    assert.equal((await fields(name, args, bob))['Exact replay'], undefined);
    await rejected(name, Object.assign([...args], {2:101n}));
  }
  assert.equal(await admin('trust_foreign', bytes(other.id), false), true);
  assert.equal(await admin('set_mode', 0), true);
  const deposits = [];
  for (const [i, token] of [token0, token1].entries()) {
    await token.mint(alice, 6200n + 2n * token.fee);
    await token.approve(alice, 6200n + token.fee);
    const deposit = intent(i+1, 4, 6200, {expires, zero_for_one:i === 0});
    deposits.push(deposit);
    assert.equal(await desk('submit', deposit), 0);
    await waitFor(pic, desk, deposit.id);
  }
  const base = {
    id: 3n, op: 1, position: 0n, lower: 60, upper: 180, desired0: 6000n, desired1: 0n,
    liquidity: [], minimum0: 0n, minimum1: 0n, other: bytes(anonymous), limit: 0,
    order: 0n, fee0: 2n, fee1: 3n, expires, subaccount: [],
  };
  for (const [i, cmd] of [base, {...base, id:4n, lower:-180, upper:-60, desired0:0n, desired1:6000n}].entries()) {
    assert.equal(await desk('liquidity', cmd), 0);
    await waitFor(pic, desk, cmd.id);
    const place = {...base, op:7, id:6n, position:BigInt(i+1), lower:0, upper:0,
      desired0:0n, desired1:0n, limit: i ? -120 : 120};
    const view = await fields('liquidity', [place]);
    assert.equal(view['Lower tick (inclusive)'], String(cmd.lower));
    assert.equal(view['Upper tick (exclusive)'], String(cmd.upper));
    assert.equal(view['Limit tick'], String(place.limit));
    assert.equal(view['Side if placed now'], i ? 'Lower order' : 'Upper order');
    const endpoint = await fields('liquidity', [{...place, limit: i ? cmd.lower : cmd.upper}]);
    assert.equal(endpoint[i ? 'Upper order' : 'Lower order'], undefined);
    await rejected('liquidity', [{...place, limit: cmd.upper + 1}]);
    assert.match(view['Order execution'], /interior limit alone cannot trigger/);
    assert.ok(view[i ? 'Lower order' : 'Upper order'].includes(i ? 'strictly below -180' : 'at or above 180'));
    for (const actor of [bob, anonymous]) {
      const limited = await fields('liquidity', [place], actor);
      assert.equal(limited['Upper tick (exclusive)'], undefined);
      assert.equal(limited['Lower tick (inclusive)'], undefined);
      assert.match(limited['Position range'], /Unavailable/);
    }
  }

  await token0.changeFee(4n);
  const withdrawal = intent(5, 5, 100, {expires});
  assert.equal(await desk('submit', withdrawal), 0);
  await waitFor(pic, desk, 5n, row => row.output.state === 7);
  const release = [5n, 1];
  const held = await desk('balances');
  assert.equal(held.reserved0, 100n);
  for (const actor of [bob, anonymous]) await rejected('return_refused', release, actor);
  for (const args of [[5n,0], [5n,2], [5n,3], [4n,1]]) await rejected('return_refused', args);
  const view = await fields('return_refused', release);
  assert.equal(view['Available pool credit'], '100 atoms of token 0');
  assert.equal(view['Original transfer fee'], '2 atoms');
  assert.equal(view['Transfer fee for this return'], '0 atoms');
  assert.equal(view.Ledger, token0.id.toText());
  assert.deepEqual(await desk('balances'), held);
  assert.equal(await desk('return_refused', ...release), true);
  await rejected('return_refused', release);
  assert.equal((await desk('balances')).available0, 200n);
  assert.equal(await admin('refresh_fees'), true);
  assert.equal((await desk('metadata')).fee0, 4n);
  await pic.advanceTime(601_000);
  await pic.tick(1);
  // Identical requests still describe their original terms. A signed
  // default subaccount and an explicit all-zero subaccount remain distinct.
  for (const [name, args] of [['submit', [deposits[0]]], ['submit_detailed', [withdrawal]],
    ['liquidity_detailed', [base]], ['return_staged', pair], ['withdraw_mistransfer', foreign]]) {
    const replay = await fields(name, args);
    assert.ok(replay['Exact replay'], name);
    if (replay['Token 0']) assert.match(replay['Token 0'], /transfer fee 2 atoms/);
    await rejected(name, args, bob);
    await rejected(name, args, anonymous);
  }
  await rejected('submit', [{...withdrawal, subaccount: Array(32).fill(0)}]);
  await rejected('liquidity', [{...base, desired0:6001n}]);
  await rejected('withdraw_mistransfer', [foreign[0], 1n, 100n, 5n, expires]);
  assert.deepEqual(await desk('list_operations', 0n, 32), [1n, 2n, 3n, 4n, 5n]);
}
export const seed = run;
