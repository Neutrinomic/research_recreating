import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {batchClearRemovedPoolValidate as review, MAX_TARGETS, POOL, REGISTRY} from './review.mts';
import {markdown} from './report.mts';

const name = n=>Principal.fromUint8Array(Uint8Array.of(n,1)).toText();
const network = 'd'.repeat(64), registry=name(1), gov=name(2);
const principal = Principal.fromText(gov);

function fixture(n=2) {
  const calls=[];
  const targets=Array.from({length:n},(_,i)=>({pool:name(10+i),creator:name(7),creation:BigInt(i+1),
    ledgers:[name(4),name(5)],tier:500,spacing:10,version:4n,records:2n}));
  const plan={governance:gov,registry,registryVersion:9n,revision:6,network,targets,maxPages:4,
    maxAgeMs:200,maxBackupAgeMs:300,reserve:{days:1n,exitReserve:1n,perPending:1n,trades:1n,perTrade:1n}};
  const entries = targets.map(t=>({id:t.pool,creator:t.creator,creation:t.creation,tier:t.tier,spacing:t.spacing,
    phase:5,ledger0:t.ledgers[0],ledger1:t.ledgers[1],hash:[...Buffer.from(POOL,'hex')]}));
  const service={registry,ic_version:9n};
  const source=(pool,wasm,get)=>({
    principal,canisterId:Principal.fromText(pool),network,wasm,
    async query(method,...args) {
      calls.push({pool,method});
      return {pool,at:1000,value:get(method,...args)};
    }
  });
  const register=source(registry,REGISTRY,(m,id)=>{
    if (m==='metadata') return {governance:gov,changes:6};
    if (m==='service_info') return service;
    if (m==='pool_by_creation') return {some:entries[Number(id)-1]};
    throw new Error('unknown registry method');
  });
  const data = targets.map(t=>{
    const [ledger0,ledger1]=t.ledgers;
    const token={ledger0,ledger1,fee0:2n,fee1:3n,inventory0:0n,inventory1:0n};
    const identity={registry,creation:t.creation,protocol0:0n,protocol1:0n,receiver:name(8)};
    return {
      operator_health:{version:4n,records:2n,retired:true,epoch:1n,mode:1,dispatch_paused:false,
        users:0,admissions:0,pending_operations:0,ordinary_remaining:5,workflow_pending:0,logical_calls:0,
        physical_calls:0,reactor_outgoing:0n,fee_changes:0,worker_remaining:4,liquid_cycles:[5n,0n],cycles:[6n,0n]},
      operator_limits:{version:4n,mode:1,can_restore_mode:true,modes:1,max_modes:255,fee_changes:0,max_fee_changes:640,
        policy_changes:3,policy_change_limit:64,positions:0,max_positions:64,ticks:0,max_ticks:128,foreign_used:0,
        foreign_limit:128,staged0_used:0,staged1_used:0,staged_limit_per_asset:65536,forwarding_backlog:0n},
      pool_terms:{...identity,retired:true,creator:t.creator,fee_ppm:t.tier,spacing:t.spacing,epoch:1n,
        can_deposit:false,orders:false},
      metadata:{...token,records:2n,mode:1},
      retirement_inventory:{some:{...identity,...token,pool:t.pool,revision:2n,owner_count:0n,operation_count:0n,
        position_count:0n,owners:[],operations:[],positions:[],next:null,can_clear:false}},
    };
  });
  const pools=new Map(targets.map(({pool},i)=>{
    const adapter=source(pool,POOL,(m,offset)=>{
      if (m==='recovery_obligations') return {version:4n,open:[],next:offset===96?null:{some:offset+32}};
      assert.ok(Object.hasOwn(data[i],m));
      return data[i][m];
    });
    return [pool,{...adapter,status:async()=>({pool,at:1000,running:true,controllers:[gov,registry],
      wasm:POOL,version:4n,cycles:6n,idleCyclesPerDay:1n})}];
  }));
  const clients={registry:register,pools,clock:async()=>1000};
  return {calls,plan,entries,service,data,clients,run:()=>review(plan,clients)};
}

test('the maximum batch visits every target and every quiet physical page',async()=>{
  const {calls,run}=fixture(MAX_TARGETS),r=await run();
  assert.equal(r.membership,'verified');
  assert.equal(r.rows.length,MAX_TARGETS);
  assert.equal(calls.filter(c=>c.method==='recovery_obligations').length,MAX_TARGETS*4);
  assert.equal(calls.filter(c=>c.method==='pool_by_creation').length,MAX_TARGETS*2);
  assert.ok(r.rows.every(x=>x.inventory?.accounts===0n && x.returns?.open===0 &&
    x.resources?.state==='met' && x.backup.state==='missing'));
  assert.ok(!r.complete && !r.canClear);
});

test('reject bad domains, oversized scans and aliases before any read',async()=>{
  for (const change of [
    p=>p.targets=[], p=>p.targets=fixture(MAX_TARGETS+1).plan.targets,
    p=>p.targets[1].pool=p.targets[0].pool,p=>p.targets[1].creation=p.targets[0].creation,
    p=>p.governance='2vxsx-fae',p=>p.batchId=0n,p=>p.network='unverified',p=>p.maxPages=513,
    p=>p.targets[0].version=1,p=>p.targets[0].records=1n<<64n,p=>p.targets[0].ledgers.reverse().fill(name(4)),
    p=>p.reserve.exitReserve=0n,p=>p.privateData='must never appear',
  ]) {
    const {plan,run,calls}=fixture();
    change(plan);
    const r=await run();
    assert.equal(r.reason,'invalid-plan');
    assert.deepEqual(calls,[]);
    assert.doesNotMatch(markdown(r),/must never appear/);
  }
});

test('a later active, replaced or unpinned creation blocks every private read',async()=>{
  for(const [patch,reason] of [[{phase:3},'not-retired'],[{id:name(100)},'wrong-creation'],
    [{tier:3000},'wrong-creation'],[{hash:[]},'wrong-creation'],[{ledger1:name(70)},'wrong-creation']]) {
    const {entries,run,calls}=fixture();
    Object.assign(entries[1],patch);
    const r=await run();
    assert.equal(r.reason,reason);
    assert.equal(r.targetIndex,1);
    assert.ok(calls.every(c=>c.pool===registry));
    assert.deepEqual(r.rows,[]);
  }
});

test('no row survives revoked governance, target drift, wrong network or stale evidence',async()=>{
  for (const [what,reason] of [['principal','governance'],['network','wrong-client'],
    ['clock','expired'],['creation','pool-changed'],['registry','registry-changed']]) {
    const {clients,data,service,run}=fixture();
    const [first,second]=clients.pools.values(),before=second.query;
    second.query=async(m,...args)=>{
      const sample=await before(m,...args);
      if (m==='retirement_inventory') {
        if (what==='principal') first.principal=Principal.anonymous();
        if (what==='network') second.network='b'.repeat(64);
        if (what==='clock') sample.at=999;
        if (what==='creation') data[0].operator_health.version++;
        if (what==='registry') service.ic_version++;
      }
      return sample;
    };
    const r=await run();
    assert.equal(r.reason,reason);
    assert.deepEqual(r.rows,[]);
    assert.equal(r.canClear,false);
  }
});

test('a missing page, a conflicting clearance bit or an unexplained pending row stays unknown',async()=>{
  for (const change of [x=>x.retirement_inventory=null,x=>x.retirement_inventory.some.can_clear=true,
    x=>delete x.retirement_inventory.some.can_clear,x=>x.retirement_inventory.some.next={some:1n},
    x=>x.operator_health.pending_operations=1,x=>x.retirement_inventory.some.inventory0=1n]) {
    const {data,run}=fixture();
    change(data[1]);
    const r=await run();
    assert.equal(r.rows[1].inventory,null);
    assert.equal(r.rows[0].inventory.canClear,false);
    assert.ok(!r.complete && !r.canClear);
  }
});

test('empty journal pages still require exact cursors, version and termination',async()=>{
  for(const change of [x=>x.next=null,x=>x.next={some:32},x=>x.version=2n]) {
    const {clients,run}=fixture();
    const [first]=clients.pools.values(),before=first.query;
    first.query=async(m,...args)=>{
      const sample=await before(m,...args);
      if(m==='recovery_obligations' && args[0]===32) change(sample.value);
      return sample;
    };
    const r=await run();
    assert.equal(r.rows[0].returns,null);
    assert.ok(!r.complete && !r.canClear);
    assert.match(markdown(r),/journal is incomplete/);
  }
});

test('review uses its original inputs and suppresses raw transport errors',async()=>{
  const {plan,run,clients}=fixture();
  const original=structuredClone(plan);
  const pending=run();
  plan.targets.reverse();
  plan.maxPages=1;
  assert.deepEqual((await pending).plan,original);
  clients.registry.query=async()=>{throw new Error('private receipt');};
  const denied=await run();
  assert.equal(denied.reason,'unavailable');
  assert.doesNotMatch(markdown(denied),/private receipt/);
});
