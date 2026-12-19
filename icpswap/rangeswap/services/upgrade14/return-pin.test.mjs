import test from 'node:test';
import assert from 'node:assert/strict';
import {checkStaging} from './return-pin.mjs';

const pool=Uint8Array.of(7,1), owner=Uint8Array.of(8,2);
const staging=p=>Uint8Array.of(p.length,...p,...Array(31-p.length).fill(0));
const deposit=(n,payer=owner)=>({Map:[['tx',{Map:[
  ['op',{Text:'xfer'}],['amt',{Nat:n}],['fee',{Nat:3n}],['from',{Array:[{Blob:payer}]}],
  ['to',{Array:[{Blob:pool},{Blob:staging(owner)}]}],
]}]]});
const rows=[{slot:128,owner,status:{gross:100n}}];
const check=(blocks,staged,block=1n)=>checkStaging(rows,[{slot:128,block}],
  {blocks,wallets:[{owner,staged}],fee:3n},pool,staging);
// returnBlocks checks the actual outgoing transaction. These tests isolate
// the independent pre-debit gross and post-debit staging checks.
const transfer={Map:[['tx',{Map:[['op',{Text:'xfer'}]]}]]};

test('a later top-up cannot make an earlier short deposit whole',()=>{
  check([deposit(100n),transfer,deposit(3n)],3n);
  assert.throws(()=>check([deposit(99n),transfer,deposit(4n)],3n),/staged gross/);
  assert.throws(()=>check([deposit(100n),transfer,deposit(3n)],0n),/staging balance/);
});

test('enrollment matches the original payer and cannot silently accept extra fees',()=>{
  assert.throws(()=>check([deposit(100n,pool),transfer],0n),/staging payer/);
  const changed=deposit(100n);
  changed.Map[0][1].Map[2][1].Nat=2n;
  assert.throws(()=>check([changed,transfer],0n));
});

test('a refusal preserves the entire staged gross even without a block',()=>{
  check([deposit(60n),deposit(40n)],100n,null);
  assert.throws(()=>check([deposit(99n)],99n,null),/refused return missing gross/);
  assert.throws(()=>check([deposit(100n)],0n,null),/staging balance/);
});
