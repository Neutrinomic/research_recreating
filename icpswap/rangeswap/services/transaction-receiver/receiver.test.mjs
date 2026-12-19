import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {Principal} from '@icp-sdk/core/principal';
import {transactionReceiver} from './receiver.mjs';
import {wire,methods,encode,decode} from './proof/test-codec.mjs';

const p=i=>Principal.fromUint8Array(Uint8Array.of(i,1));
const bytes=p=>[...p.toUint8Array()];
const identity={network:'c'.repeat(64),wasm:'d'.repeat(64),pool:p(1),controller:p(2),creation:9n,
  ledgers:[p(3),p(4)]};
const empty=asset=>({asset,state:0,gross:0n,fee:0n,net:0n,kept:0n,block:null,
  sent_at:0n,memo:[],fee_refusals:0});
function row(sequence,transaction=sequence) {
  const record={owner:bytes(p(5)),id:BigInt(transaction),route:0,zero_for_one:true,requested:29n,
    minimum:3n,partial:true,expires:100n,fee0:2n,fee1:3n,subaccount:[],decision:2,used:10n,
    gross:8n,fee:1n,residual:19n,tick:0,created:9n,funding:empty(0),output:empty(1),
    refund:empty(0),market:null,liquidity:null};
  return {sequence,transaction,record};
}
function exit(sequence,transaction,route) {
  const result=row(sequence,transaction);
  const memo=Buffer.alloc(24);
  memo.write('rsxswap1');
  memo.writeBigUInt64BE(1n,8);
  memo.writeUInt16BE((transaction-1)&65535,16);
  memo[18]=1;
  memo[19]=route;
  memo.writeUInt16BE((transaction-1)>>>16,21);
  const output={...empty(0),state:4,gross:29n,fee:2n,net:27n,block:{some:BigInt(sequence-1)},
    memo:[...memo],sent_at:20n};
  Object.assign(result.record,{id:1n,route,decision:6,output,used:0n,gross:0n,fee:0n,residual:0n,
    partial:false,minimum:0n});
  return result;
}

function fixture(t,rows=[row(1,2),row(2,1)]) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'rangeswap-receiver-'));
  const sessions=[];
  t.after(()=>{
    sessions.forEach(s=>s.close());
    rmSync(dir,{recursive:true});
  });
  const state={pool:bytes(identity.pool),ledger0:bytes(p(3)),ledger1:bytes(p(4)),creation:identity.creation,
    legacy_end:0,legacy_total:0,scanned:0,visible:rows.length,completed:rows.length,
    pending:rows.length,acknowledged:0,paused:false};
  const calls=[],seen=new Set();
  const hooks={};
  const actor={network:identity.network,wasm:identity.wasm,principal:identity.controller,
    canisterId:identity.pool,wire,async update(method,arg) {
      const args=decode(arg);
      calls.push({method,args});
      if(method===methods[0]) {
        const [{some:after},{some:limit}]=args;
        assert.ok(limit<=100);
        const page=structuredClone({state,rows:rows.slice(after,Math.min(state.visible,after+limit))});
        await hooks.read?.(page);
        return encode(page);
      }
      if(method===methods[1]) {
        const [limit]=args;
        state.scanned=Math.min(state.legacy_end,state.scanned+limit);
        state.visible=state.scanned===state.legacy_end?state.completed:Math.min(state.legacy_total,state.scanned);
        return encode(state);
      }
      assert.equal(method,methods[2]);
      const [pool,creation,batch]=args;
      assert.deepEqual(pool,state.pool);
      assert.equal(creation,state.creation);
      assert.ok(batch.length>0 && batch.length<=100);
      batch.forEach(r=>assert.deepEqual(r,rows[r.sequence-1]));
      if(await hooks.before?.(batch)===false || state.paused) return encode(false);
      batch.forEach(r=>seen.add(r.sequence));
      state.acknowledged=seen.size;
      state.pending=state.completed-seen.size;
      await hooks.after?.();
      return encode(true);
    }};
  const path=join(dir,'private.db');
  const options={path,key:randomBytes(32),identity,actor};
  function open(changes={}) {
    const s=transactionReceiver({...options,...changes});
    sessions.push(s);
    return s;
  }
  return {open,actor,options,hooks,state,rows,calls,path,seen,dir,
    acks:()=>calls.filter(c=>c.method===methods[2]).map(c=>c.args[2])};
}

test('reversed settlement, equal request numbers, extended physical ID and block zero',async t=>{
  const f=fixture(t,[exit(1,65537,7),exit(2,1,5)]),s=f.open({create:true});
  f.hooks.before=batch=>{
    // A separate process can read the entire committed page at dispatch.
    const reader=f.open();
    assert.deepEqual(reader.status(),{saved:2,confirmed:0});
    assert.deepEqual(reader.page(),batch);
    reader.close();
  };
  assert.equal((await s.sync()).outcome,'confirmed');
  assert.equal(s.lookup(65537).record.output.block.some,0n);
  assert.equal(s.lookup(1).sequence,2);
  assert.equal(s.lookup(2),null);
  assert.equal((await s.sync()).outcome,'caught_up');
  assert.deepEqual(f.acks(),[f.rows]);
  s.close();
  assert.throws(()=>s.status(),/closed/);
  assert.deepEqual(f.open().page(),f.rows);
  const file=readFileSync(f.path);
  assert.equal(file.includes(Buffer.from('"zero_for_one"')),false);
  assert.equal(file.includes(encode(f.rows)),false);
});

test('a process exit at ACK dispatch leaves an entire durable page for another process',async t=>{
  const f=fixture(t);
  const child=fork(new URL('./proof/crash.mjs',import.meta.url),[],{
    serialization:'advanced',timeout:15_000,execArgv:[],
  });
  const exited=once(child,'exit');
  child.send({path:f.path,key:f.options.key,page:{state:f.state,rows:f.rows},
    identity:{...identity,pool:bytes(identity.pool),controller:bytes(identity.controller),
      ledgers:identity.ledgers.map(bytes)}});
  assert.deepEqual(await exited,[17,null]);
  const s=f.open();
  assert.deepEqual(s.status(),{saved:2,confirmed:0});
  assert.deepEqual(s.page(),f.rows);
  assert.equal((await s.sync()).confirmed,2);
  assert.deepEqual(f.acks(),[f.rows]);
});

for(const timing of ['before','after']) test('restart after loss '+timing+' source commit',async t=>{
  const f=fixture(t),s=f.open({create:true});
  f.hooks[timing]=()=>{throw Error('interrupted')};
  await assert.rejects(s.sync(),/interrupted/);
  assert.deepEqual(s.status(),{saved:2,confirmed:0});
  assert.equal(f.seen.size,timing==='before'?0:2);
  s.close();
  const again=f.open();
  delete f.hooks[timing];
  assert.equal((await again.sync(1)).confirmed,2);
  assert.deepEqual(f.acks(),[f.rows,f.rows]);
  assert.deepEqual(again.page(),f.rows);
});

test('timeout preserves saved rows. A rejected acknowledgement cannot advance the cursor',async t=>{
  const f=fixture(t),s=f.open({create:true,timeoutMs:30});
  f.hooks.before=()=>new Promise(()=>{});
  await assert.rejects(s.sync(),/timed out/);
  f.hooks.before=()=>false;
  assert.equal((await s.sync()).outcome,'unconfirmed');
  assert.deepEqual(s.status(),{saved:2,confirmed:0});
  delete f.hooks.before;
  assert.equal((await s.sync()).confirmed,2);
});

test('rejects changed unconfirmed row and a mismatched confirmed boundary',async t=>{
  const f=fixture(t),s=f.open({create:true});
  f.hooks.before=()=>false;
  await s.sync();
  delete f.hooks.before;
  f.hooks.read=page=>{page.rows[1].record.tick++};
  await assert.rejects(s.sync(),/Conflicting saved record/);
  assert.equal(f.acks().length,1);
  delete f.hooks.read;
  await s.sync();
  f.hooks.read=page=>{page.rows[0].record.tick++};
  await assert.rejects(s.sync(),/boundary changed/);
  assert.equal(f.acks().length,2);
  assert.deepEqual(s.page(),f.rows);
});

test('duplicate physical ID at the end of a page rolls back the complete transaction',async t=>{
  const f=fixture(t),s=f.open({create:true});
  f.hooks.read=page=>{page.rows[1].transaction=page.rows[0].transaction};
  await assert.rejects(s.sync(),/Duplicate transaction/);
  assert.deepEqual(s.status(),{saved:0,confirmed:0});
  assert.equal(s.lookup(2),null);
  assert.equal(f.acks().length,0);
  delete f.hooks.read;
  await s.sync();
  assert.deepEqual(s.page(),f.rows);
});

test('a Wire budget refusal leaves the cursor free for a smaller request',async t=>{
  const f=fixture(t);
  const ack=methods[2];
  f.actor.wire={...wire,[ack]:{...wire[ack],encodeRequest(args) {
    if(args[2].length>1) throw Error('Wire budget exceeded');
    return encode(args);
  }}};
  const s=f.open({create:true});
  await assert.rejects(s.sync(),/Wire budget/);
  assert.deepEqual(s.status(),{saved:0,confirmed:0});
  assert.equal(f.acks().length,0);
  assert.equal((await s.sync(1)).confirmed,1);
  assert.equal((await s.sync(1)).confirmed,2);
  assert.deepEqual(s.page(),f.rows);
});

test('rejects source drift, inconsistent pages, wrong legs, unresolved rows and wrong memo',async t=>{
  const f=fixture(t,[exit(1,1,5),row(2)]),s=f.open({create:true});
  for(const [edit,error] of [
    [p=>p.state.pool=[5,1],/source/],
    [p=>p.state.creation++,/source/],
    [p=>p.state.ledger0=[4,1],/source/],
    [p=>p.state.visible--,/counters/],
    [p=>p.state.pending++,/counters/],
    [p=>p.rows.pop(),/truncated/],
    [p=>p.rows.reverse(),/sequence/],
    [p=>p.rows[0].record.output.state=2,/payment leg/],
    [p=>p.rows[0].record.output.state=7,/payment leg/],
    [p=>p.rows[0].record.output.asset=1,/payment leg/],
    [p=>p.rows[0].record.output.block=null,/paid transfer/],
    [p=>p.rows[0].record.output.memo[21]++,/payment identity/],
    [p=>p.rows[1].record.residual++,/effective input/],
    [p=>p.rows[1].record.partial=false,/fill/],
  ]) {
    f.hooks.read=edit;
    await assert.rejects(s.sync(),error);
  }
  assert.deepEqual(s.page(),[]);
  assert.equal(f.acks().length,0);
});

test('a stale actor after any await cannot acknowledge or confirm',async t=>{
  const f=fixture(t),s=f.open({create:true});
  for(const [field,next] of [['principal',p(9)],['network','e'.repeat(64)],['wasm','f'.repeat(64)],
    ['canisterId',p(8)],['wire',{...wire}],['update',async()=>{}]]) {
    const old=f.actor[field];
    f.hooks.read=()=>{f.actor[field]=next};
    await assert.rejects(s.sync(),/changed/);
    f.actor[field]=old;
  }
  assert.deepEqual(s.status(),{saved:0,confirmed:0});
  assert.equal(f.acks().length,0);
  delete f.hooks.read;
  f.hooks.after=()=>{f.actor.principal=p(8)};
  await assert.rejects(s.sync(),/changed/);
  f.actor.principal=identity.controller;
  assert.deepEqual(s.status(),{saved:2,confirmed:0});
});

test('one writer wins a race across a suspended read or acknowledgement',async t=>{
  const f=fixture(t),a=f.open({create:true}),b=f.open();
  f.hooks.read=async()=>{
    delete f.hooks.read;
    f.hooks.before=()=>false;
    assert.equal((await b.sync(1)).outcome,'unconfirmed');
    delete f.hooks.before;
  };
  await assert.rejects(a.sync(),/Archive changed/);
  assert.equal(f.acks().length,1);
  f.hooks.after=async()=>{
    delete f.hooks.after;
    assert.equal((await a.sync()).confirmed,1);
  };
  await assert.rejects(b.sync(),/Archive changed/);
  assert.deepEqual(a.status(),{saved:1,confirmed:1});
  assert.equal((await a.sync()).confirmed,2);
  assert.deepEqual(b.page(),f.rows);
});

test('a hidden tail is reported for preparation. The pause blocks both index and ACK',async t=>{
  const f=fixture(t),s=f.open({create:true});
  Object.assign(f.state,{legacy_total:1,legacy_end:2,visible:0});
  assert.equal((await s.sync()).outcome,'prepare');
  assert.equal((await s.prepare(1)).unscanned,1);
  f.state.paused=true;
  assert.equal((await s.prepare(1)).unscanned,1);
  assert.equal((await s.sync()).outcome,'paused');
  assert.deepEqual(s.status(),{saved:1,confirmed:0});
  assert.equal(f.acks().length,0);
  f.state.paused=false;
  await s.sync();
  assert.equal((await s.sync()).outcome,'prepare');
  assert.equal((await s.prepare(100)).unscanned,0);
  assert.equal((await s.sync()).confirmed,2);
  assert.deepEqual(s.page(),f.rows);
});

test('a replacement consumer starts from the retained archive despite no pending data',async t=>{
  const rows=Array.from({length:230},(_,i)=>row(i+1));
  const f=fixture(t,rows),s=f.open({create:true});
  rows.forEach(r=>f.seen.add(r.sequence));
  Object.assign(f.state,{pending:0,acknowledged:rows.length});
  for(const limit of [0,101,-1,1.5]) {
    await assert.rejects(s.sync(limit),/1 to 100/);
    await assert.rejects(s.prepare(limit),/1 to 100/);
  }
  assert.equal(f.calls.length,0);
  for(const expected of [100,199,230]) assert.equal((await s.sync()).confirmed,expected);
  assert.equal((await s.sync()).outcome,'caught_up');
  assert.deepEqual(s.page(198),rows.slice(198));
  assert.deepEqual(f.acks().flat(),rows);
  assert.ok(f.calls.filter(c=>c.method===methods[0]).every(c=>c.args[0]!==null));
});

test('identity, private directory, key and authenticated ciphertext survive restart or fail closed',async t=>{
  const f=fixture(t);
  chmodSync(f.dir,0o755);
  assert.throws(()=>f.open({create:true}),/private journal/);
  chmodSync(f.dir,0o700);
  assert.throws(()=>f.open({create:true,key:new Uint8Array(31)}),/32-byte/);
  assert.throws(()=>f.open({create:true,identity:{...identity,controller:Principal.anonymous()}}),/principal/);
  const s=f.open({create:true});
  await s.sync();
  s.close();
  assert.throws(()=>f.open({create:true}),/EEXIST/);
  assert.throws(()=>f.open({key:randomBytes(32)}),/authentication/);
  assert.throws(()=>f.open({identity:{...identity,creation:10n}}),/authentication/);
  chmodSync(f.path,0o644);
  assert.throws(()=>f.open(),/private regular/);
  chmodSync(f.path,0o600);
  const db=new DatabaseSync(f.path);
  assert.throws(()=>db.exec('DELETE FROM records'),/immutable/);
  db.exec('DROP TRIGGER immutable_update; UPDATE records SET data=zeroblob(64) WHERE sequence=2');
  db.close();
  assert.throws(()=>f.open(),/authentication/);
});
