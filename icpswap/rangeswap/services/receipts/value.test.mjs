import test from 'node:test';
import assert from 'node:assert/strict';
import {blockHash, decimal} from './certified.mjs';

// https://github.com/dfinity/ICRC-1/blob/main/standards/ICRC-3/HASHINGVALUES.md
const transfer = {Map: [
  ['from', {Blob: Buffer.from('00abcdef0012340056789a00bcdef000012345678900abcdef01', 'hex')}],
  ['to', {Blob: Buffer.from('00ab0def0012340056789a00bcdef000012345678900abcdef01', 'hex')}],
  ['amount', {Nat: 42n}],
  ['created_at', {Nat: 1699218263n}],
  ['memo', {Nat: 0n}],
]};
const vectors = [
  [{Nat: 42n}, '684888c0ebb17f374298b65ee2807526c066094c701bcc7ebbe1c1095f494fc1'],
  [{Int: -42n}, 'de5a6f78116eca62d7fc5ce159d23ae6b889b365a1739ad2cf36f925a140d0cc'],
  [{Text: 'Hello, World!'}, 'dffd6021bb2bd5b0af676290809ec3a53191dd81c7f70a4b28688a362182986f'],
  [{Blob: Uint8Array.of(1, 2, 3, 4)}, '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a'],
  [{Array: [{Nat: 3n}, {Text: 'foo'}, {Blob: Uint8Array.of(5, 6)}]},
    '514a04011caa503990d446b7dec5d79e19c221ae607fb08b2848c67734d468d6'],
  [transfer, 'c56ece650e1de4269c5bdeff7875949e3e2033f85b2d193c2ff4f7f78bdcfc75'],
];

for (const [value, expected] of vectors) {
  test('ICRC-3 published ' + Object.keys(value)[0] + ' vector', () => assert.equal(blockHash(value), expected));
}

test('map order is immaterial, duplicate or unsupported keys fail closed', () => {
  assert.equal(blockHash({Map: transfer.Map.toReversed()}), blockHash(transfer));
  assert.throws(() => blockHash({Map: [...transfer.Map, transfer.Map[0]]}), /duplicate map key/);
  assert.throws(() => blockHash({Map: [['_isPrincipal', {Nat: 1n}]]}), /unsupported/);
});

test('reject malformed values and excessive depth', () => {
  for (const invalid of [{Nat: -1n}, {Nat: 42}, {Int: 1n, Text: 'a'}, {Bogus: true}]) {
    assert.throws(() => blockHash(invalid));
  }
  let nested = {Nat: 0n};
  for (let i = 0; i < 33; i++) nested = {Array: [nested]};
  assert.throws(() => blockHash(nested), /malformed/);
});

test('checkpoint numbers preserve the entire u64 range with canonical text', () => {
  assert.equal(decimal('0'), 0n);
  assert.equal(decimal('18446744073709551615'), 2n ** 64n - 1n);
  for (const invalid of ['-1', '00', '1e3', ' 3', '18446744073709551616', 3]) {
    assert.throws(() => decimal(invalid), /checkpoint number/);
  }
});
