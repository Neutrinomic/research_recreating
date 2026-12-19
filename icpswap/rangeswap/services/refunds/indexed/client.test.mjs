import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {generated} from '../../retirement-stream/fixture.mjs';
import {staging,text,bytes} from '../inventory.mjs';
import {indexedRefund} from './client.mjs';
import {inspectOwner} from './inventory.mjs';

const owner=Principal.fromUint8Array(Uint8Array.of(0,2,1));
const target=fileURLToPath(new URL('./target/',import.meta.url));
function book() {
  const b=generated({owners:4,operations:21,positions:0,pending:0});
  const inventory=b.sources.retirement_inventory;
  b.sources.retirement_inventory=(...args)=>{
    const page=inventory(...args);
    for(const a of page.some.owners) if(text(a.owner)===text(owner)) a.available0+=28n;
    for(const r of page.some.operations) if(text(r.owner)===text(owner)&&r.route===4) r.funding.gross+=28n;
    return page;
  };
  return b;
}
async function fixture() {
  const b=book(),identity=b.scope;
  const slip=await inspectOwner(identity,b.client,owner,{maxPages:1});
  const s={fee:2n,requests:[],attempts:8,pending:0,version:b.meta.records,op:{id:0n},high:slip.high};
  const actor={principal:owner,canisterId:identity.pool,network:identity.network,wasm:identity.wasm,
    wire:{withdraw_guarded:{},submit_detailed:{},admission_capacity:{},verify_receipt:{},reconcile_at:{}},
    async call(method,...args) {
      switch(method) {
        case 'pool_terms': return {...b.terms,next_request:s.high+1n,can_exit:true,remaining:0n};
        case 'metadata': return {...b.meta,records:s.version};
        case 'staging_subaccount': return staging(owner);
        case 'operation_page': return {...b.meta,pool:bytes(identity.pool),owner:bytes(owner),rows:[],high:s.high,next:null};
        case 'positions': return s.open?[10_000n]:[];
        case 'balances': return {available0:30n,available1:0n,reserved0:0n,reserved1:0n,high:s.high};
        case 'fee_refresh_after': return 0n;
        case 'admission_capacity': return {extended:true,exit_only:true,ordinary_remaining:0,
          exit_attempts0:s.attempts,exit_attempts1:8,pending:s.pending};
        case 'withdraw_guarded':
          s.requests.push(args[0]);
          if(s.lost) throw Error('Lost request');
          return {code:0,reason:'accepted',fee0:2n,fee1:3n,now:1n,high:args[0].id};
        case 'operation': return s.op;
        default: assert.fail('Unexpected method '+method);
      }
    }};
  await mkdir(target,{recursive:true});
  const directory=await mkdtemp(target+'unit-');
  const start=()=>indexedRefund({identity,owner,actor,now:()=>1n,directory,
    ledger:id=>{
      assert.equal(text(id),identity.ledgers[0]);
      return {icrc1_fee:()=>s.fee};
    }});
  return {actor,start,s,slip};
}

test('no owner slip leaks before every tail, return and version gate passes',async()=>{
  for(const fault of ['tail','return','status','network']) {
    const b=book();
    if(fault==='tail') {
      const read=b.sources.retirement_inventory;
      b.sources.retirement_inventory=(...a)=>{
        const page=read(...a);
        if(a[2]===16n) page.some.operations.pop();
        return page;
      };
    }
    if(fault==='return') b.sources.recovery_obligations=()=>({version:b.scope.version,open:[],next:null});
    if(fault==='network') b.client.network='0'.repeat(64);
    let observed=0;
    await assert.rejects(inspectOwner(b.scope,b.client,owner,{maxPages:1,progress(p) {
      assert.equal('available' in p,false);
      assert.equal('owners' in p,false);
      assert.equal('checkpoint' in p,false);
      if(fault==='status') b.scope.version++;
      ++observed;
      if(fault==='status') b.client.status=async()=>({pool:b.scope.pool,version:b.scope.version,
        running:true,controllers:b.scope.controllers,wasm:b.scope.wasm});
    }}));
    if(fault!=='network') assert.ok(observed>0);
  }
  const b=book();
  const staged=await inspectOwner(b.scope,b.client,Uint8Array.of(0,1,1));
  assert.deepEqual([staged.returns,staged.held],[1,true]);
});

test('one signed plan covers only the selected legal terms and never falls back',async()=>{
  const {start,slip,s,actor}=await fixture();
  const job=start();
  s.attempts=1;
  const p=await job.preview(slip,500n);
  assert.deepEqual([p.lastAttempt,p.net,p.request.storage_mode,p.request.attempts],[true,28n,2,1]);
  await assert.rejects(job.authorize(slip,500n,r=>{r.request.ledger.fill(0);return true;}),/consent changed/);
  assert.equal(await job.authorize(slip,500n,()=>({approved:true})),null);
  for(const field of ['attempts','pending','version','open','fee','high']) {
    const initial=s[field];
    await assert.rejects(job.authorize(slip,500n,()=>{
      s[field]=field==='open'?true:initial+(typeof initial==='number'?1:1n);
      return true;
    }));
    s[field]=initial;
  }
  await assert.rejects(job.authorize(slip,500n,()=>{actor.network='0'.repeat(64);return true;}),/network/);
  assert.equal(s.requests.length,0);
  assert.equal((await job.history()).events.length,0);
  delete actor.wire.withdraw_guarded;
  assert.throws(start,/Wire required/);
});

test('two wallet instances racing one durable intent sign at most one update and cannot repeat after restart',async()=>{
  const {start,slip,s}=await fixture();
  const a=start(),b=start();
  let unblock,participants=0;
  const both=new Promise(resolve=>{unblock=resolve;});
  async function approve() {
    if(++participants===2) unblock();
    await both;
    return true;
  }
  const results=await Promise.allSettled([a.authorize(slip,500n,approve),b.authorize(slip,500n,approve)]);
  assert.equal(results.filter(x=>x.value?.state==='pending').length,1);
  assert.equal(s.requests.length,1);
  assert.equal((await start().recover(0)).state,'pending');
  await assert.rejects(start().authorize(slip,500n,()=>true),/Reconcile/);
  assert.equal(s.requests.length,1);
});

test('absence after a lost reply preserves intent, and only an exact receipt resolves it',async()=>{
  const {start,slip,s}=await fixture();
  s.lost=true;
  await assert.rejects(start().authorize(slip,500n,()=>true),/Lost request/);
  assert.equal((await start().recover(0)).state,'intent');
  await assert.rejects(start().authorize(slip,500n,()=>true),/Reconcile/);
  const [g]=s.requests;
  const receipt={id:g.id,route:5,zero_for_one:true,requested:g.amount,minimum:0n,expires:g.expires,
    subaccount:[],partial:false,settled:true,output:{gross:g.amount,state:4,fee:g.fee0,block:{some:0n}}};
  for(const changed of [{id:g.id+1n},{zero_for_one:false},{requested:g.amount+1n},
      {subaccount:[1]},{partial:true},{expires:g.expires+1n},{output:{...receipt.output,fee:10n}}]) {
    s.op={...receipt,...changed};
    await assert.rejects(start().recover(0),/Conflicting withdrawal/);
  }
  s.op=receipt;
  assert.equal((await start().recover(0)).state,'paid');
  assert.equal((await start().recover(0)).block,0n);
  assert.equal(await start().authorize(slip,500n,()=>assert.fail('Repeat consent')),null);
  assert.equal(s.requests.length,1);
});
