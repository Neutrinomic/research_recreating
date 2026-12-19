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

const MAX = (1n << 64n)-1n;
const exit = {action:'withdraw',gross:8n,expires:200n};
const queries = (...names) => Object.fromEntries(names.map(name=>[name,{mode:'query'}]));
const legacy = queries('metadata','wallet','operation','operations','get_pool','pool_by_creation','token_fee');
const modern = {...legacy, ...queries('growth_capacity','growth_review','passcodes','creations')};

function fixture() {
  const sub = new Uint8Array(32);
  sub[0] = bytes(owner).length;
  sub.set(bytes(owner),1);
  const records = new Map(), writes = [];
  const f = {
    records,writes, reads:[], sub,
    cap:{row_limit:37888,ordinary_limit:32768,owner_limit:1024,pool_limit:128,
      rights_limit:1024,exit_limit:4,records:65536n,owners:4,rights:0,exit_attempts:4},
    review:{pending:0,rights:0,matching:false,funding:false},
    owner, time:100n, rows:new Map(), grant:5n, grantExpiry:[],
    meta:{ledger:bytes(manager),enabled:true,ready:true,hash:Array(32).fill(1),available:1,
      price:3n,fee:2n,admissions:30000,changes:1},
    wallet:{available:0n,high:0n,subaccount:[...sub]},
    registry:async (method,...args) => {
      f.reads.push(method);
      if (method === 'growth_capacity') {
        f.onCapacity?.();
        return {ordinary_remaining:Math.max(0,32768-f.meta.admissions),...f.cap};
      }
      if (method === 'growth_review') {
        assert.deepEqual(args,[bytes(a),bytes(b),3000]);
        return f.absent ? null : {some:{records:f.cap.records,admissions:f.meta.admissions,
          high:f.wallet.high,...f.review}};
      }
      if (method === 'metadata') return f.meta;
      if (method === 'wallet') return f.wallet;
      if (method === 'token_fee') return f.active === false ? null : {some:2n};
      if (method === 'get_pool') return null;
      if (method === 'operations') return [...f.rows.keys()].filter(id=>id>args[0]).slice(0,args[1]);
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
    registryWire:modern, owner,registry,manager,base,quote,feePpm:3000,quotePerBase:'1',poolHash:'01'.repeat(32),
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

test('legacy rejection remains intact, a partial interface or failed query cannot downgrade', async()=>{
  const f = fixture();
  f.meta.admissions=126;
  await assert.rejects(f.client({registryWire:legacy}).review(fund),/admissions/);
  assert.ok(f.reads.includes('operations'));
  for (const registryWire of [undefined,{}, {...legacy,...queries('growth_capacity')},
    {...legacy,...queries('growth_review')},{...modern,growth_capacity:{mode:'update'}}]) {
    assert.throws(()=>f.client({registryWire}),/Wire|Incomplete/);
  }
  f.reads=[];
  f.onCapacity=()=>{throw new Error('Ledger offline');};
  await assert.rejects(f.client().review(fund),/offline/);
  assert.deepEqual(f.reads,['growth_capacity']);
  assert.deepEqual(f.writes,[]);
});

test('indexed funding reads stay constant near saturation and refuse stale or malformed snapshots',async()=>{
  for (const adjust of [
    f=>{f.review.high=1n;}, f=>{f.review.admissions=42;}, f=>{f.review.records=1n;},
    f=>{f.review.matching=true;}, f=>{f.review.funding=true;}, f=>{f.review.rights=1;},
    f=>{f.cap.exit_attempts=5;}, f=>{f.cap.ordinary_remaining=2;},
    f=>{f.absent=true;}, f=>{f.onCapacity=()=>++f.cap.records;},
  ]) {
    const f=fixture();
    adjust(f);
    await assert.rejects(f.client().review(fund), /capacity|changed/);
    assert.deepEqual(f.writes,[]);
  }
  const f=fixture();
  f.meta.admissions=32765;
  f.wallet.high=30000n;
  const r=await f.client().review(fund);
  assert.equal(r.id,30001n);
  assert.equal(f.reads.length,8);
  assert.ok(!f.reads.includes('operations'));
  assert.throws(()=>{r.ownerReview.matching=true;},TypeError);
  f.meta.admissions=32766;
  await assert.rejects(f.client().review(fund),/admissions/);
  f.meta.admissions=32765;
  f.cap.rights=1024;
  await assert.rejects(f.client().review(fund), /passcode capacity/);
  f.cap.rights=0;
  Object.assign(f.review,{funding:true,pending:1});
  await assert.rejects(f.client().review(fund), /pending funding/);
});

test('approval binds rights, matching, pending and wallet through journal insertion',async()=>{
  for (const adjust of [
    f=>{f.review.pending=1;},
    f=>{f.review.rights=1; f.cap.rights=1;},
    f=>{f.review.matching=true; f.review.rights=1; f.cap.rights=1;},
    f=>{f.wallet.high=1n;},
    f=>{f.owner=who(9);},
    f=>{f.meta.available=0;},
    f=>{f.meta.admissions=32767;},
  ]) {
    for (const late of [false,true]) {
      const f=fixture(), c=f.client();
      f.wallet.available=8n;
      const r=await c.review(issue);
      if (late) f.afterWrite=()=>adjust(f); else adjust(f);
      await assert.rejects(c.confirm(r), /changed|Existing|candidate|admissions/);
      assert.equal(f.records.size,0);
      assert.deepEqual(f.writes,[]);
      await assert.rejects(c.confirm(r), /review|changed/);
    }
  }
});

test('preserve request room for launch, return and full protected withdrawals',async()=>{
  const f=fixture(), c=f.client();
  f.wallet.high=MAX-8n;
  assert.equal((await c.review(fund)).id,MAX-7n);
  f.wallet.high=MAX-7n;
  await assert.rejects(c.review(fund), /numbers/);
  f.wallet.available=8n;
  assert.equal((await c.review(issue)).id,MAX-6n);
  f.wallet.high=MAX-6n;
  await assert.rejects(c.review(issue), /numbers/);
  f.wallet.high=MAX-5n;
  f.cap.rights=f.review.rights=1;
  f.review.matching=true;
  f.cap.ordinary_remaining=0;
  f.rows.set(MAX-5n,{code:0,id:MAX-5n,kind:4,ticket:30000n,state:4,amount:3n,fee:0n,expires:200n,
    ledger0:bytes(a),ledger1:bytes(b),tier:3000,link:0n,sqrt:[0n,0n,0n]});
  await assert.rejects(c.review(exit),/outstanding/);
  await assert.rejects(c.review({...exit,gross:7n}),/full wallet/);
  const refund=await c.review({action:'return',issuance:MAX-5n,expires:200n});
  assert.deepEqual([refund.id,refund.link],[MAX-4n,30000n]);
  f.review.matching=false;
  f.cap.rights=f.review.rights=0;
  f.wallet.high=MAX-4n;
  f.review.pending=1;
  await assert.rejects(c.review(exit),/pending/);
  f.review.pending=0;
  for (let attempts=4; attempts>0; attempts--) {
    f.wallet.high=MAX-BigInt(attempts);
    f.cap.exit_attempts=attempts;
    assert.equal((await c.review(exit)).id,f.wallet.high+1n);
  }
  f.cap.exit_attempts=0;
  await assert.rejects(c.review(exit),/attempts exhausted/);
  f.wallet.high=MAX;
  await assert.rejects(c.review(exit),/capacity/);
  f.rows.set(MAX,{code:0,id:MAX,kind:3,ticket:30005n,state:1,amount:8n,fee:2n,
    expires:200n,link:0n,sqrt:[0n,0n,0n]});
  f.review.pending=1;
  assert.equal((await c.review({action:'reconcile',request:MAX,block:0n})).block,0n);
  assert.deepEqual(f.writes,[]);
});

test('paged history enforces owner, cursor, filter, response limit and session',async()=>{
  const f=fixture(), c=f.client();
  for (const opts of [{kind:'all'}, {after:-1n}, {limit:0}, {limit:33}, {limit:1.5}]) {
    await assert.rejects(c.historyPage(opts));
  }
  assert.deepEqual(f.reads,[]);
  const r={code:0,id:MAX,kind:3,ticket:301n,state:2,amount:8n,fee:2n,expires:200n,
    link:0n,sqrt:[0n,0n,0n],block:{some:0n}};
  f.rows.set(MAX,r);
  const page=await c.historyPage({after:MAX-1n,limit:1});
  assert.deepEqual([page.next,page.items[0].id,page.items[0].block],[null,MAX,0n]);
  assert.throws(()=>page.items.pop(),TypeError);
  const map=registry=>f.client({registryCall:()=>registry});
  await assert.rejects(map(async()=>[7n,7n]).historyPage(),/cursor/);
  await assert.rejects(map(async()=>[7n,8n]).historyPage({limit:1}),/Oversized/);
  await assert.rejects(map(async name=>name==='operations'?[7n]:{code:8}).historyPage(),/Incomplete/);
  for (const entry of [{owner:bytes(token),receipt:{...r,kind:4}}, {owner:bytes(owner),receipt:r}]) {
    await assert.rejects(map(async()=>[entry]).historyPage({kind:'passcodes'}),/filter/);
  }
  await assert.rejects(map(async()=>{f.owner=token;return [];}).historyPage(),/Wallet changed/);
});

test('two instances share a single journal and unresolved funding blocks later approvals',async()=>{
  const f=fixture(), c=f.client(), d=f.client();
  const r=await c.review(fund), s=await d.review(fund);
  const claims=await Promise.allSettled([c.confirm(r),d.confirm(s)]);
  assert.equal(claims.filter(x=>x.value?.status==='unknown').length,1);
  assert.equal(claims.filter(x=>x.status==='rejected').length,1);
  assert.equal(f.writes.length,1);
  assert.equal((await c.resume(1n)).status,'unknown');
  await assert.rejects(d.review(fund), /unresolved/);
  f.rows.set(1n,{code:0,id:1n,kind:2,ticket:1n,state:1,amount:8n,fee:2n,expires:200n,link:0n,sqrt:[0n,0n,0n]});
  await assert.rejects(d.resume(1n),/conflict/);
  await assert.rejects(c.review({action:'reconcile',request:1n}),/conflict/);
  assert.equal(f.writes.length,1);
});

test('V2 rechecks allowance and expiry before any dispatch',async()=>{
  const f=fixture(), c=f.client();
  const plan=await c.review(fund);
  await assert.rejects(c.confirm(structuredClone(plan)), /unmodified/);
  f.afterWrite=()=>{f.grant=0n;};
  await assert.rejects(c.confirm(plan),/changed/);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.records.size,0);
  f.grant=5n;
  f.afterWrite=()=>{f.time=200n;};
  await assert.rejects(c.confirm(await c.review(fund)),/expired/);
  assert.equal(f.records.size,0);
  assert.deepEqual(f.writes,[]);
});
