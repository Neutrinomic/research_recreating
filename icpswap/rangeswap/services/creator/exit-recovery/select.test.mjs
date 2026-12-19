import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {selector} from './select.mjs';

const who = 'a1'.repeat(28) + '02', where = '00000000023000000101';
const owner = Principal.fromHex(who), registry = Principal.fromHex(where);
const ledger = Principal.fromHex('00000000024000000101').toText();
const blob = hex => ({Blob: Uint8Array.from(Buffer.from(hex, 'hex'))});
const vault = {Array: [blob(where)]}, wallet = {Array: [blob(who)]};
const zeroSub = blob('00'.repeat(32)), staged = {Array: [blob(where), blob('1d' + who + '0000')]};
const created = 1_767_314_000_000_000_001n, second = 1_000_000_000n;
const pending = {owner: owner.toText(), registry: registry.toText(), ledger, destination: owner.toText(),
  sequence: 1, revision: 3, gross: 12n, fee: 3n, net: 9n, anchor: created - 60n * second,
  created, expires: created + 300n * second, status: 'pending', resolved: 0n, block: null};
const select = changes => selector({owner, registry, receipt: {...pending, ...changes}});
const word = n => n.toString(16).padStart(16, '0');
const memo = (ordinal, sequence) => blob('7273786578743031' + word(ordinal) + word(sequence));

function block(changes = {}) {
  const tx = {op: {Text: 'xfer'}, from: vault, to: wallet, amt: {Nat: 9n}, fee: {Nat: 3n},
    ts: {Nat: created}, memo: memo(7, 1), ...changes};
  return {ts: {Nat: created + 2n}, tx: {Map: Object.entries(tx)}};
}

test('default accounts, net amount, fee and exact request time identify the exit', () => {
  const matches = select();
  const fields = block();
  fields.tx.Map.reverse();
  assert.equal(matches(fields), true);
  assert.equal(matches({...fields, btype: {Text: '1xfer'}, ts: {Nat: pending.expires + 1n}}), true);
  for (const change of [{amt: {Nat: 12n}}, {amt: {Nat: 8n}}, {fee: {Nat: 2n}},
    {ts: {Nat: created + 1n}}, {ts: {Nat: created - 1n}}, {op: {Text: 'approve'}},
    {from: wallet, to: vault}, {from: staged}, {from: {Array: [blob('2201')]}},
    {to: {Array: [blob('b2'.repeat(28) + '02')]}}, {from: {Array: [blob(where), zeroSub]}},
    {to: {Array: [blob(who), zeroSub]}}, {spender: vault}]) {
    assert.equal(matches(block(change)), false);
  }
});

test('ordinary staging, pull and withdrawal cannot alias supplemental sequence one', () => {
  const matches = select();
  const ordinary = blob('7273787265673031' + word(7) + word(1));
  for (const route of [{from: staged, to: vault}, {from: wallet, to: vault, spender: vault},
    {from: vault, to: wallet}]) {
    assert.equal(matches(block({...route, memo: ordinary})), false);
  }
  for (const offset of [0,1,2,3,4,5,6,7,16,17,18,19,20,21,22,23]) {
    const changed = memo(7, 1);
    changed.Blob[offset] ^= 1;
    assert.equal(matches(block({memo: changed})), false);
  }
  for (const bad of [blob('7273787472653031' + word(7) + word(1)),
    blob('7273786578743031' + word(7) + word(1) + '00'), {Blob: memo(7, 1).Blob.slice(1)},
    memo(7, 0x100000001n), memo(0x100000007n, 1)]) {
    assert.equal(matches(block({memo: bad})), false);
  }
});

test('every owner sequence admits only possible ordinals, with a private ordinal left to the registry', () => {
  for (let sequence = 1; sequence <= 5616; ++sequence) {
    const delay = sequence === 1 ? 60n : sequence <= 16 ? 900n : 86400n;
    const anchor = created - delay * second;
    const matches = select({sequence, anchor});
    const last = 1023 * 16 + 5600 + Math.min(sequence, 16);
    for (const ordinal of [sequence, last]) assert.equal(matches(block({memo: memo(ordinal, sequence)})), true);
    for (const ordinal of [sequence - 1, last + 1]) assert.equal(matches(block({memo: memo(ordinal, sequence)})), false);
    if ([1, 2, 16, 17, 5616].includes(sequence)) {
      assert.throws(() => select({sequence, anchor: anchor + 1n}), /time/);
    }
  }
});

test('ambiguous types, duplicate fields and malformed transfers cannot supply evidence', () => {
  const matches = select(), fields = block(), entries = fields.tx.Map;
  for (const change of [{btype: {Text: '2xfer'}}, {ts: {Int: created}}, {ts: {Nat: -1n}},
    {fee: {Nat: 3n}}, {tx: {Map: entries.slice(1)}}, {tx: {Map: [entries[1], ...entries.slice(1)]}},
    {tx: {Map: [null, ...entries.slice(1)]}}, {tx: {Map: entries, Array: []}}]) {
    assert.equal(matches({...fields, ...change}), false);
  }
  for (const change of [{amt: {Int: 9n}}, {amt: {Nat: 9}}, {fee: {Nat: 3n, Int: 3n}},
    {ts: {Int: created}}, {memo: {Blob: [...memo(7, 1).Blob]}}, {from: {Array: []}},
    {to: {Array: [null]}}, {extra: {Text: 'extra'}}]) assert.equal(matches(block(change)), false);
  for (const bad of [null, undefined, {}]) assert.equal(matches(bad), false);
});

test('only normalized, pending, correctly scoped owner exits can start a scan', () => {
  for (const change of [{owner: ledger}, {registry: ledger}, {destination: ledger},
    {ledger: owner.toText()}, {ledger: registry.toText()}, {ledger: Principal.anonymous().toText()},
    {ledger: Principal.managementCanister().toText()}, {sequence: 0}, {sequence: 1n}, {sequence: 1.5},
    {sequence: 5617, anchor: 0n}, {revision: 0}, {revision: 65536}, {status: 'paid'}, {status: 'refused'},
    {block: 0n}, {resolved: created}, {gross: 1n << 64n}, {gross: 3n, net: 0n}, {net: 8n},
    {fee: -1n}, {fee: 3}, {anchor: -1n}, {created: undefined}, {expires: created},
    {expires: pending.expires + 1n}]) assert.throws(() => select(change));
});

test('large values and zero fee stay exact after the caller changes the original receipt', () => {
  const net = (1n << 64n) - 1n;
  const original = Principal.fromHex(who), receipt = {...pending, gross: net, net, fee: 0n};
  const matches = selector({owner: original, registry, receipt});
  original.toUint8Array()[0] ^= 1;
  receipt.sequence = 2;
  receipt.created++;
  receipt.net--;
  assert.equal(matches(block({amt: {Nat: net}, fee: {Nat: 0n}})), true);
  assert.equal(matches(block({amt: {Nat: net - 1n}, fee: {Nat: 0n}})), false);
});
