import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {getCycleInfo} from './capacity.mjs';

const principal = id => Principal.fromUint8Array(Uint8Array.of(id,1));
const [pool,registry,a,b,operator] = [1,2,3,4,5].map(principal);
const wasm = 'b'.repeat(64), network = 'd'.repeat(64), role = 'backup';
const identity = {pool, registry, creation:1n, ledgers:[a,b]};
const policy = {days:1n, exitReserve:1n, perPending:1n, trades:1n, perTrade:1n};
const settings = {identity, role, operator, network, wasm, policy, maxAgeMs:100,
  maxBackupAgeMs:500, clock:() => 1000};
const words = n => [n & ((1n<<64n)-1n),n>>64n];

function fixture(liquid=20n, locked=7n) {
  const limits = {version:2n,mode:0,can_restore_mode:true,modes:1,max_modes:255,
    fee_changes:0,max_fee_changes:640,policy_changes:3,policy_change_limit:64,positions:5,
    max_positions:64,ticks:9,max_ticks:128,foreign_used:2,foreign_limit:128,
    staged0_used:0,staged1_used:1,staged_limit_per_asset:65536};
  const health = {version:2n,records:10n,epoch:1n,mode:0,retired:false,dispatch_paused:false,
    pending_operations:1,ordinary_remaining:10,workflow_pending:0,logical_calls:0,physical_calls:0,
    reactor_outgoing:0n,fee_changes:0,worker_remaining:40,liquid_cycles:words(liquid),cycles:words(liquid+locked)};
  const snap = value => ({pool:pool.toText(),at:1000,value});
  const entries = {
    operator_health:snap(health), operator_limits:snap(limits),
    metadata:snap({ledger0:a,ledger1:b,records:10n,mode:0}),
    pool_terms:snap({registry,creation:1n,retired:false,epoch:1n}),
  };
  const status = {...snap(null), wasm, idleCyclesPerDay:1n, running:true,
    controllers:[operator], cycles:liquid+locked};
  const client = {role, network, canisterId:pool, principal:operator,
    status:async()=>status, query:async name=>entries[name]};
  return {client,status,entries};
}

async function unknown(client,config=settings) {
  const report = await getCycleInfo(config,client);
  assert.equal(report.state,'unknown');
  for (const field of ['balance','liquid','reserve','reserveGap','detail']) assert.equal(report[field],null);
}

test('depletion and shortfall depend on liquid cycles, including when a backup is missing',async()=>{
  for (const locked of [0n,7n,1n<<90n]) for (const amount of [0n,1n,2n,3n,4n,1n<<90n]) {
    const {client} = fixture(amount,locked);
    const report = await getCycleInfo(settings,client);
    assert.equal(report.state,amount===0n ? 'depleted' : amount<3n ? 'shortfall' : 'met');
    assert.equal(report.balance,amount+locked);
    assert.equal(report.liquid,amount);
    assert.equal(report.reserve,3n);
    assert.equal(report.reserveGap,amount<3n ? 3n-amount : 0n);
    assert.equal(report.incomingCycles,null);
    assert.equal(report.detail.state,'missing');
    if (amount === 3n) assert.equal(report.ordinaryWork,'limitNewWork');
  }
});

test('reject absent, stale, future, foreign or broken readings and a clock reversal',async()=>{
  for (const field of ['operator_health','operator_limits','metadata','pool_terms']) {
    for (const patch of [{at:999},{at:1001},{pool:a.toText()},{value:undefined}]) {
      const {entries,client} = fixture();
      Object.assign(entries[field],patch);
      await unknown(client);
    }
  }
  for(const patch of [{at:undefined},{at:999},{at:1001},{pool:b.toText()},{wasm:network},
    {controllers:[a]},{running:'yes'},{cycles:999n},{idleCyclesPerDay:-1n}]) {
    const {client,status} = fixture();
    Object.assign(status,patch);
    await unknown(client);
  }
  for (const end of [999,1101,NaN]) {
    const stamps = [1000,end];
    await unknown(fixture().client,{...settings,clock:()=>stamps.shift()});
  }
  const {client} = fixture();
  client.status = async()=>{ throw new Error('confidential transport detail'); };
  await unknown(client);
  assert.equal((await getCycleInfo(settings,client)).reason,'unavailable');
});

test('pin authority before reads and reject mid-read role or revision changes',async()=>{
  for (const patch of [{role:'refunds'},{network:wasm},{canisterId:a},{principal:a}]) {
    let calls = 0;
    await unknown({...fixture().client,...patch,query:()=>{ calls++; }});
    assert.equal(calls,0);
  }
  const {client,status} = fixture();
  client.status = async()=>{ client.role = 'refunds'; return status; };
  await unknown(client);
  for (const patch of [{records:11n},{retired:true},{version:3n},{pending_operations:2},
    {liquid_cycles:[1n,0n]},{cycles:[0n,1n<<64n]}]) {
    const {client,entries,status} = fixture();
    client.status = async()=>{ Object.assign(entries.operator_health.value,patch); return status; };
    await unknown(client);
  }
  await assert.rejects(getCycleInfo({...settings,operator:Principal.anonymous()},client),/invalid monitoring/);
});

test('active pools cannot supply refund status, unavailable inventory never means cleared',async()=>{
  const {client,entries} = fixture(0n);
  const config = {...settings,role:'refunds'};
  client.role = 'refunds';
  await unknown(client,config);
  entries.operator_health.value.retired = true;
  entries.pool_terms.value.retired = true;
  const report = await getCycleInfo(config,client);
  assert.equal(report.state,'depleted');
  assert.deepEqual(report.detail,{state:'unavailable'});
});
