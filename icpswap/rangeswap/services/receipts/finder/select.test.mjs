import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {selector} from './select.mjs';

const ownerHex = 'ab'.repeat(28) + '02', poolHex = '00000000023000000101';
const owner = Principal.fromHex(ownerHex), pool = Principal.fromHex(poolHex);
const expires = 1_767_314_000_000_000_000n;
const gross = 9_007_199_254_741_015n, fee = 10_000n;
const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'));
const blob = hex => ({Blob: bytes(hex)});
const wallet = {Array: [blob(ownerHex)]}, vault = {Array: [blob(poolHex)]};
const staging = {Array: [blob(poolHex), blob('1d' + ownerHex + '0000')]};
const zeroSub = blob('00'.repeat(32));
const terms = {owner, pool, expires, gross, fee};
const paired = {...terms, kind: 'paired', id: 0xfedcba9876543210n};
const foreign = {...paired, kind: 'foreign'};
const renewal = {...terms, kind: 'renewal', id: 1n, transaction: 0x10204n, subaccount: new Uint8Array()};
// Explicit Wire memo examples. The renewal's slot is 0x00010203.
const memos = {
  paired: '7273786261636b31' + '0000000000000080' + 'fedcba9876543210',
  foreign: '7273786261636b31' + '000000000000007f' + 'fedcba9876543210',
  renewal: '7273787377617031' + '0000000000000001' + '0203010700000100',
};
function block({kind}, changes = {}) {
  const tx = {
    amt: {Nat: 9_007_199_254_731_015n}, fee: {Nat: 10_000n}, op: {Text: 'xfer'},
    from: kind === 'renewal' ? vault : staging, to: wallet, memo: blob(memos[kind]),
    ts: {Nat: expires - 1n}, ...changes,
  };
  return {ts: {Nat: expires + 100n}, phash: blob('aa'.repeat(32)), tx: {Map: Object.entries(tx)}};
}

for (const request of [paired, foreign, renewal]) {
  const {kind} = request;
  test(kind + ' accepts the ledger layout with or without the explicit transfer type', () => {
    const select = selector(request), fields = block(request);
    assert.equal(select(fields), true);
    fields.btype = {Text: '1xfer'};
    fields.tx.Map.reverse();
    assert.equal(select(fields), true);
    assert.equal(select({...fields, btype: {Text: '2xfer'}}), false);
    assert.equal(select({...fields, fee: {Nat: fee}}), false);
    assert.equal(select({...fields, ts: {Int: expires}}), false);
  });

  test(kind + ' rejects changed economics, accounts, transaction fields and malformed values', () => {
    const select = selector(request);
    for (const change of [
      {amt: {Nat: gross}}, {amt: {Nat: gross - fee - 1n}}, {fee: {Nat: fee + 1n}},
      {amt: {Int: gross - fee}}, {fee: {Nat: Number(fee)}}, {fee: {Nat: fee, Int: fee}},
      {spender: vault}, {op: {Text: 'approve'}}, {unrecognized: {Text: 'x'}},
      {from: kind === 'renewal' ? staging : vault}, {from: wallet}, {to: vault},
      {from: {Array: [blob(poolHex), zeroSub]}}, {to: {Array: [...wallet.Array, zeroSub]}},
      {from: {Array: [blob(poolHex), blob('1d' + 'cd'.repeat(28) + '020000')]}},
      {memo: blob(memos[kind].slice(0, -2))}, {memo: blob(memos[kind] + '00')},
      {memo: {Blob: [...bytes(memos[kind])]}}, {ts: {Nat: -1n}}, {ts: {Nat: 1n << 64n}},
    ]) assert.equal(select(block(request, change)), false, Object.keys(change).join(','));
    const fields = block(request), entries = fields.tx.Map;
    for (const malformed of [undefined, null, {}, {...fields, tx: {Map: entries.slice(1)}},
      {...fields, tx: {Map: [entries[1], ...entries.slice(1)]}},
      {...fields, tx: {Map: [null, ...entries.slice(1)]}}]) {
      assert.equal(select(malformed), false);
    }
  });
}

test('paired and foreign windows never overlap, including at the physical slot limits', () => {
  const pair = selector(paired), other = selector(foreign);
  for (const [slot, isPair, isForeign] of [
    [0n, false, true], [127n, false, true], [128n, true, false],
    [131_199n, true, false], [131_200n, false, false], [1n << 63n, false, false],
  ]) {
    const memo = Buffer.from(memos.paired, 'hex');
    memo.writeBigUInt64BE(slot, 8);
    const fields = block(paired, {memo: {Blob: memo}});
    assert.equal(pair(fields), isPair);
    assert.equal(other(fields), isForeign);
  }
});

test('only the exact memo family, request and renewal transaction match', () => {
  for (const request of [paired, foreign, renewal]) {
    const select = selector(request);
    for (let i = 0; i < 24; i++) {
      if (request !== renewal && i >= 8 && i < 16) continue; // private return slot
      const memo = blob(memos[request.kind]);
      memo.Blob[i] ^= 1;
      assert.equal(select(block(request, {memo})), false, request.kind + ' memo offset ' + i);
    }
  }
  const first = selector({...renewal, transaction: 1n});
  const memo = blob('727378737761703100000000000000010000010700000000');
  assert.equal(first(block(renewal, {memo})), true);
  assert.equal(selector(renewal)(block(renewal, {memo})), false);
});

test('staging returns dispatch within one hour before expiry, renewed outputs may send later', () => {
  for (const request of [paired, foreign, renewal]) {
    const select = selector(request);
    const sentAt = Nat => select(block(request, {ts: {Nat}}));
    const start = expires - (request === renewal ? 300n : 3600n) * 1_000_000_000n;
    assert.equal(sentAt(start - 1n), false);
    assert.equal(sentAt(start), true);
    assert.equal(sentAt(expires - 1n), true);
    assert.equal(sentAt(expires), request === renewal);
    assert.equal(sentAt(expires + 1n), request === renewal);
  }
});

test('invalid request bindings fail before the first block', () => {
  for (const bad of [{kind: 'ordinary'}, {id: 0n}, {id: 1}, {gross: fee}, {fee: -1n},
    {expires: 0n}, {owner: pool}, {owner: Principal.anonymous()}, {pool: Principal.managementCanister()},
    {transaction: 0n}, {transaction: 1n << 32n}, {transaction: 1}, {transaction: undefined},
    {subaccount: new Uint8Array(32)}, {subaccount: []}]) {
    assert.throws(() => selector({...renewal, ...bad}));
  }
});
