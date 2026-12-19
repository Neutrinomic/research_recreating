import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {creatorClient} from './client.mjs';

const who = i => Principal.selfAuthenticating(Uint8Array.of(i));
const owner = who(1), registry = who(2), manager = who(3), token = who(4);
const base = {ledger:manager, decimals:8}, quote = {ledger:token, decimals:8};
const bytes = p => p.toUint8Array();
const [a,b] = [manager,token].sort((a,b) => a.toText() < b.toText() ? -1 : 1);
const fund = {action:'fund', via:'pull', expires:200n};
const issue = {action:'issue', expires:200n};

function fixture() {
  const sub = new Uint8Array(32);
  sub[0] = bytes(owner).length;
  sub.set(bytes(owner),1);
  const records = new Map(), writes = [];
  const f = {
    records,writes, sub, owner, time:100n, rows:new Map(), grant:5n, grantExpiry:[],
    meta:{ledger:bytes(manager),enabled:true,ready:true,hash:Array(32).fill(1),available:1,
      price:3n,fee:2n,admissions:0,changes:1},
    wallet:{available:0n,high:0n,subaccount:[...sub]},
    registry:async (method,...args) => {
      if (method === 'metadata') return f.meta;
      if (method === 'wallet') return f.wallet;
      if (method === 'token_fee') return f.active === false ? null : {some:2n};
      if (method === 'get_pool') return null;
      if (method === 'operations') return [...f.rows.keys()].filter(id=>id>args[0]).slice(0,32);
      if (method === 'operation') return f.rows.get(args[0]) ?? {code:8};
      writes.push([method,...args]);
      if (f.reject) return {code:6};
      throw new Error('Dropped reply');
    },
    journal:{
      read:async k => structuredClone(records.get(k)),
      async insert(k,v) {
        if (records.has(k)) return false;
        records.set(k,structuredClone(v));
        f.afterWrite?.();
        return true;
      },
      async discard(k,v) {
        assert.deepEqual(records.get(k),v);
        records.delete(k);
      },
    },
  };
  f.client = (options={}) => creatorClient({
    owner,registry,manager,base,quote,feePpm:3000,quotePerBase:'1',poolHash:'01'.repeat(32),
    connected:()=>f.owner,now:async()=>f.time,registryCall:()=>f.registry,journal:f.journal,
    ledger:()=>({
      icrc1_fee:async()=>2n,
      icrc1_balance_of:async()=>8n,
      icrc2_allowance:async()=>({allowance:f.grant,expires_at:f.grantExpiry}),
    }),
    ...options,
  });
  return f;
}

test('wrong manager, stale hash, absent candidate and invalid tick produce no ledger recommendation',async()=>{
  for (const change of [f=>{f.meta.ledger=bytes(token);}, f=>{f.meta.hash[0]=0;},
    f=>{f.meta.available=0;}, f=>{f.active=false;}, f=>{f.wallet.subaccount[0]=0;},
    f=>{f.meta.admissions=126;},f=>{f.meta.ready=false;}]) {
    const f=fixture();
    change(f);
    await assert.rejects(f.client().review(fund));
    assert.deepEqual(f.writes,[]);
  }
  const f=fixture();
  await assert.rejects(f.client({quotePerBase:'1'+'0'.repeat(80)}).review(fund), /domain/);
  assert.throws(()=>f.client({quote:base}),/Identical/);
  assert.throws(()=>f.client({owner:Principal.anonymous()}),/principal/);
});

test('one-use review is immutable, bound to its session and rechecked after journaling',async()=>{
  const f=fixture(), c=f.client();
  const review=await c.review(fund);
  assert.throws(()=>{review.initial.sqrt[0]=99n;},TypeError);
  await assert.rejects(c.confirm(structuredClone(review)),/review/);
  const second=await c.review(fund);
  await assert.rejects(c.confirm(review),/review/);
  f.owner=who(9);
  await assert.rejects(c.confirm(second),/Wallet changed/);
  f.owner=owner;
  await assert.rejects(c.confirm(second),/review/);
  f.afterWrite=()=>{f.time=200n;};
  await assert.rejects(c.confirm(await c.review(fund)),/expired/);
  assert.equal(f.records.size,0);
  assert.deepEqual(f.writes,[]);
});

test('candidate withdrawal or a price change invalidates a reviewed issue',async()=>{
  for (const change of [f=>{f.meta.price=4n;},f=>{f.meta.available=0;}]) {
    const f=fixture(), c=f.client();
    f.wallet.available=8n;
    const r=await c.review(issue);
    change(f);
    await assert.rejects(c.confirm(r),/changed|candidate/);
    assert.deepEqual(f.writes,[]);
  }
});

test('allowance expiry must cover the approved command, including both fees',async()=>{
  const f=fixture(), c=f.client();
  f.grantExpiry=[199n];
  const r=await c.review(fund);
  assert.deepEqual([r.status,r.target.amount,r.target.minimumBalance],['ledger-required',5n,7n]);
  await assert.rejects(c.confirm(r),/review/);
  f.grantExpiry=[200n];
  assert.equal((await c.review(fund)).status,'review');
});

test('two instances cannot race an ambiguous debit, and a conflicting receipt is rejected',async()=>{
  const f=fixture(), c=f.client(), d=f.client();
  const x=await c.review(fund), y=await d.review(fund);
  const outcomes=await Promise.allSettled([c.confirm(x),d.confirm(y)]);
  assert.equal(outcomes.filter(r=>r.value?.status==='unknown').length,1);
  assert.equal(f.writes.length,1);
  assert.equal((await d.resume(1n)).status,'unknown');
  await assert.rejects(d.review(fund),/unresolved/);
  f.rows.set(1n,{code:0,id:1n,kind:2,ticket:1n,state:1,amount:8n,fee:2n,expires:200n,link:0n,sqrt:[0n,0n,0n]});
  await assert.rejects(d.resume(1n),/conflict/);
  await assert.rejects(d.review({action:'reconcile',request:1n}),/conflict/);
  assert.equal(f.writes.length,1);
});

test('explicit rejection permits a new review, with no silent retry',async()=>{
  const f=fixture(), c=f.client();
  f.reject=true;
  const r=await c.review(fund);
  assert.equal((await c.confirm(r)).status,'rejected');
  await assert.rejects(c.confirm(r),/review/);
  assert.equal((await c.review(fund)).id,1n);
  assert.equal(f.writes.length,1);
});

test('reserved admissions allow only a settled full-wallet exit and two attempts',async()=>{
  const f=fixture(), c=f.client();
  f.wallet.available=8n;
  f.meta.admissions=128;
  const exit={action:'withdraw',gross:8n,expires:200n};
  await assert.rejects(c.review({...exit,gross:7n}),/full wallet/);
  f.wallet.high=1n;
  const row={code:0,id:1n,kind:4,ticket:128n,state:4,amount:3n,fee:0n,expires:200n,
    ledger0:bytes(a),ledger1:bytes(b),tier:3000,link:0n,sqrt:[0n,0n,0n]};
  f.rows.set(1n,row);
  await assert.rejects(c.review(exit),/outstanding passcodes/);
  row.state=7;
  assert.equal((await c.review(exit)).net,6n);
  for (let id=2n; id<=3n; ++id) {
    f.wallet.high=id;
    ++f.meta.admissions;
    f.rows.set(id,{...row,kind:3,id,ticket:127n+id,state:3,amount:8n,fee:2n});
    if (id===2n) assert.equal((await c.review(exit)).gross,8n);
  }
  await assert.rejects(c.review(exit),/attempts exhausted/);
  assert.deepEqual(f.writes,[]);
});

test('history follows the exclusive cursor and rejects a duplicate right beyond the first page',async()=>{
  const f=fixture();
  f.wallet.high=33n;
  for (let id=1n; id<=33n; ++id) f.rows.set(id,{code:0,id,ticket:id,kind:id===33n ? 4 : 2,
    state:id===33n ? 4 : 2,amount:3n,fee:0n,ledger0:bytes(a),ledger1:bytes(b),tier:3000,
    link:0n,sqrt:[0n,0n,0n]});
  await assert.rejects(f.client().review(fund),/Existing passcode/);
  await assert.rejects(f.client({feePpm:500}).review({action:'return',issuance:33n,expires:200n}),/another pair/);
});
