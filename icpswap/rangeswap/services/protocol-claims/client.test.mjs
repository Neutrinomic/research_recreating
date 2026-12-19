import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ClaimReadError,createClaimReader} from './client.mjs';

const id = n => Uint8Array.of(n,1);
const target = {pool:id(1),creation:7n,ledger0:id(2),ledger1:id(3)};
const anon = Uint8Array.of(4), max = (1n << 64n)-1n, cap = 4_524_288;
const entry = (sequence,amount0,amount1,timestamp_ns) =>
  ({sequence,amount0,amount1,timestamp_ns});
const reason = code => e => e instanceof ClaimReadError && e.code === code && !!e.message;
function setup(count=3) {
  const rows = Array.from({length:count},(_,i) =>
    entry(i+1,BigInt(i+1),1n,10_000_000_000n+BigInt(i)));
  const header = {...structuredClone(target),receiver:id(4),unindexed_records:0n,prior_last_ns:0n};
  const wire = Object.fromEntries(['claim_log','token_amount_state'].map(methodName =>
    [methodName,{methodName,mode:'query'}]));
  const calls = [], fx = {rows,header,wire,calls,change:v=>v};
  const query = async (name,...args) => {
    calls.push(structuredClone([name,...args]));
    if (name==='token_amount_state') {
      return fx.change(structuredClone({...header,high:rows.length,inventory0:8n,inventory1:9n,
        protocol0:2n,protocol1:0n,last_collection_ns:rows.at(-1)?.timestamp_ns ?? header.prior_last_ns}));
    }
    const [cursor,limit] = args;
    const high = cursor?.some.high ?? rows.length, after = cursor?.some.after ?? 0;
    const end = Math.min(after+limit,high);
    const next = end===high ? null : {some:{pool:header.pool,creation:header.creation,
      unindexed_records:header.unindexed_records,high,after:end}};
    return fx.change(structuredClone({ok:{...header,high,entries:rows.slice(after,end),next}}));
  };
  fx.options = {...structuredClone(target),wire,query};
  fx.reader = createClaimReader(fx.options);
  return fx;
}

test('one current observation keeps protocol counters within inventory and drops private fields',async()=>{
  const f = setup();
  f.options.pool.fill(255);
  f.change = raw => ({...raw,private:'omit',account:id(8)});
  assert.deepEqual(await f.reader.state(),{...f.header,high:3,coverage:'indexed',
    inventory0:8n,inventory1:9n,protocol0:2n,protocol1:0n,last_collection_ns:10_000_000_002n});
  assert.deepEqual(f.calls,[['token_amount_state']]);
});

test('initial empty pool may configure its receiver before the first collection',async()=>{
  const {reader,rows,header} = setup(0);
  header.receiver=anon;
  assert.equal((await reader.state()).last_collection_ns,0n);
  const empty = await reader.page();
  assert.deepEqual([empty.entries,empty.json,empty.totals,empty.complete,empty.next],
    [[],[],[0n,0n],true,null]);
  rows.push(entry(1,1n,0n,1n));
  await assert.rejects(reader.page(),reason('WrongPool'));
  header.receiver = id(4);
  assert.equal((await reader.page()).high,1);
  header.receiver = id(5);
  await assert.rejects(reader.state(),reason('Changed'));
});

test('an earlier cursor finishes at its original high after a new state read',async()=>{
  const {reader,rows,calls} = setup(17);
  const first = await reader.page();
  assert.deepEqual([first.high,first.through,first.complete,first.totals],[17,16,false,[136n,16n]]);
  rows.push(entry(18,18n,1n,11_000_000_000n));
  assert.equal((await reader.state()).high,18);
  first.entries[0].amount0 = first.totals[0] = 999n;
  first.receiver.fill(255);
  const last = await reader.page({cursor:first.next,limit:1});
  assert.deepEqual(last.entries,[rows[16]]);
  assert.deepEqual([last.high,last.through,last.complete,last.totals,last.next],[17,17,true,[153n,17n],null]);
  assert.deepEqual(calls,[
    ['claim_log',null,16], ['token_amount_state'],
    ['claim_log',{some:{pool:target.pool,creation:7n,unindexed_records:0n,after:16,high:17}},1]
  ]);
  assert.deepEqual(await reader.page({cursor:first.next}),last);
  const newer = await reader.page();
  assert.equal(newer.high,18);
  assert.deepEqual((await reader.page({cursor:newer.next})).totals,[171n,18n]);
});

test('a legacy gap stays visible even when the indexed suffix is empty or finished',async()=>{
  for (const prior of [0n,99n]) {
    const f = setup(0);
    Object.assign(f.header,{unindexed_records:8000n,prior_last_ns:prior});
    const s = await f.reader.state();
    assert.deepEqual([s.coverage,s.last_collection_ns],['legacy-gap',prior]);
    const empty = await f.reader.page();
    assert.deepEqual([empty.unindexed_records,empty.complete,empty.next],[8000n,false,null]);
    f.rows.push(entry(1,0n,5n,100n),entry(2,7n,0n,100n));
    const first = await f.reader.page({limit:1});
    const end = await f.reader.page({cursor:first.next});
    assert.deepEqual([end.coverage,end.prior_last_ns,end.complete,end.next,end.totals],
      ['legacy-gap',prior,false,null,[7n,5n]]);
    f.header.unindexed_records = 7999n;
    await assert.rejects(f.reader.page(),reason('Changed'));
  }
});

test('JSON seconds truncate, decimal strings preserve atoms, totals exceed u64',async()=>{
  const f = setup(0);
  f.rows.push({...entry(1,max,0n,1_999_999_999n),memo:'omit'},entry(2,max,max,max));
  const page = await f.reader.page();
  assert.deepEqual(page.totals,[max*2n,max]);
  assert.deepEqual(page.json.map(x=>JSON.parse(x)),[
    {amount0:'18446744073709551615',amount1:'0',timestamp:'1'},
    {amount0:'18446744073709551615',amount1:'18446744073709551615',timestamp:'18446744073'}
  ]);
  assert.deepEqual(page.entries[0],entry(1,max,0n,1_999_999_999n));
});

test('physical Rechain cap bounds indexed rows plus prior records',async()=>{
  const f = setup(1);
  f.header.unindexed_records=BigInt(cap-1);
  assert.equal((await f.reader.state()).high,1);
  for (const v of [{high:cap+1},{high:1,unindexed_records:BigInt(cap)},
    {high:1.5},{high:-1},{high:1n},{unindexed_records:max}]) {
    const bad=setup();
    bad.change = raw => ({...raw,...v});
    await assert.rejects(bad.reader.state(),reason('Changed'));
  }
});

test('rejects unbound identities, wrong generations and reordered assets',async()=>{
  for (const v of [{pool:anon},{pool:new Uint8Array(30)},{ledger0:id(3)},
    {ledger1:id(1)},{creation:0n},{creation:max+1n},{creation:7}]) {
    assert.throws(()=>createClaimReader({...setup().options,...v}),reason('WrongPool'));
  }
  for (const v of [{pool:id(5)},{creation:8n},{ledger0:id(3),ledger1:id(2)}]) {
    const f=setup();
    Object.assign(f.header,v);
    await assert.rejects(f.reader.state(),reason('WrongPool'));
    await assert.rejects(f.reader.page(),reason('WrongPool'));
  }
});

test('refuses updates or renamed methods and checks bounds before calling',async()=>{
  const f=setup();
  f.wire.claim_log.mode='update';
  f.wire.token_amount_state.methodName='collect_protocol';
  await assert.rejects(f.reader.page(),reason('Interface'));
  await assert.rejects(f.reader.state(),reason('Interface'));
  for (const limit of [0,1.5,17,255,1n]) {
    await assert.rejects(f.reader.page({limit}),reason('InvalidPage'));
  }
  assert.deepEqual(f.calls,[]);
});

test('rejects copied, foreign or edited continuations before querying',async()=>{
  const f=setup(), other=setup();
  const {next} = await f.reader.page({limit:1});
  await assert.rejects(other.reader.page({cursor:next}),reason('InvalidPage'));
  await assert.rejects(f.reader.page({cursor:structuredClone(next)}),reason('InvalidPage'));
  next.some.pool.fill(0);
  await assert.rejects(f.reader.page({cursor:next}),reason('InvalidPage'));
  assert.deepEqual([f.calls.length,other.calls.length],[1,0]);
});

test('invalid snapshots never replace an observed high or collection time',async()=>{
  const f=setup();
  await f.reader.state();
  for (const change of [{high:2},{last_collection_ns:0n},{last_collection_ns:11_000_000_000n},
    {protocol0:9n},{protocol1:-1n},{inventory0:max+1n},{inventory1:10},{prior_last_ns:1n}]) {
    f.change = raw => ({...raw,...change});
    await assert.rejects(f.reader.state(),reason('Changed'));
  }
  f.change = raw => raw;
  f.rows.pop();
  await assert.rejects(f.reader.page(),reason('Changed'));
  f.rows.push(entry(3,3n,1n,11_000_000_000n));
  await assert.rejects(f.reader.page(),reason('Changed'));
});

test('rejects altered page shape, cursor fields, sequence, amount or time',async()=>{
  for (const mutate of [
    p=>p.entries.pop(),p=>p.entries.reverse(),p=>p.entries[0].sequence=0,
    p=>p.entries[0].timestamp_ns=0n,p=>p.entries[1].timestamp_ns=1n,
    p=>p.entries[1].amount1=max+1n,p=>p.entries[0].amount0=1,
    p=>p.entries[1].amount0=p.entries[1].amount1=0n,
    p=>p.next=null,p=>p.next.some.after++,p=>p.next.some.high++,
    p=>p.next.some.unindexed_records++,p=>p.next.some.creation++,p=>p.next.some.pool=id(9)
  ]) {
    const f=setup();
    f.change = raw => { mutate(raw.ok); return raw; };
    await assert.rejects(f.reader.page({limit:2}),reason('Changed'));
  }
});

test('only an exact continuation extends the totals after transport or page errors',async()=>{
  const f=setup();
  const {next:cursor}=await f.reader.page({limit:2});
  f.change = () => { throw Error('lost reply'); };
  await assert.rejects(f.reader.page({cursor}),reason('Offline'));
  for (const tag of ['WrongPool','Unavailable','InvalidPage']) {
    f.change = () => ({err:{tag,value:null}});
    await assert.rejects(f.reader.page({cursor}),reason(tag));
  }
  for (const bad of [()=>null,()=>({err:{tag:'Other',value:null}}),
    raw=>({...raw,err:{tag:'Unavailable',value:null}}),
    raw=>({ok:{...raw.ok,high:4}}),raw=>({ok:{...raw.ok,next:cursor}}),
    raw=>({ok:{...raw.ok,entries:[entry(3,3n,1n,1n)]}})]) {
    f.change=bad;
    await assert.rejects(f.reader.page({cursor}),reason('Changed'));
  }
  f.change=raw=>raw;
  assert.deepEqual((await f.reader.page({cursor})).totals,[6n,3n]);
});
