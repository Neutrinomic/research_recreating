// Wallet requests use the official ICRC-21 Candid shapes, while the
// transaction arguments are bytes from the installed RSX Wire client.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, setup} from './rehearse.mjs';
export {args} from './chunked.mjs';

const metadata = IDL.Record({language: IDL.Text, utc_offset_minutes: IDL.Opt(IDL.Int16)});
const device = IDL.Variant({GenericDisplay: IDL.Null, FieldsDisplay: IDL.Null});
const request = IDL.Record({
  method: IDL.Text,
  arg: IDL.Vec(IDL.Nat8),
  user_preferences: IDL.Record({metadata, device_spec: IDL.Opt(device)}),
});
const value = IDL.Variant({
  Text: IDL.Record({content: IDL.Text}),
  TokenAmount: IDL.Record({decimals: IDL.Nat8, amount: IDL.Nat64, symbol: IDL.Text}),
  TimestampSeconds: IDL.Record({amount: IDL.Nat64}),
  DurationSeconds: IDL.Record({amount: IDL.Nat64}),
});
const display = IDL.Variant({
  GenericDisplayMessage: IDL.Text,
  FieldsDisplayMessage: IDL.Record({intent: IDL.Text, fields: IDL.Vec(IDL.Tuple(IDL.Text, value))}),
});
const error = IDL.Record({description: IDL.Text});
const response = IDL.Variant({
  Ok: IDL.Record({metadata, consent_message: display}),
  Err: IDL.Variant({
    UnsupportedCanisterCall: error, ConsentMessageUnavailable: error, InsufficientPayment: error,
    GenericError: IDL.Record({error_code: IDL.Nat, description: IDL.Text}),
  }),
});
const discovery = IDL.Vec(IDL.Record({name: IDL.Text, url: IDL.Text}));
const anonymous = Principal.anonymous();

export async function run(ctx) {
  const {pic, canisterId, baseline: {wire}} = ctx;
  const noArgs = IDL.encode([], []);
  const [standards] = IDL.decode([discovery], await pic.queryCall({
    canisterId, sender: anonymous, method: 'icrc10_supported_standards', arg: noArgs,
  }));
  assert.deepEqual(standards.map(x => x.name), ['ICRC-10', 'ICRC-21']);
  for (const {name, url} of standards) assert.ok(url.startsWith('https://github.com/dfinity/') && url.includes(name));
  await assert.rejects(pic.updateCall({canisterId, sender: alice, method: 'icrc28_trusted_origins', arg: noArgs}),
    /no update method|not found|has no .*method|does not export/i);

  const raw = async (arg, sender) => IDL.decode([response], await pic.updateCall({
    canisterId, sender, method: 'icrc21_canister_call_consent_message', arg,
  }))[0];
  const preview = (method, arg, sender = alice, device_spec = []) =>
    raw(IDL.encode([request], [{method, arg, user_preferences: {
      metadata: {language: 'de', utc_offset_minutes: [120]}, device_spec,
    }}]), sender);
  const encode = (name, args) => wire[name].encodeRequest([args]);
  const checkError = result => assert.ok(result.Err?.UnsupportedCanisterCall?.description);
  const {desk, token0, token1, expires} = await setup(ctx);
  const before = [await desk('metadata'), await desk('balances'), await desk('list_operations', 0n, 32)];
  const swap = intent(12, 2, 4000, {minimum: 2995n, expires, partial: true});
  const payload = encode('submit', swap);
  const full = await preview('submit', payload, alice, [{GenericDisplay: null}]);
  assert.deepEqual({...full.Ok.metadata}, {language: 'en', utc_offset_minutes: []});
  if (wire.submit_detailed) assert.deepEqual(await preview('submit_detailed', payload, alice, [{GenericDisplay: null}]), full);
  const text = full.Ok.consent_message.GenericDisplayMessage;
  for (const s of [alice.toText(), canisterId.toText(), token0.id.toText(), token1.id.toText(), String(expires),
    '4000 atoms of token 0', '4002 atoms of token 0', '2995 atoms of token 1', 'transfer fee 3 atoms',
    'Partial fill allowed', 'ICRC-2 spender', '3000 ppm', 'refunds the input', 'stay reserved after expiry']) assert.ok(text.includes(s), s);
  const cold = (await preview('submit', payload, anonymous)).Ok.consent_message.GenericDisplayMessage;
  assert.ok(cold.includes('anonymous preview') && !cold.includes(alice.toText()));
  const separate = (await preview('submit', payload, bob)).Ok.consent_message.GenericDisplayMessage;
  assert.ok(separate.includes(bob.toText()) && !separate.includes(alice.toText()));

  const staging = Buffer.from(await desk('staging_subaccount')).toString('hex');
  const sub = Array(32).fill(42);
  for (const [route, label] of ['Swap available', 'Swap staged', 'Swap using', 'Deposit staged',
    'Deposit using', 'Withdraw available'].entries()) {
    const call = intent(13, route, 100, {expires, zero_for_one:false, subaccount:route === 5 ? sub : []});
    const message = (await preview('submit', encode('submit', call))).Ok.consent_message.GenericDisplayMessage;
    assert.ok(message.includes(label));
    assert.ok(message.includes('100 atoms of token 1'));
    if (route === 1 || route === 3) assert.ok(message.includes('0x' + staging));
    if (route === 3 || route === 4) assert.ok(message.includes('failed transfer gives no credit'));
    if (route === 3 || route === 5) assert.ok(message.includes('97 atoms of token 1'));
    if (route === 5) assert.ok(message.includes('0x' + '2a'.repeat(32)));
  }

  const command = {
    id: 20n, op: 1, position: 0n, lower: -60, upper: 60, desired0: 3000n, desired1: 4000n,
    liquidity: [1001550n], minimum0: 0n, minimum1: 0n, other:anonymous.toUint8Array(),
    limit: 0, order: 0n, fee0: 2n, fee1: 3n, expires, subaccount: [],
  };
  const lp = async terms => {
    const result = await preview('liquidity', encode('liquidity', terms), alice, [{FieldsDisplay: null}]);
    if (wire.liquidity_detailed) assert.deepEqual(
      await preview('liquidity_detailed', encode('liquidity_detailed', terms), alice, [{FieldsDisplay: null}]), result);
    assert.ok(result.Ok, JSON.stringify(result.Err));
    return result.Ok.consent_message.FieldsDisplayMessage;
  };
  const mint = await lp(command);
  assert.match(mint.intent, /Open/);
  const fields = Object.fromEntries(mint.fields.map(([label, value]) => [label, value.Text.content]));
  assert.ok(fields.Settlement.includes('gross amount'));
  assert.equal(fields['Lower tick (inclusive)'], '-60');
  assert.equal(fields['Upper tick (exclusive)'], '60');
  assert.equal(fields['Minimum new liquidity'], '1001550');
  assert.equal(fields['Maximum pool debit'], '3000 atoms of token 0 and 4000 atoms of token 1');
  const existing = {...command, position: 1n, lower: 0, upper: 0, desired0: 0n, desired1: 0n, liquidity: []};
  for (const [label, args] of [
    [/Increase/, {op:2, desired0:100n}], [/Claim/, {op:3, subaccount:sub}], [/Remove/, {op:4, liquidity:[3n]}],
    [/Revoke/, {op:5}], [/Authorize/, {op:5, other:bob.toUint8Array()}],
    [/Transfer the entire/, {op:6, other:bob.toUint8Array(), order:1n}],
    [/Place/, {op:7, limit:120}], [/withdraw all/, {op:8, order:4n}],
  ]) {
    const entry = await lp({...existing,...args});
    assert.match(entry.intent,label);
    if (args.other) assert.ok(entry.fields.some(([,v]) => v.Text.content === bob.toText()));
  }
  for (const value of [
    await preview('set_mode', payload), await preview('submit', payload.slice(0,-1)),
    await preview('submit', Uint8Array.from([...payload,1])), await preview('liquidity', payload),
    await preview('submit', encode('submit',{...swap, fee0: 42n})),
    await preview('submit', encode('submit',{...swap, route: 9})),
    await preview('submit', encode('submit',{...swap, expires: 1n})),
    await preview('submit', encode('submit',{...swap, subaccount: sub})),
    await preview('liquidity', encode('liquidity',{...command, lower:-61})),
    await preview('liquidity', encode('liquidity',{...command, op:9})),
    await preview('liquidity', encode('liquidity',{...command, liquidity:[1n,2n,3n]})),
    await raw(Uint8Array.of(0xff),anonymous),
  ]) checkError(value);
  assert.deepEqual([await desk('metadata'),await desk('balances'),await desk('list_operations',0n,32)],before);
  assert.equal((await token0.allowance(alice)).allowance,0n);
}
export const seed = run;
