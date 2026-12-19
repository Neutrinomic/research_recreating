import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {exitClient} from './client.mjs';

const who = i => Principal.selfAuthenticating(Uint8Array.of(i));
const owner=who(1), registry=who(2), manager=who(3), other=who(4);
const bytes=p=>p.toUint8Array();
const SECOND=1_000_000_000n, MAX=(1n<<64n)-1n;
const time=360000n*SECOND;
const withdraw={action:'withdraw',expires:time+120n*SECOND};
const reconcile={action:'reconcile',sequence:1,block:0n};
const wire = Object.fromEntries(['exit_status','operation','exit_receipt','withdraw_exit','reconcile_exit']
  .map(name=>[name,{methodName:name,
    mode:['withdraw_exit','reconcile_exit'].includes(name)?'update':'query',
    encodeRequest:args=>new TextEncoder().encode(JSON.stringify(args,(_,x)=>typeof x==='bigint'?String(x):x)),
  }]));
function error(code) {
  return {code,owner:bytes(Principal.anonymous()),ledger:bytes(Principal.anonymous()),
    sequence:0,gross:0n,fee:0n,revision:0,anchor:0n,expires:0n,state:0,created:0n,resolved:0n,block:null};
}
function fixture() {
  const f={
    now:time, fee:2n, connected:owner, writes:[], records:new Map(), receipts:new Map(),
    s:{code:0,owner:bytes(owner),ledger:bytes(manager),available:8n,fee:2n,revision:7,high:MAX,
      pending:0,rights:0,remaining:0,next_sequence:1,protected:16,shared:5600,allowance:5616,
      anchor:time-60n*SECOND,retry_after:time,now:time},
    ordinary:{code:0,id:MAX,kind:3,state:3,amount:8n,block:null,created:time-60n*SECOND},
    row(sequence=1,state=1) {
      return {code:0,owner:bytes(owner),ledger:bytes(manager),gross:8n,fee:2n,revision:7,
        anchor:time-60n*SECOND,expires:withdraw.expires,state,sequence,created:time,
        resolved:state===1?0n:time,block:state===2?{some:0n}:null};
    },
    journal:{
      read:async k=>structuredClone(f.records.get(k)),
      async insert(k,v) {
        if (f.records.has(k)) return false;
        f.records.set(k,structuredClone(v));
        f.late?.();
        return true;
      },
      async discard(k,v) {
        assert.deepEqual(f.records.get(k),v);
        f.records.delete(k);
      },
    },
    client(options={}) {
      return exitClient({registry,owner,manager,registryWire:wire,connected:()=>f.connected,
        now:async()=>f.now,journal:f.journal,
        ledger(id,actor) {
          assert.deepEqual([id,actor],[manager,owner]);
          return {icrc1_fee:async()=>f.fee};
        },
        registryCall(id,actor) {
          assert.deepEqual([id,actor],[registry,owner]);
          return async(method,...args)=>{
            if (method==='exit_status') return f.s ? {some:f.s} : null;
            if (method==='operation') return f.ordinary;
            if (method==='exit_receipt') return f.receipts.get(args[0]) ?? error(8);
            f.writes.push([method,...args]);
            if (f.respond) return f.respond(method,args);
            throw new Error('Dropped update response');
          };
        },...options});
    },
  };
  return f;
}

test('bind identity, pinned Wire, owner, ledger, fee and exact prior refusal',async()=>{
  for (const change of [
    f=>{f.s.owner=bytes(other);}, f=>{f.s.ledger=bytes(other);}, f=>{f.s=null;},
    f=>{f.connected=other;}, f=>{f.fee=3n;}, f=>{f.s.pending=1;}, f=>{f.s.rights=1;},
    f=>{f.s.remaining=1;}, f=>{f.s.available=2n;}, f=>{f.s.code=11;}, f=>{f.s.code=6;},
    f=>{f.s.revision=-1;}, f=>{f.s.allowance=0;}, f=>{f.s.retry_after--;},
    f=>{f.s.now--;}, f=>{f.ordinary.created++;}, f=>{f.ordinary.block={some:0n};}, f=>{f.ordinary.amount=7n;},
    f=>{f.ordinary.state=1;}, f=>{f.ordinary.kind=2;}, f=>{f.ordinary.id=MAX-1n;},
  ]) {
    const f=fixture();
    change(f);
    await assert.rejects(f.client().review(withdraw));
    assert.deepEqual(f.writes,[]);
  }
  const f=fixture();
  assert.throws(()=>f.client({owner:Principal.anonymous()}),/principal/);
  assert.throws(()=>f.client({registryWire:{...wire,exit_status:wire.withdraw_exit}}),/Wire/);
  for (const input of [{gross:7n},{gross:8n},{owner:other},{expires:time},
    {expires:time+301n*SECOND},{sequence:1},{expires:7},{fee:3n}]) {
    await assert.rejects(f.client().review({...withdraw,...input}));
  }
  assert.deepEqual(f.writes,[]);
});

test('one frozen approval encodes the exact full exit while keeping the ordinary namespace untouched',async()=>{
  const f=fixture(), c=f.client();
  const ordinaryKey=[registry.toText(),owner.toText(),1].join('/');
  f.records.set(ordinaryKey,'preserve');
  const r=await c.review(withdraw);
  assert.deepEqual([r.sequence,r.gross,r.fee,r.net,r.high],[1,8n,2n,6n,MAX]);
  const args=[bytes(owner),1,bytes(manager),8n,2n,7,f.s.anchor,withdraw.expires];
  assert.deepEqual(r.arg,[...wire.withdraw_exit.encodeRequest(args)]);
  assert.throws(()=>{r.arg[0]=0;},TypeError);
  assert.throws(()=>{r.gross=7n;},TypeError);
  await assert.rejects(c.confirm(structuredClone(r)),/unmodified/);
  f.respond=()=>f.row(1,2);
  assert.equal((await c.confirm(r)).block,0n);
  assert.deepEqual(f.writes,[['withdraw_exit',...args]]);
  assert.equal(f.records.get(ordinaryKey),'preserve');
  await assert.rejects(c.confirm(r),/unmodified/);
});

test('stale approvals and journal races cannot dispatch',async()=>{
  for (const change of [
    f=>{f.s.available=9n;f.ordinary.amount=9n;}, f=>{f.s.revision++;},
    f=>{f.fee++;f.s.fee++;}, f=>{f.s.anchor--;f.s.retry_after--;f.ordinary.created--;},
    f=>{f.s.owner=bytes(other);}, f=>{f.s.ledger=bytes(other);}, f=>{f.connected=other;},
    f=>{f.now=withdraw.expires;}, f=>{f.s.pending=1;}, f=>{f.s.rights=1;},
    f=>{f.s.code=6;}, f=>{f.ordinary.state=2;}, f=>{f.s.next_sequence=2;},
  ]) {
    const f=fixture(), c=f.client();
    const r=await c.review(withdraw);
    f.late=()=>change(f);
    await assert.rejects(c.confirm(r));
    assert.equal(f.records.size,0);
    assert.deepEqual(f.writes,[]);
    await assert.rejects(c.confirm(r));
  }
  const f=fixture(), c=f.client(), d=f.client();
  const a=await c.review(withdraw), b=await d.review(withdraw);
  const responses=await Promise.allSettled([c.confirm(a),d.confirm(b)]);
  assert.equal(responses.filter(x=>x.value?.status==='unknown').length,1);
  assert.equal(f.writes.length,1);
  assert.equal((await c.resume(1)).status,'unknown');
  await assert.rejects(d.review(withdraw),/Unresolved/);
});

test('ambiguous receipts reconcile with frozen terms and block zero, never another debit',async()=>{
  const f=fixture(), c=f.client();
  assert.equal((await c.confirm(await c.review(withdraw))).status,'unknown');
  f.receipts.set(1,{...f.row(),gross:9n});
  await assert.rejects(c.review(reconcile),/conflict/);
  f.receipts.set(1,f.row());
  const d=f.client();
  assert.equal((await d.resume(1)).status,'pending');
  await assert.rejects(d.review({...reconcile,block:MAX+1n}),/uint64/);
  f.respond=()=>false;
  assert.equal((await d.confirm(await d.review({action:'reconcile',sequence:1}))).status,'pending');
  assert.deepEqual(f.writes.at(-1),['reconcile_exit',1,null]);
  const plan=await d.review(reconcile);
  assert.equal(plan.receipt.fee,2n);
  f.fee=3n;
  f.respond=()=>{f.receipts.set(1,f.row(1,2));return true;};
  const paid=await d.confirm(plan);
  assert.deepEqual(f.writes.at(-1),['reconcile_exit',1,{some:0n}]);
  assert.deepEqual([paid.status,paid.block,paid.evidenceAccepted],['paid',0n,true]);
  await assert.rejects(d.review(reconcile),/pending/);
  assert.equal(f.writes.filter(([name])=>name==='withdraw_exit').length,1);
});

test('retry waits for the recorded refusal and enforces protected and shared limits',async()=>{
  for (const seq of [2,16,17,18]) {
    const f=fixture(), c=f.client();
    const before=seq<=16 ? 900n : 86400n;
    Object.assign(f.s,{next_sequence:seq,anchor:time-before*SECOND,protected:Math.max(0,17-seq)});
    f.s.shared-=Math.max(0,seq-17);
    f.s.allowance=f.s.protected+f.s.shared;
    const prior={...f.row(seq-1,3),anchor:f.s.anchor-SECOND,expires:f.s.anchor+SECOND,
      created:f.s.anchor,resolved:f.s.anchor};
    await assert.rejects(c.review(withdraw), /unresolved/);
    for (const change of [{gross:9n},{resolved:f.s.anchor+1n},{owner:bytes(other)},
      {state:1,resolved:0n},{state:2,block:{some:0n}}]) {
      f.receipts.set(seq-1,{...prior,...change});
      await assert.rejects(c.review(withdraw));
    }
    f.receipts.set(seq-1,prior);
    f.fee=f.s.fee=3n;
    const r=await c.review(withdraw);
    assert.deepEqual([r.net,r.quota.protected],[5n,f.s.protected]);
    --f.s.shared;
    --f.s.allowance;
    f.respond=()=>error(11);
    assert.equal((await c.confirm(r)).status,'rejected');
    assert.equal(f.records.size,0);
    assert.equal(f.writes.length,1);
    await assert.rejects(c.confirm(r),/unmodified/);
    if (!r.quota.protected) {
      f.s.shared=f.s.allowance=0;
      await assert.rejects(c.review(withdraw),/capacity/);
    }
  }
});

test('a malformed or conflicting success cannot clear a journaled withdrawal',async()=>{
  for (const change of [{block:null},{gross:6n},{sequence:2},{ledger:bytes(other)},
    {owner:bytes(other)},{revision:8},{code:255},{code:3},{expires:0n}]) {
    const f=fixture(), c=f.client();
    f.respond=()=>({...f.row(1,2),...change});
    await assert.rejects(c.confirm(await c.review(withdraw)));
    assert.equal(f.records.size,1);
    assert.equal(f.writes.length,1);
  }
});

test('all 5,616 possible owner sequence numbers respect the protected and shared boundaries',async()=>{
  const f=fixture(), c=f.client();
  for (let seq=1;seq<=5616;++seq) {
    const delay=seq===1 ? 60n : seq<=16 ? 900n : 86400n;
    Object.assign(f.s,{next_sequence:seq,anchor:time-delay*SECOND,protected:Math.max(0,17-seq),
      shared:5600-Math.max(0,seq-17),allowance:5617-seq});
    if (seq>1) {
      f.receipts.clear();
      f.receipts.set(seq-1,{...f.row(seq-1,3),anchor:f.s.anchor-delay*SECOND,created:f.s.anchor,
        resolved:f.s.anchor,expires:f.s.anchor+SECOND});
    }
    const plan=await c.review(withdraw);
    assert.deepEqual([plan.sequence,plan.quota.remaining,plan.high],[seq,5617-seq,MAX]);
  }
  Object.assign(f.s,{next_sequence:5617,protected:0,shared:0,allowance:0,code:12});
  await assert.rejects(c.review(withdraw),/limit/);
  assert.deepEqual(f.writes,[]);
});

test('settlement racing a verification invalidates its approval without dispatch',async()=>{
  const f=fixture(), c=f.client();
  f.receipts.set(1,f.row());
  const check=await c.review(reconcile);
  f.receipts.set(1,f.row(1,2));
  await assert.rejects(c.confirm(check),/pending/);
  assert.deepEqual(f.writes,[]);
  assert.equal((await c.resume(1)).block,0n);
});
