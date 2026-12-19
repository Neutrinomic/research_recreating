import assert from 'node:assert/strict';
import test from 'node:test';
import {returnBlocks} from './return-blocks.mjs';

const pool = Uint8Array.of(20,1), foreign = Uint8Array.of(30,1), pair = Uint8Array.of(31,1);
const alice = Uint8Array.of(40,2), bob = Uint8Array.of(41,2);
const memo = Uint8Array.of(114,115,120,98,97,99,107,49, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,1);
const unknown = {slot:0, ledger:foreign, owner:alice, sent_at:701n,
  status:{code:0,state:2,id:1n,gross:100n,fee:4n,expires:900n,block:null}};
const paid = {...unknown,sent_at:null,status:{...unknown.status,state:3,block:{some:0n}}};
const refused = {...unknown,sent_at:null,status:{...unknown.status,state:4}};
const account = (...blobs) => ({Array:blobs.map(Blob => ({Blob}))});
const staging = owner => Uint8Array.of(owner.length,...owner,...Array(31-owner.length).fill(0));
function transfer({sender=pool,owner=alice,tag=memo,fee=4n,ts=701n}={}) {
  return {Map:[
    ['btype',{Text:'1xfer'}], ['ts',{Nat:ts+1n}],
    ['tx',{Map:[
      ['op',{Text:'xfer'}], ['from',account(sender,staging(owner))], ['to',account(owner)],
      ['amt',{Nat:100n-fee}], ['fee',{Nat:fee}], ['memo',{Blob:tag.slice()}], ['ts',{Nat:ts}],
    ]}],
  ]};
}
const tx = block => Object.fromEntries(block.Map).tx.Map;
const field = (block,name) => Object.fromEntries(tx(block))[name];
const check = (rows,blocks,used=new Set()) => returnBlocks(rows,foreign,pool,blocks,used);

test('UNKNOWN finds block zero without settling or editing the row', () => {
  const row = structuredClone(unknown), used = new Set();
  assert.deepEqual(check([row],[transfer()],used),[{slot:0,block:0n}]);
  assert.deepEqual(used,new Set([0n]));
  assert.deepEqual(row,unknown);
});

test('PAID at block zero and the same index on another ledger are distinct', () => {
  const staged = {...paid,slot:128,ledger:pair,status:{...paid.status,fee:2n}};
  const tag = memo.slice();
  tag[15] = 128;
  const rows = [staged,paid], a = new Set(), b = new Set();
  assert.deepEqual(check(rows,[transfer()],a),[{slot:0,block:0n}]);
  const blocks = [transfer({tag,fee:2n})];
  assert.deepEqual(returnBlocks(rows,pair,pool,blocks,b),[{slot:128,block:0n}]);
  assert.deepEqual(a,b);
  assert.throws(() => returnBlocks(rows,pair,pool,[transfer()],new Set()));
});

test('REFUSED consumes no block, even with an identical memo from another pool', () => {
  const used = new Set();
  const incoming = transfer({sender:Uint8Array.of(77,1)});
  assert.deepEqual(check([refused],[incoming],used),[{slot:0,block:null}]);
  assert.equal(used.size,0);
  assert.throws(() => check([refused],[transfer()],used));
  assert.equal(used.size,0);
});

test('ordinary receipts, unresolved returns and a refusal keep separate evidence', () => {
  const second = {...refused,slot:1,owner:bob};
  const used = new Set([0n]);
  const ordinary = transfer({tag:Buffer.from('rsxswap1')});
  const debit = transfer();
  debit.Map.push(['phash',{Blob:new Uint8Array(32)}]);
  assert.deepEqual(check([second,unknown],[ordinary,debit],used),
    [{slot:1,block:null},{slot:0,block:1n}]);
  assert.deepEqual(used,new Set([0n,1n]));
});

test('scan matches by physical slot and full u64 ID, independent of row and block order', () => {
  const staged = {...unknown,ledger:pair,slot:131199,owner:bob,
    status:{...unknown.status,id:0xfedcba9876543210n}};
  const tag = Uint8Array.of(...memo.slice(0,8), 0,0,0,0,0,2,0,127,
    0xfe,0xdc,0xba,0x98,0x76,0x54,0x32,0x10);
  const second = {...paid,slot:128,ledger:pair};
  const firstMemo = memo.slice();
  firstMemo[15] = 128;
  const blocks = [transfer({tag:firstMemo}),transfer({sender:alice}),transfer({tag,owner:bob})];
  const used = new Set([1n]);
  assert.deepEqual(returnBlocks([staged,second],pair,pool,blocks,used),
    [{slot:131199,block:2n},{slot:128,block:0n}]);
  assert.deepEqual(used,new Set([0n,1n,2n]));
});

test('reject missing, reused, ambiguous and incorrectly named blocks atomically', () => {
  for (const row of [unknown,paid]) {
    assert.throws(() => check([row],[]));
    assert.throws(() => check([row],[transfer()],new Set([0n])));
    assert.throws(() => check([row],[transfer(),transfer()]));
    assert.throws(() => check([row],[transfer(),transfer({owner:bob})]));
    assert.throws(() => check([row,row],[transfer()]));
    assert.throws(() => check([row,{...row,owner:bob}],[transfer()]));
  }
  assert.throws(() => check([paid],[transfer({sender:bob}),transfer()]));
  const used = new Set(), missing = {...unknown,slot:1,owner:bob};
  assert.throws(() => check([paid,missing],[transfer()],used));
  assert.equal(used.size,0);
});

test('reject unsettled dispatch, dispute, invalid terms and inconsistent receipt shapes', () => {
  for (const patch of [
    {state:0},{state:1},{state:5},{state:6},{code:1},{block:{some:0n}},
    {id:0n},{id:1n<<64n},{fee:-1n},{gross:4n},{gross:101n},{fee:3n},{expires:701n},
    {expires:3_600_000_000_702n},{id:1},{state:3,block:null},{state:3,block:{some:0}},
    {state:4,block:{some:0n}},
  ]) {
    const row = {...unknown,status:{...unknown.status,...patch}};
    assert.throws(() => check([row],[transfer()]));
  }
  for (const patch of [{sent_at:null},{sent_at:700n},{slot:-1},{slot:131200},{slot:0.1},
    {owner:pool},{owner:Uint8Array.of(4)},{owner:new Uint8Array()}]) {
    assert.throws(() => check([{...unknown,...patch}],[transfer()]));
  }
});

test('reject wrong caller, spender, owner, staging subaccount or explicit default destination', () => {
  for (const change of [
    b => field(b,'from').Array[0].Blob = bob,
    b => field(b,'from').Array.pop(),
    b => field(b,'from').Array[1].Blob[0]++,
    b => field(b,'from').Array[1].Blob[31]++,
    b => field(b,'to').Array[0].Blob = bob,
    b => field(b,'to').Array.push({Blob:new Uint8Array(32)}),
    b => tx(b).push(['spender',account(pool)]),
  ]) {
    const block = transfer();
    change(block);
    assert.throws(() => check([paid],[block]),String(change));
  }
});

test('reject a changed type, timestamp, amount, fee, memo prefix, slot or request', () => {
  for (const change of [
    b => b.Map[0][1].Text = '2xfer',
    b => b.Map[1][1].Nat = -1n,
    b => b.Map.push(['fee',{Nat:4n}]),
    b => field(b,'op').Text = 'approve',
    b => field(b,'amt').Nat++,
    b => field(b,'fee').Nat--,
    b => field(b,'ts').Nat++,
    b => field(b,'memo').Blob[0]++,
    b => field(b,'memo').Blob[15]++,
    b => field(b,'memo').Blob[23]++,
    b => field(b,'memo').Blob = memo.slice(0,23),
  ]) {
    const block = transfer();
    change(block);
    assert.throws(() => check([unknown],[block]),String(change));
  }
});

test('distinguish the send deadline from the later ledger observation', () => {
  assert.deepEqual(check([paid],[transfer({ts:899n})]),[{slot:0,block:0n}]);
  assert.throws(() => check([paid],[transfer({ts:900n})]));
  assert.throws(() => check([paid],[transfer({ts:0n})]));
  const block = transfer();
  block.Map[1][1].Nat = 700n;
  assert.throws(() => check([paid],[block]));
});

test('reject duplicate map keys, missing fields, wrong variants and malformed records', () => {
  for (const change of [
    b => b.Map.push(b.Map[0]),
    b => b.Map.push(['tx',b.Map[2][1]]),
    b => tx(b).unshift(['fee',{Nat:0n}]),
    b => tx(b).pop(),
    b => tx(b).push(['unknown',{Nat:1n}]),
    b => field(b,'amt').Int = 96n,
    b => field(b,'ts').Nat = 701,
    b => b.Map = null,
  ]) {
    const block = transfer();
    change(block);
    assert.throws(() => check([paid],[block]),String(change));
  }
});
