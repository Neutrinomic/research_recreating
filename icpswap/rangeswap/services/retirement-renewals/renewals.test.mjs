import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import {reviewChunk as legacy} from '../retirement-stream/stream.mjs';
import {generated} from '../retirement-stream/fixture.mjs';
import {ownerSlip,inspectPool} from '../refunds/inventory.mjs';
import {reviewChunk} from './stream.mjs';
import {sample,U64} from './fixture.mjs';

const key=randomBytes(32);
const read=(f,checkpoint=null,maxPages=4096)=>reviewChunk(f.scope,f.client,{key,checkpoint,maxPages});
const change=(f,name,modify)=>{
  const prior=f.sources[name];
  f.sources[name]=(...args)=>{
    const value=prior(...args);
    modify(value,...args);
    return value;
  };
};
function modifyRow(f,number,mutate) {
  change(f,'retirement_inventory',({some:p},c,v,offset)=>{
    const start=Number(offset)+p.owners.length-Number(p.owner_count);
    const row=p.operations[number-start];
    if(row) mutate(row);
  });
}
async function finish(f) {
  let checkpoint=null;
  for(let turn=0;turn<32;turn++) {
    const r=await read(f,checkpoint);
    if(r.state==='complete') return r;
    checkpoint=r.checkpoint;
  }
  assert.fail('Unexpected length');
}

test('ordinary-only reports agree with the historical book and one-owner refund extract',async()=>{
  for (const pending of [0,1,16,17]) {
    const f=generated({owners:32,operations:133,positions:18,pending});
    f.health.max_records=4_524_288n;
    const owner=Principal.fromUint8Array(Uint8Array.of(0,1,1)).toText();
    f.scope.focus=owner;
    const result=await read(f);
    const old=await legacy(f.scope,f.client,{key});
    for(const field of Object.keys(old)) if(field!=='scope') assert.deepEqual(result[field],old[field]);
    const prior=await inspectPool(f.scope,(method,c,revision,offset,n)=>
      f.sources[method](c,revision||f.scope.revision,offset,n));
    const slip=ownerSlip(prior,owner);
    for(const field of Object.keys(slip)) assert.deepEqual(result.ownerSlip[field],slip[field]);
    assert.deepEqual(result.ownerSlip.renewalHigh,[0n,0n]);
    assert.equal(result.ownerSlip.ordinaryIdExhausted,false);
    assert.deepEqual(result.renewal.count,[0,0]);
    assert.equal(result.obligations.rows.length,Math.min(16,pending));
    assert.equal(result.obligations.next,pending>16?132:null);
    if (pending>16) {
      f.scope.after=result.obligations.next;
      const second=await read(f);
      assert.deepEqual(second.obligations.rows.map(x=>x.cursor),[133]);
      assert.equal(second.obligations.next,null);
      assert.equal(second.pending,17);
    }
  }
});

test('same id 1 in three namespaces, with two matching open IDs and two distinct owners',async()=>{
  const f=sample({owners:2,outcomes:[2,8]});
  const r=await read(f);
  assert.equal(r.state,'complete');
  assert.equal(r.canClear,false);
  assert.equal(r.ownerSlip.high,U64);
  assert.equal(r.ownerSlip.ordinaryIdExhausted,true);
  assert.deepEqual(r.ownerSlip.renewalHigh,[1n,1n]);
  assert.equal(r.ownerSlip.held,true);
  assert.deepEqual(r.reserved,[8n,8n]);
  assert.deepEqual(r.ownerSlip.available,[0n,0n]);
  assert.deepEqual(r.renewal,{ordinary:32800,protected:4,shared:0,paid:[0n,0n],
    released:[8n,8n],pending:[8n,8n],count:[2,2]});
  const rows=r.obligations.rows;
  assert.deepEqual(rows.map(x=>[x.owner,x.id,x.cursor,x.route]),[
    [f.scope.focus,1n,32801,7],[f.scope.focus,1n,32803,7]]);
  assert.deepEqual(rows.flatMap(r=>r.legs),r.ownerSlip.latest);
  assert.deepEqual(r.ownerSlip.latest.map(x=>x.ledger),f.scope.ledgers);
  assert.deepEqual(r.ownerSlip.latest.map(x=>x.state),[2,8]);
  assert.deepEqual(r.ownerSlip.latest.map(x=>x.block),[null,112n]);
  f.scope.focus=Principal.fromUint8Array(Uint8Array.of(0,2,1)).toText();
  const other=await read(f);
  assert.equal(other.ownerSlip.held,false);
  assert.deepEqual(other.ownerSlip.available,[8n,8n]);
  assert.deepEqual(other.ownerSlip.latest.map(x=>x.cursor),[32802,32804]);
});

test('release history does not multiply credit, paid gross and disputed holdings remain disjoint',async()=>{
  const f=sample({attempts:9,outcomes:[4,5]});
  const r=await read(f);
  assert.deepEqual([r.renewal.protected,r.renewal.shared],[16,2]);
  assert.deepEqual(r.renewal.released,[64n,72n]);
  assert.deepEqual(r.releasedPayoutHistory,[128n,136n]);
  assert.deepEqual(r.available,[0n,8n]);
  assert.deepEqual(r.grossPaid,[8n,0n]);
  assert.deepEqual(r.renewal.paid,r.grossPaid);
  assert.deepEqual(r.reserved,[0n,0n]);
  assert.deepEqual(r.ownerSlip.renewalHigh,[9n,9n]);
  assert.equal(r.ownerSlip.held,false);
  assert.deepEqual(r.ownerSlip.latest.map(x=>x.state),[4,5]);
  assert.equal(r.ownerSlip.latest[0].block,112n);
  assert.equal(r.ledgerSettlement,'unverified');
});

test('resume across two lanes, refuse tampering, incompatible checkpoints, identity drift or lost authority',async()=>{
  const f=sample({attempts:9,outcomes:[1,5]});
  const paused=await read(f,null,2050);
  assert.equal(paused.state,'paused');
  assert.ok(!('ownerSlip' in paused) && !('renewal' in paused));
  const {checkpoint}=paused;
  const damaged=Buffer.from(checkpoint);
  damaged[42]^=1;
  await assert.rejects(read(f,damaged),/authentication/);
  const old=await legacy(f.scope,f.client,{key,maxPages:1});
  await assert.rejects(read(f,old.checkpoint),/authentication/);
  for(const delta of [{focus:null},{after:1},{network:'a'.repeat(64)},{version:7n},{creation:5n},
    {registry:f.scope.controller},{revision:5n}])
    await assert.rejects(reviewChunk({...f.scope,...delta},f.client,{key,checkpoint}),/another review/);
  assert.deepEqual(await read(f,checkpoint),await read(f));
  f.health.records++;
  await assert.rejects(read(f,checkpoint),/retired/);
  f.health.records--;
  f.client.principal='changed';
  await assert.rejects(read(f,checkpoint),/authenticated/);
});

test('reject lane gaps, duplicates, illegal post-renewal activity and false ordinary highs',async()=>{
  for(const [index,alter] of [
    [0,r=>r.id=2n],[1,r=>r.id=0n],[2,r=>r.id=1n],
    [1,r=>{r.output.asset=0;r.refund.asset=0;r.funding.asset=0;}],
    [2,r=>r.route=5],[-1,r=>r.id=U64-1n],
  ]) {
    const f=sample({attempts:2});
    modifyRow(f,f.ordinary+index,alter);
    await assert.rejects(read(f),/Nonconsecutive|Ordinary|Unexpected/);
  }
  const f=sample();
  change(f,'retirement_inventory',({some:p})=>{if(p.owners[0]) p.owners[0].high=1n;});
  await assert.rejects(read(f),/Ordinary/);
});

test('count only prior same-ledger exits after prefix and require terminal release, no LP and no partial gross',async()=>{
  for(const [options,offset,alter] of [
    [{before:32767},null,null],
    [{positions:1},null,null],
    [{},-16,r=>{for(const leg of [r.output,r.funding,r.refund]) leg.asset=1;}],
    [{},-2,r=>r.output.gross=9n],
    [{},-2,r=>{r.output.state=4;r.output.block={some:1n};}],
    [{attempts:2},0,r=>{r.output.state=4;r.output.block={some:1n};}],
    [{},0,r=>r.output.gross=7n],
  ]) {
    const f=sample(options);
    if(alter) modifyRow(f,f.ordinary+offset,alter);
    await assert.rejects(read(f),/earlier withdrawals|entire previous release|Live position/);
  }
});

test('reject wrong role, fee hold, dust, unbacked credits, decision and receipt mismatch',async()=>{
  for(const alter of [
    r=>r.output.state=7,r=>r.output.state=6,r=>r.output.state=0,r=>r.output.fee=8n,
    r=>r.decision=5,r=>r.route=8,r=>r.order=1n,r=>r.position=1n,r=>r.settled=true,
    r=>r.output.block={some:0n},r=>r.funding.asset=1,r=>r.refund.asset=1,
    r=>r.funding={...r.output},r=>r.refund={...r.output},
  ]) {
    const f=sample();
    modifyRow(f,f.ordinary,alter);
    await assert.rejects(read(f));
  }
  const f=sample({owners:2});
  change(f,'retirement_inventory',({some:p})=>{
    if(p.owners.length) {p.owners[0].available1--;p.owners[1].available1++;}
  });
  await assert.rejects(read(f),/Renewal credit/);
});

test('open index must match physical slot and original request ID, amounts, owner and state',async()=>{
  for(const changeIndex of [
    r=>r.id=BigInt(r.cursor),r=>r.id=2n,r=>r.cursor--,r=>r.output.gross++,r=>r.output.state=1,
    r=>r.owner=Uint8Array.of(0,2,1),
  ]) {
    const f=sample();
    change(f,'open_obligations',rows=>changeIndex(rows[0]));
    await assert.rejects(read(f),/identity|obligations/);
  }
});

test('fail closed on changed caps, truncation, cleared flags and inconsistent health',async()=>{
  for(const alter of [
    f=>f.health.max_records=4_000_000n,f=>f.health.admissions=1_206_609,
    f=>f.header.can_clear=true,f=>f.header.operation_count++,f=>f.health.totals[0].gross++,
    f=>change(f,'recovery_obligations',p=>p.next=null),
    f=>change(f,'retirement_inventory',({some:p})=>{if(p.next===null)p.operations.pop();}),
  ]) {
    const f=sample();
    alter(f);
    await assert.rejects(read(f));
  }
});

test('shared slots cannot borrow unspent guaranteed rows from other owners',async()=>{
  const f=sample({attempts:32777});
  assert.ok(f.operations<1_075_536);
  await assert.rejects(finish(f),/Shared renewal limit/);
});

test('ordinary rows cannot consume the renewal reserve even below the physical limit',async()=>{
  const f=generated({owners:1,operations:1_000_017,positions:0,pending:0});
  f.health.user_slots=1;
  f.limits.max_positions=0;
  f.health.max_records=4_524_288n;
  await assert.rejects(finish(f),/Ordinary limit/);
});
