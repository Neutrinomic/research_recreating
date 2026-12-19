import test from 'node:test';
import assert from 'node:assert/strict';
import {budget} from './budget.mjs';

const policy = {days:1n, perPending:1n, exitReserve:1n, trades:1n, perTrade:1n};
function sample(liquid, pending=1) {
  const wasm='a'.repeat(64), pool='local';
  const after = {pool,version:2n,records:0n,epoch:1n,mode:0,retired:false,dispatch_paused:false,
    pending_operations:pending,ordinary_remaining:10,workflow_pending:0,logical_calls:0,
    physical_calls:0,reactor_outgoing:0,liquid_cycles:[liquid,0n],cycles:[99n,0n]};
  return {pool,wasm,before:{...after},after,status:{pool,wasm,idleCyclesPerDay:1n,cycles:99n}};
}

test('liquid coverage includes outstanding obligations and an idle allowance', () => {
  for (let n=0; n<=2; n++) for (let fuel=0n; fuel<=6n; fuel++) {
    const s = budget(sample(fuel,n),policy);
    assert.equal(s.reserve, 2n+BigInt(n));
    assert.equal(s.state, fuel < s.reserve ? 'reserveShortfall' : fuel === s.reserve ? 'limitNewWork' : 'covered');
    assert.equal(s.gap, fuel > s.reserve ? 0n : s.reserve+1n-fuel);
  }
});

test('rejects identity or revision drift and keeps closed markets limited', () => {
  for(const field of ['pool','version','records','epoch','mode','retired','pending_operations','liquid_cycles']) {
    const s = sample(10n);
    s.before[field] = field==='liquid_cycles' ? [11n,0n] : null;
    assert.equal(budget(s,policy).state, 'unknown');
  }
  const s = sample(90n);
  s.status.wasm='b'.repeat(64);
  assert.equal(budget(s,policy).state,'unknown');
  for(const patch of [{retired:true},{dispatch_paused:true},{mode:2},{ordinary_remaining:0}]) {
    const market = sample(90n);
    for(const entry of [market.before,market.after]) Object.assign(entry,patch);
    assert.equal(budget(market,policy).state,'limitNewWork');
  }
});

test('budgets are explicit integers, including balances above 64 bits', () => {
  const s = sample(9n);
  for(const entry of [s.before,s.after]) {entry.cycles=[20n,1n];entry.liquid_cycles=[9n,1n];}
  s.status.cycles=(1n<<64n)+20n;
  assert.equal(budget(s,policy).liquid, (1n<<64n)+9n);
  for(const k of Object.keys(policy)) assert.throws(()=>budget(s,{...policy,[k]:0n}));
  assert.throws(()=>budget(s,{...policy,days:2}));
  s.after.liquid_cycles=[0n,1n<<64n];
  assert.throws(()=>budget(s,policy));
});
test('use the later balance after ordinary charges, reject an inconsistent reserve or a top-up', () => {
  const s = sample(4n);
  s.after.liquid_cycles=[3n,0n];
  s.after.cycles=[98n,0n];
  assert.equal(budget(s,policy).state,'limitNewWork');
  s.after.cycles=[97n,0n];
  assert.equal(budget(s,policy).state,'unknown');
  s.after.cycles=[100n,0n];
  s.after.liquid_cycles=[5n,0n];
  assert.equal(budget(s,policy).state,'unknown');
});
test('revision-bound limits preserve headroom and expose an unsafe restoration', () => {
  const x = sample(10n);
  assert.equal(budget(x,{...policy,requireLimits:true}).reason,'missingLimits');
  for(const s of [x.before,x.after]) Object.assign(s,{worker_remaining:4,fee_changes:635});
  x.limits={pool:x.pool,version:2n,mode:0,can_restore_mode:true,modes:251,max_modes:255,
    fee_changes:635,max_fee_changes:640,policy_changes:3,policy_change_limit:64,positions:5,
    max_positions:64,ticks:9,max_ticks:128,foreign_used:2,foreign_limit:128,
    staged0_used:0,staged1_used:1,staged_limit_per_asset:65536};
  assert.equal(budget(x,policy).state,'covered');
  assert.deepEqual(budget(x,{...policy,minimumRemaining:{worker:4n,fee_changes:5n}}).warnings,
    ['fee_changes','worker']);
  x.limits.can_restore_mode=false;
  assert.equal(budget(x,policy).state,'limitNewWork');
  x.limits.pool='unexpected';
  assert.equal(budget(x,policy).reason,'limitsChanged');
});
