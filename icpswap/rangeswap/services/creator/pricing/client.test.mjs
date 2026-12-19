import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {creatorClient} from './client.mjs';

const principal = n => Principal.selfAuthenticating(Uint8Array.of(n));
const [owner, registry, manager] = [1,2,3].map(principal);
const [quote, base] = [4,5].map(principal).sort((a,b) => a.toText() < b.toText() ? -1 : 1);
const bytes = x => x.toUint8Array();
const expires = 200n;
const requests = {
  fund:{action:'fund',via:'pull',expires}, issue:{action:'issue',expires},
  create:{action:'create',issuance:1n,expires}, return:{action:'return',issuance:1n,expires},
  withdraw:{action:'withdraw',gross:9n,expires}, reconcile:{action:'reconcile',request:1n,block:0n},
};

function setup(action, legacy = false, quoteDecimals = 8) {
  const hasCode = ['return','create'].includes(action);
  const pending = action === 'reconcile';
  const sub = new Uint8Array(32);
  sub[0] = bytes(owner).length;
  sub.set(bytes(owner), 1);
  const saved = new Map(), writes = [], reads = [];
  const f = {writes, reads, saved, connected:owner, time:10n, scale:{base:8,quote:8}};
  const wallet = {available:action === 'fund' ? 0n : 9n, high:hasCode || pending ? 1n : 0n, subaccount:sub};
  const overview = {records:3n,admissions:1,high:wallet.high,matching:hasCode,rights:Number(hasCode),
    pending:Number(pending),funding:pending};
  const keys = ['metadata','wallet','operation','operations','get_pool','pool_by_creation','token_fee'];
  if (!legacy) keys.push('growth_capacity','growth_review','passcodes','creations');
  const wire = Object.fromEntries(keys.map(key => [key,{mode:'query'}]));
  const options = {registryWire:wire,owner,registry,manager,
    base:{ledger:base,decimals:8},quote:{ledger:quote,decimals:quoteDecimals},
    feePpm:3000,quotePerBase:quoteDecimals === 6 ? '25' : '0.25', poolHash:'01'.repeat(32),
    connected:()=>{f.onConnected?.();return f.connected;},now:async()=>{f.onClock?.();return f.time;},
    registryCall:()=>async(method,...args)=>{
      switch (method) {
        case 'metadata': return {ledger:bytes(manager),price:3n,fee:2n,ready:true,enabled:true,
          available:1,admissions:1,changes:1,hash:Array(32).fill(1)};
        case 'wallet': return wallet;
        case 'growth_review': return {some:overview};
        case 'growth_capacity': return {row_limit:100,owner_limit:12,pool_limit:12,rights_limit:12,
          ordinary_limit:80,ordinary_remaining:79,owners:1,records:3n,exit_limit:4,exit_attempts:4,rights:overview.rights};
        case 'get_pool': return null;
        case 'token_fee': return {some:2n};
        case 'operations': return wallet.high ? [1n] : [];
        case 'operation': return {code:0,id:1n,ticket:1n,kind:pending?2:4,state:pending?1:4,amount:3n,
          tier:3000,fee:pending?2n:0n,sqrt:[0n,0n,0n],ledger0:bytes(quote),ledger1:bytes(base)};
        default: writes.push([method,...args]); if (f.submit) return f.submit(); throw new Error('Dropped response');
      }
    },
    journal:{
      read:async k=>saved.get(k),
      async insert(k,v) {
        if (saved.has(k)) return false;
        saved.set(k,v);
        f.afterWrite?.();
        return true;
      },
      async discard(k,v) {assert.equal(saved.get(k),v);saved.delete(k);},
    },
    ledger(id,actor) {
      assert.equal(actor.toText(),owner.toText());
      if (id.toText() === manager.toText()) return {
        icrc1_fee:async()=>2n,icrc1_balance_of:async()=>9n,
        icrc2_allowance:async()=>({allowance:5n,expires_at:[]}),
      };
      const side = id.toText() === base.toText() ? 'base' : 'quote';
      assert.equal(id.toText(),options[side].ledger.toText());
      return {async icrc1_decimals() {
        reads.push(side);
        if (f.sample) return f.sample(side);
        return f.scale[side];
      }};
    },
  };
  f.options = options;
  f.client = creatorClient(options);
  return f;
}

for (const action of ['fund','issue','create']) {
  const request = requests[action];
  test(action + ' refuses an illustrative 8/6 quote against the two 8-decimal ledgers', async()=>{
    const f = setup(action, false, 6);
    await assert.rejects(f.client.review(request), /decimals changed for quote .* from 6 to 8/);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.saved.size,0);
  });
  test(action + ' consumes approval on a base scale change', async()=>{
    const f = setup(action);
    const plan = await f.client.review(request);
    f.scale.base = 6;
    await assert.rejects(f.client.confirm(plan), /decimals changed for base/);
    f.scale.base = 8;
    await assert.rejects(f.client.confirm(plan), /unmodified review/);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.saved.size,0);
  });
  test(action + ' rechecks both sides after journal insertion and preserves an unknown submission', async()=>{
    for (const legacy of [false,true]) {
      const f = setup(action,legacy);
      f.afterWrite = ()=>{ f.scale.quote = 7; };
      await assert.rejects(f.client.confirm(await f.client.review(request)), /decimals changed for quote/);
      assert.deepEqual(f.reads,['base','quote','base','quote','base','quote']);
      assert.deepEqual(f.writes,[]);
      assert.equal(f.saved.size,0);
      f.afterWrite = null;
      f.scale.quote = 8;
      const plan = await f.client.review(request);
      assert.deepEqual(plan.initial.sqrt,[0n,2n<<32n,0n]);
      assert.equal((await f.client.confirm(plan)).status,'unknown');
      assert.equal(f.writes.length,1);
      assert.equal(f.saved.size,1);
      if (action === 'create') assert.deepEqual(f.writes[0][3],plan.initial.sqrt);
      await assert.rejects(f.client.review(request), /unresolved/);
    }
  });
}
for (const action of ['withdraw','return','reconcile']) {
  test(action + ' remains available without pair metadata',async()=>{
    const f = setup(action);
    f.sample = ()=>{throw Error('offline');};
    const plan = await f.client.review(requests[action]);
    await f.client.confirm(plan);
    assert.equal(f.writes.length,1);
    assert.deepEqual(f.reads,[]);
  });
}

test('invalid decimal results, absent methods and read errors stop review', async()=>{
  for (const value of [undefined,null,-1,256,8.5,NaN,'8',8n,false,{},()=>{throw Error('offline');}]) {
    const f = setup('fund');
    f.sample = side => side === 'base' ? 8 : typeof value === 'function' ? value() : value;
    await assert.rejects(f.client.review(requests.fund), /decimals/);
    assert.deepEqual(f.writes,[]);
  }
  const f = setup('fund');
  const client = creatorClient({...f.options,ledger:(id,actor)=>
    id.toText() === manager.toText() ? f.options.ledger(id,actor) : {}});
  await assert.rejects(client.review(requests.fund), /Cannot read base decimals/);
});
test('a late decimals read cannot extend an expired approval or switch owners',async()=>{
  for (const reason of ['expiry','owner']) {
    const f = setup('issue');
    const plan = await f.client.review(requests.issue);
    f.afterWrite = ()=>{f.sample = ()=>{
      if (reason === 'expiry') f.time = expires;
      else f.connected = manager;
      return 8;
    };};
    await assert.rejects(f.client.confirm(plan), /expired|Wallet changed/);
    assert.equal(f.saved.size,0);
    assert.deepEqual(f.writes,[]);
  }
});
test('a competing withdrawal prompt invalidates an in-progress launch check',async()=>{
  const f = setup('issue');
  const plan = await f.client.review(requests.issue);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.afterWrite = ()=>{f.sample = ()=>{started.resolve();return release.promise;};};
  const old = f.client.confirm(plan);
  await started.promise;
  // Check while the first prompt still owns the entry, then retry after release.
  await assert.rejects(f.client.review(requests.withdraw),/unresolved/);
  release.resolve(8);
  await assert.rejects(old,/Wallet changed/);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.saved.size,0);
  const next = await f.client.review(requests.withdraw);
  await f.client.confirm(next);
  assert.equal(f.writes[0][0],'move_funds');
});

for (const legacy of [false,true]) {
  const version = legacy ? 'legacy' : 'indexed';
  for (const [phase, count] of [['preview',1], ['dispatch',3]]) {
    test(version + ' ignores an obsolete ' + phase + ' after the last clock check',async()=>{
      const f = setup('issue',legacy);
      let clock = 0, competing;
      f.onClock = ()=>{
        if (++clock !== count) return;
        f.onConnected = ()=>{
          f.onConnected = null;
          queueMicrotask(()=>{
            competing = assert.rejects(f.client.review({...requests.withdraw, gross:0n}));
          });
        };
      };
      if (phase === 'preview') {
        await assert.rejects(f.client.review(requests.issue), /Wallet changed|expired/);
      } else {
        const plan = await f.client.review(requests.issue);
        await assert.rejects(f.client.confirm(plan), /Wallet changed|expired/);
      }
      assert.ok(competing);
      await competing;
      assert.deepEqual(f.writes,[]);
      assert.equal(f.saved.size,0);
      assert.equal((await f.client.review(requests.withdraw)).id,1n);
    });
  }
  for (const [name,reply,held] of [
    ['non-admission',{code:6,id:0n,ticket:0n,state:0,kind:0},false],
    ['accepted',{code:0,id:1n,ticket:4n,state:4,kind:4},true],
    ['ambiguous',{code:6,id:1n,ticket:4n,state:4,kind:4},true],
    ['unavailable',null,true],
  ]) {
    test(version + ' interrupted response keeps the right journal state for ' + name,async()=>{
      const f = setup('issue',legacy);
      const during = Promise.withResolvers(), decision = Promise.withResolvers();
      f.submit = ()=>{during.resolve();return decision.promise;};
      const sent = f.client.confirm(await f.client.review(requests.issue));
      await during.promise;
      await assert.rejects(f.client.review(requests.withdraw),/unresolved/);
      if (reply) decision.resolve(reply);
      else decision.reject(Error('offline'));
      await assert.rejects(sent,/Wallet changed|expired/);
      assert.equal(f.writes.length,1);
      assert.equal(f.saved.size,Number(held));
      if (held) await assert.rejects(f.client.review(requests.withdraw), /unresolved/);
      else assert.equal((await f.client.review(requests.withdraw)).id,1n);
    });
  }
}

test('a live refusal releases the entry once, an incomplete result stays unknown',async()=>{
  for (const result of [{code:6,id:0n,ticket:0n,state:0,kind:0}, {code:6}, null, {code:99}]) {
    const f = setup('issue');
    f.submit = ()=>result;
    const outcome = await f.client.confirm(await f.client.review(requests.issue));
    const declined = result?.id === 0n;
    assert.equal(outcome.status,declined ? 'rejected' : 'unknown');
    assert.equal(f.saved.size,declined ? 0 : 1);
    assert.equal(f.writes.length,1);
  }
});
test('a concurrent journal entry belongs to the winning device',async()=>{
  const f = setup('create');
  const plan = await f.client.review(requests.create);
  const external = {other:true};
  f.saved.set([registry.toText(),owner.toText(),plan.id].join('/'),external);
  await assert.rejects(f.client.confirm(plan),/already submitted/);
  assert.deepEqual([...f.saved.values()],[external]);
  assert.deepEqual(f.writes,[]);
});
