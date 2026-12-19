import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {selector} from './select.mjs';

const who = 'a1'.repeat(28) + '02', where = '00000000023000000101';
const owner = Principal.fromHex(who), registry = Principal.fromHex(where);
const blob = hex => ({Blob: Uint8Array.from(Buffer.from(hex, 'hex'))});
const wallet = {Array: [blob(who)]}, vault = {Array: [blob(where)]};
const staging = {Array: [blob(where), blob('1d' + who + '0000')]};
const zeroSub = blob('00'.repeat(32));
const created = 1_767_314_000_000_000_001n;
const memo = '7273787265673031' + '0000000000000007' + 'fedcba9876543210';
const pending = {ticket: 7n, id: 0xfedcba9876543210n, created, expires: created + 3_600_000_000_000n,
  state: 1, block: null, gross: 10n, fee: 2n, net: 8n};
const stage = {...pending, kind: 1, amount: 10n};
const pull = {...pending, kind: 2, amount: 8n};
const withdraw = {...pending, kind: 3, amount: 10n};
const select = receipt => selector({owner, registry, receipt});
const parties = {
  1: {from: staging, to: vault},
  2: {from: wallet, to: vault, spender: vault},
  3: {from: vault, to: wallet},
};
function block(kind, changes = {}) {
  const tx = {op: {Text: 'xfer'}, amt: {Nat: 8n}, fee: {Nat: 2n}, ts: {Nat: created},
    memo: blob(memo), ...parties[kind], ...changes};
  return {ts: {Nat: created + 5n}, tx: {Map: Object.entries(tx)}, phash: blob('aa'.repeat(32))};
}

for (const [label, receipt] of [['stage', stage], ['pull', pull], ['withdraw', withdraw]]) {
  const {kind} = receipt;
  test(label + ' matches only the intended transfer direction and fee basis', () => {
    const matches = select(receipt);
    for (const route of [1, 2, 3]) assert.equal(matches(block(route)), route === kind);
    const fields = block(kind);
    fields.tx.Map.reverse();
    assert.equal(matches({...fields, btype: {Text: kind === 2 ? '2xfer' : '1xfer'}}), true);
    assert.equal(matches({...fields, btype: {Text: kind === 2 ? '1xfer' : '2xfer'}}), false);
    assert.equal(matches({...fields, fee: {Nat: 2n}}), false);
    assert.equal(matches({...fields, ts: {Int: created}}), false);
    assert.equal(matches({...fields, ts: {Nat: receipt.expires + 1n}}), true);
    for (const changed of [{amt: {Nat: 10n}}, {amt: {Nat: 6n}}, {fee: {Nat: 1n}},
      {ts: {Nat: created + 1n}}, {ts: {Nat: created - 1n}}, {op: {Text: 'approve'}},
      {from: {Array: []}}, {from: {Array: [blob(where), zeroSub]}},
      {to: {Array: [...parties[kind].to.Array, zeroSub]}}, {spender: wallet}]) {
      assert.equal(matches(block(kind, changed)), false);
    }
  });

  test(label + ' checks every memo byte, including both registry ticket and user request', () => {
    const matches = select(receipt);
    for (let offset = 0; offset < 24; ++offset) {
      const m = blob(memo);
      m.Blob[offset] ^= 1;
      assert.equal(matches(block(kind, {memo: m})), false);
    }
    for (const bytes of [memo.slice(2), memo + '00', '7273786578743031' + memo.slice(16),
      '7273787472653031' + memo.slice(16)]) {
      assert.equal(matches(block(kind, {memo: blob(bytes)})), false);
    }
  });
}

test('pull requires a default registry spender and the precise owner default account', () => {
  const matches = select(pull);
  const fields = block(2);
  fields.tx.Map = fields.tx.Map.filter(([name]) => name !== 'spender');
  assert.equal(matches(fields), false);
  for (const change of [{spender: {Array: [blob(where), zeroSub]}}, {spender: staging},
    {from: vault}, {from: {Array: [blob(who), zeroSub]}}, {from: {Array: [blob('ab02')]}}]) {
    assert.equal(matches(block(2, change)), false);
  }
});

test('stage uses a length-prefixed principal padded to exactly 32 bytes', () => {
  const matches = select(stage);
  for (const bad of [who + '000000', '1d' + who, '1c' + who + '0000', '1d' + who + '0001',
    '1d' + 'b2'.repeat(28) + '020000']) {
    assert.equal(matches(block(1, {from: {Array: [blob(where), blob(bad)]}})), false);
  }
  const short = selector({owner: Principal.fromHex('1101'), registry, receipt: stage});
  assert.equal(short(block(1, {from: {Array: [blob(where), blob('021101' + '00'.repeat(29))]}})), true);
});

test('rejects duplicate keys, missing or surplus fields, malformed entries and ambiguous types', () => {
  const matches = select(withdraw), fields = block(3), entries = fields.tx.Map;
  for (const change of [{amt: {Int: 8n}}, {amt: {Nat: 8}}, {fee: {Nat: 2n, Int: 2n}},
    {memo: {Blob: [...blob(memo).Blob]}}, {extra: {Text: 'extra'}}, {from: {Array: [null]}}]) {
    assert.equal(matches(block(3, change)), false);
  }
  for (const bad of [undefined, null, {}, {...fields, tx: {Map: entries.slice(1)}},
    {...fields, tx: {Map: [entries[1], ...entries.slice(1)]}},
    {...fields, tx: {Map: [null, ...entries.slice(1)]}}]) {
    assert.equal(matches(bad), false);
  }
});

test('only valid pending receipts may start a scan', () => {
  for (const change of [{ticket: 0n}, {id: 0n}, {ticket: 1}, {id: 1n << 64n},
    {kind: 0}, {kind: 4}, {kind: 6}, {state: 2}, {state: 3}, {block: 0n},
    {amount: 2n}, {amount: 0n}, {amount: -1n}, {amount: 1_000_000_000_001n, gross: undefined, net: undefined},
    {gross: 8n}, {net: 10n}, {fee: -1n}, {created: undefined}, {expires: created},
    {expires: stage.expires + 1n}]) assert.throws(() => select({...stage, ...change}));
  assert.throws(() => select({...pull, fee: (1n << 64n) - 1n, gross: undefined}));
  for (const bad of [{owner: registry}, {registry: Principal.managementCanister()},
    {owner: Principal.anonymous()}]) {
    assert.throws(() => selector({owner, registry, receipt: withdraw, ...bad}));
  }
});

test('zero fees and large withdrawals use exact integer arithmetic', () => {
  const amount = (1n << 64n) - 1n;
  const matches = select({...withdraw, amount, gross: amount, net: amount, fee: 0n});
  assert.equal(matches(block(3, {amt: {Nat: amount}, fee: {Nat: 0n}})), true);
  assert.equal(matches(block(3, {amt: {Nat: amount - 1n}, fee: {Nat: 0n}})), false);
});

test('changing caller-owned buffers or terms after selection cannot retarget the scan', () => {
  const original = Principal.fromHex(who), terms = {...stage};
  const matches = selector({owner: original, registry, receipt: terms});
  original.toUint8Array()[1] ^= 1;
  terms.id += 1n;
  terms.created += 1n;
  assert.equal(matches(block(1)), true);
  assert.equal(matches(block(1, {ts: {Nat: terms.created}})), false);
});
