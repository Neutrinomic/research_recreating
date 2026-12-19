import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {reviewChunk,MAX_CHECKPOINT} from './stream.mjs';
import {generated} from './fixture.mjs';

const key=randomBytes(32);
const read=(f,checkpoint=null,maxPages=32)=>reviewChunk(f.scope,f.client,{key,checkpoint,maxPages});
function change(f,method,mutate) {
  const prior=f.sources[method];
  f.sources[method]=(...args)=>{
    const value=prior(...args);
    mutate(value,...args);
    return value;
  };
}
async function resumed(f) {
  let checkpoint=null;
  for(let turn=0;turn<128;turn++) {
    const r=await read(f,checkpoint,1);
    assert.equal(r.canClear,false);
    if(r.state==='complete') return r;
    assert.deepEqual(Object.keys(r).sort(),['canClear','checkpoint','progress','state']);
    checkpoint=r.checkpoint;
  }
  assert.fail('Continuation did not terminate');
}

test('reopen every phase, including a full open page and four empty return pages',async()=>{
  for (const n of [0,1,16,17]) {
    const f=generated({owners:32,operations:133,positions:18,pending:n});
    const result=await resumed(f);
    assert.equal(result.progress.pages.obligations,1+Math.floor(n/16));
    assert.equal(result.progress.pages.returns,5);
    assert.equal(result.pending,n);
    assert.equal(result.reserved[0],8n*BigInt(n));
    assert.equal(result.dust[0],64n);
    assert.equal(result.returns.open,1);
    assert.deepEqual(await read(f),result);
  }
});

test('retry a previously sealed prefix after an interrupted read without double counting',async()=>{
  const f=generated(),first=await read(f,null,1);
  const old=f.sources.recovery_obligations;
  f.sources.recovery_obligations=()=>{throw new Error('dropped reply');};
  await assert.rejects(read(f,first.checkpoint),/dropped reply/);
  f.sources.recovery_obligations=old;
  assert.deepEqual(await read(f,first.checkpoint),await read(f));
});

test('authenticated checkpoint binds the code, registry, controller set, network and exact revisions',async()=>{
  const f=generated(),{checkpoint}=await read(f,null,1);
  for(const field of ['registry','pool','creator','network','wasm','creation','tier','spacing','version','revision']) {
    const newValue=({network:'f'.repeat(64),wasm:'1'.repeat(64),creation:3n,version:4n,revision:6n,
      tier:500,spacing:10})[field]??f.scope.controller;
    await assert.rejects(reviewChunk({...f.scope,[field]:newValue},f.client,{key,checkpoint}),/another review/);
  }
  for(const offset of [0,10,19,checkpoint.length-1]) {
    const damaged=Buffer.from(checkpoint);
    damaged[offset]^=1;
    await assert.rejects(read(f,damaged),/authentication/);
  }
  for(const invalid of [Buffer.alloc(1),Buffer.alloc(MAX_CHECKPOINT+1)])
    await assert.rejects(read(f,invalid),/checkpoint length/);
  await assert.rejects(reviewChunk(f.scope,f.client,{key:randomBytes(32),checkpoint}),/authentication/);
  await assert.rejects(read(f,null,0),/budget/);
  await assert.rejects(read(f,null,4097),/count/);
});

test('revocation, drift, wrong-source and stale continuation all fail closed',async()=>{
  for(const fault of ['principal','network','controllers','version','book','header','source','batch']) {
    const f=generated(),{checkpoint}=await read(f,null,1);
    const status=f.client.status,source=f.client.query;
    if(fault==='version') f.health.version++;
    if(fault==='book') f.health.records++;
    if(fault==='header') f.header.revision++;
    if(fault==='controllers') f.client.status=async()=>({...await status(),controllers:[]});
    if(fault==='batch') f.health.pending_operations++;
    f.client.query=async(name,...args)=>{
      const r=await source(name,...args);
      if(name==='retirement_inventory') {
        if(fault==='principal' || fault==='network') f.client[fault]='changed';
        if(fault==='source') r.pool='changed';
      }
      return r;
    };
    await assert.rejects(read(f,checkpoint),/changed|Controller|retired|source|authenticated/);
  }
});

test('reject terminal gaps, aliasing, wrong page geometry, identity and unexpected clearance bits',async()=>{
  for(const corrupt of [
    p=>p.owners[0].staging[1]^=1,p=>p.owners[1]=p.owners[0],p=>p.operations[4]=p.operations[0],
    p=>p.operations.pop(),p=>p.next=null,p=>p.next={some:15n},p=>p.owner_count++,p=>p.creation++,
    p=>p.ledger0=p.ledger1,p=>p.can_clear=true,p=>delete p.can_clear,p=>p.owners[1].high++,
  ]) {
    const f=generated();
    change(f,'retirement_inventory',({some:p},c,r,cursor)=>{if(!cursor) corrupt(p);});
    await assert.rejects(read(f));
  }
  for (const corrupt of [
    p=>p.positions.pop(),p=>p.positions[1]=p.positions[0],p=>p.positions[2].order=p.positions[0].order,
    p=>p.next={some:99n},p=>p.positions[0].owed0=999n,
  ]) {
    const f=generated();
    change(f,'retirement_inventory',({some:p},c,r,cursor)=>{if(cursor===16n) corrupt(p);});
    await assert.rejects(read(f));
  }
});

test('an empty-looking tail, wrong pending identity or changed payment cannot match the independent index',async()=>{
  for(const fault of [
    rows=>rows.length=0,rows=>rows[0].output.gross++,rows=>rows[0].output.state=7,rows=>rows[0].id++,
    rows=>rows[0].cursor--,rows=>rows[0].owner=Uint8Array.of(56,1),
  ]) {
    const f=generated();
    change(f,'open_obligations',fault);
    await assert.rejects(read(f),/obligations/);
  }
  const f=generated();
  change(f,'recovery_obligations',(p,cursor)=>{if(cursor===96) p.next=null;});
  await assert.rejects(read(f),/journal/);
});

test('reconcile per-owner holds as well as bucket totals and conservation per asset',async()=>{
  for(const corrupt of [
    p=>p.owners[0].pending_funding++,p=>p.owners[0].available0++,p=>p.owners[1].reserved1++,
    p=>p.operations[0].funding.block=null,p=>p.operations[0].funding.gross++,
    p=>p.operations[0].funding.state=7,p=>p.operations[2].settled=false,
    p=>{p.owners[0].reserved0=0n;p.owners[1].reserved0=8n;},
  ]) {
    const f=generated();
    change(f,'retirement_inventory',({some:p},c,r,cursor)=>{if(!cursor) corrupt(p);});
    await assert.rejects(read(f));
  }
  const f=generated();
  f.health.totals[0].gross++;
  await assert.rejects(read(f),/totals/);
});

test('fee-held payouts and disputed receipts remain reserved regardless of ledger delivery',async()=>{
  for(const state of [1,7,8]) {
    const f=generated();
    f.health.totals[0].state=state;
    change(f,'retirement_inventory',({some:p})=>{
      const row=p.operations.find(x=>!x.settled);
      if(row) {
        row.output.state=state;
        if(state===8) row.output.block={some:0n};
      }
    });
    change(f,'open_obligations',rows=>{rows[0].output.state=state;});
    const r=await resumed(f);
    assert.equal(r.reserved[0],8n);
    assert.equal(r.grossPaid[0],0n);
    assert.equal(r.buckets[9+state].count,1);
  }
});

test('pending inbound funding remains separate from held output and from confirmed deposits',async()=>{
  const f=generated();
  f.health.totals[0].funding=true;
  f.header.inventory0+=8n;
  f.meta.inventory0+=8n;
  const inbound=row=>{
    row.route=4;
    row.decision=1;
    row.funding=row.output;
    row.output={asset:1,state:0,gross:0n,fee:0n,block:null};
  };
  change(f,'retirement_inventory',({some:p})=>{
    if (p.owners.length) {
      p.owners[0].pending_funding=1;
      p.owners[0].reserved0=0n;
    }
    const row=p.operations.find(x=>!x.settled);
    if(row) inbound(row);
  });
  change(f,'open_obligations',rows=>inbound(rows[0]));
  const result=await resumed(f);
  assert.deepEqual(result.reserved,[0n,0n]);
  assert.deepEqual(result.netFunding,[64n,0n]);
  assert.equal(result.pendingFunding,1);
  assert.equal(result.pending,1);
  assert.equal(result.buckets[2].funding,true);
});

test('payout dust history is never another available credit or external payment',async()=>{
  const f=generated();
  change(f,'retirement_inventory',({some:p},c,r,cursor)=>{
    if(!cursor) p.operations[5].output={asset:0,state:6,gross:2n,fee:2n,block:null};
  });
  const result=await resumed(f);
  assert.deepEqual(result.payoutDustHistory,[2n,0n]);
  assert.deepEqual(result.available,[8n,0n]);
  assert.deepEqual(result.dust,[8n,0n]);
  assert.deepEqual(result.grossPaid,[0n,0n]);
});
