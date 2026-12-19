import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {inspectConversion} from './inspect.mjs';

const canister=n=>Principal.fromUint8Array(Uint8Array.of(0,0,0,0,0,0,0,n,1,1));
const [self,pool,token,outputToken,other]=[1,2,3,4,5].map(canister);
const owner=Principal.selfAuthenticating(Uint8Array.of(99));
const bytes=p=>p.toUint8Array().slice();
const none=()=>bytes(Principal.anonymous());
const second=1_000_000_000n, sampled=1_800_000_000n*second;
const args={receiver:self,pool,token,outputToken,id:3n,side:0,route:0};

function empty() {
  return {
    id:0n,actor:none(),nonce:0n,forced:false,started:0n,kind:0,route:0,side:0,choice:0,
    value:0n,amount:0n,recipient:none(),stage:0,code:0,allowance:false,sent_at:0n,
    sent_amount:0n,fee0:0n,fee1:0n,wallet_block:0n,wallet_ok:false,reference:0n,quote:0n,
    quoted_input:0n,minimum:0n,expires:0n,pool_id:0n,deposited:0n,staged_residual:0n,
    output:0n,payout_block:0n,paid:0n,completed:0n,
  };
}

// Model the manual ICRC-1 conversion after two claim commands. Preparing a
// quote already sets sent_amount. Only sent_at means the send was attempted.
function fixture(state) {
  const route={pool:bytes(pool),token0:bytes(token),token1:bytes(outputToken),fee_ppm:3000,
    allowance0:false,allowance1:false,active:true,listed:true,sampled,sqrt_lo:0n,sqrt_mid:1n<<32n,sqrt_hi:0n};
  const status={
    registry:none(),synced:0n,sync_failed:false,icp:bytes(token),ics:bytes(outputToken),
    governance:bytes(owner),count:1,last_icp:sampled+second,last_other:0n,last_check:0n,
    phase:0,cursor:0,next_swap:0n,include_other:false,force:false,automatic_id:2n,
    request:1n,completed:2n,lease:0n,generation:8n,active:empty(),
    policy:{icp_seconds:2_592_000n,other_seconds:15_552_000n,delay:1800n,max_age:1840n,
      slippage:500,deviation:1000,automatic:false,to_ics:false,to_governance:false},
  };
  const started=sampled+(state==='unfunded'?1841n:1801n)*second;
  const command={...empty(),id:3n,actor:bytes(owner),nonce:1n,started,kind:2,recipient:bytes(pool),
    amount:100n,quoted_input:96n,sent_amount:98n,fee0:2n,fee1:3n,reference:95n,quote:94n,pool_id:1n};
  const logs=[];
  const balances={some:[0n,98n,0n,2n]};
  if (state==='unfunded') {
    Object.assign(command,{stage:6,code:3,completed:started+second});
    balances.some=[100n,0n,0n,2n];
  } else {
    Object.assign(command,{stage:2,sent_at:started+second,minimum:87n});
    if (state!=='unknown') {
      Object.assign(command,{stage:3,wallet_ok:true,wallet_block:0n,staged_residual:98n});
    }
    if (state==='deposited' || state==='paid') {
      // The pool sweeps 96, credits 94 after its fee and leaves 2 staged.
      Object.assign(command,{stage:6,deposited:94n,staged_residual:2n,pool_id:2n,
        code:3,completed:started+42n*second});
      balances.some=[0n,2n,94n,2n];
    }
    if (state==='paid') {
      Object.assign(command,{code:0,pool_id:3n,output:92n,payout_block:0n,paid:89n,
        expires:started+604n*second,completed:started+5n*second});
      balances.some=[0n,2n,0n,2n];
    }
  }
  if (command.stage===6) {
    status.completed=command.id;
    logs.push(command);
  } else {
    status.active=command;
  }
  const info={receiver:bytes(self),controller:true,cycles_low:100_000_000_000_000n,cycles_high:0n,
    paused:false,lease_expired:false,can_cancel:false,earliest_log:1n,burn_enabled:false};
  return {info,status,route,logs,balances};
}

// Capture calls outside the adapter. A caught exception from an unexpected
// write must still fail a test that expects an unavailable result.
async function observe(rows,{request={},during,shared=false,lose}={}) {
  const calls=[];
  const fees=async(name,...values)=>{
    calls.push([name,...values]);
    if (name==='balances') during?.(rows);
    if (lose===calls.length) throw new Error('Local reply was lost');
    return shared?rows[name]:structuredClone(rows[name]);
  };
  const result=await inspectConversion({...args,fees:{canisterId:self,call:fees},...request});
  const snapshot=[['info'],['status'],['route',0],['logs',2n,1]];
  const expected=[...snapshot,['balances',0,request.side??0],...snapshot];
  assert.deepEqual(calls,expected.slice(0,calls.length));
  if (result.state!=='unavailable') {
    assert.equal(calls.length,expected.length);
    assert.equal(result.id,3n);
    assert.deepEqual([result.wallet,result.staged,result.credit,result.fee],rows.balances.some);
    assert.equal(typeof result.guidance,'string');
    assert.ok(result.guidance.trim().length>0);
  }
  return result;
}

for (const [state,deposited,paid] of [
  ['unfunded',0n,0n],['deposited',94n,0n],['paid',94n,89n],
  ['unknown',0n,0n],['pending',0n,0n],
]) {
  test('reads a stable '+state+' conversion through the pinned receiver',async()=>{
    const rows=fixture(state);
    const result=await observe(rows);
    assert.deepEqual([result.state,result.deposited,result.paid],[state,deposited,paid]);
    assert.equal(result.payoutBlock,state==='paid'?0n:null);
    assert.equal(result.walletBlock,['unfunded','unknown'].includes(state)?null:0n);
  });
}

test('side 1 uses the input ledger on the right and the payout fee on the left',async()=>{
  const rows=fixture('paid');
  Object.assign(rows.route,{token0:bytes(outputToken),token1:bytes(token)});
  Object.assign(rows.logs[0],{side:1,fee0:3n,fee1:2n,wallet_block:7n,payout_block:11n});
  const result=await observe(rows,{request:{side:1}});
  assert.deepEqual([result.state,result.side,result.fee,result.paid,result.walletBlock,result.payoutBlock],
    ['paid',1,2n,89n,7n,11n]);
});

for (const confirmed of [true,false]) {
  test('ICRC-2 conversion with '+(confirmed?'an approval receipt':'an exact existing grant'),async()=>{
    const rows=fixture('paid');
    rows.route.allowance0=true;
    Object.assign(rows.logs[0],{allowance:true,quoted_input:92n,sent_amount:94n,deposited:92n,
      reference:91n,quote:90n,minimum:85n,output:88n,paid:85n,staged_residual:0n,wallet_ok:confirmed});
    // The approval costs 2. The pool pulls 92 plus 2, leaving 4 in custody.
    rows.balances.some=[4n,0n,0n,2n];
    const result=await observe(rows);
    assert.deepEqual([result.state,result.deposited,result.paid,result.walletBlock,result.payoutBlock],
      ['paid',92n,85n,confirmed?0n:null,0n]);
  });
}

test('a later claim does not turn a historical deposit into spendable credit',async()=>{
  const rows=fixture('deposited');
  rows.status.completed=4n;
  rows.status.request=2n;
  rows.balances.some=[92n,2n,0n,2n];
  const result=await observe(rows);
  assert.deepEqual([result.state,result.deposited,result.credit,result.wallet,result.paid],
    ['deposited',94n,0n,92n,0n]);
});

test('the oldest of 512 retained commands remains readable',async()=>{
  const rows=fixture('paid');
  rows.status.completed=514n;
  rows.info.earliest_log=3n;
  const result=await observe(rows);
  assert.deepEqual([result.state,result.id,result.paid],['paid',3n,89n]);
});

test('a submitted deposit stays unknown until pool confirmation arrives',async()=>{
  const rows=fixture('pending');
  rows.status.active.expires=rows.status.active.sent_at+601n*second;
  const result=await observe(rows,{during:r=>{ r.info.cycles_low-=500_000n; }});
  assert.deepEqual([result.state,result.deposited,result.paid],['unknown',0n,0n]);
});

test('the only possible active ID is the next one after completed',async()=>{
  const rows=fixture('unknown');
  rows.status.completed=1n;
  assert.equal((await observe(rows)).state,'unavailable');
});

test('rejects missing and mismatched receiver, pool and token identities',async()=>{
  for (const request of [{receiver:other},{pool:other},{token:other},{outputToken:other},
    {receiver:undefined},{pool:undefined},{token:undefined},{outputToken:undefined}]) {
    assert.equal((await observe(fixture('paid'),{request})).state,'unavailable');
  }
});

for (const [name,change] of [
  ['different receiver in info',r=>{ r.info.receiver=bytes(other); }],
  ['caller is not a controller',r=>{ r.info.controller=false; }],
  ['paused dispatch',r=>{ r.info.paused=true; }],
  ['absent retained row',r=>{ r.logs=[]; }],
  ['evicted ID followed by the oldest retained row',r=>{
    r.status.completed=515n; r.info.earliest_log=4n; r.logs[0].id=4n;
  }],
  ['matching log outside the 512-command window',r=>{ r.status.completed=515n; }],
  ['matching log below the retained history floor',r=>{ r.status.completed=4n; r.info.earliest_log=4n; }],
  ['duplicate rows',r=>{ r.logs.push(structuredClone(r.logs[0])); }],
  ['active and logged copies',r=>{ r.status.active=fixture('unknown').status.active; }],
  ['premature log',r=>{ r.status.completed=2n; }],
  ['different command kind',r=>{ r.logs[0].kind=4; }],
  ['different command ID',r=>{ r.logs[0].id=2n; }],
  ['different side',r=>{ r.logs[0].side=1; }],
  ['different route index',r=>{ r.logs[0].route=1; }],
  ['missing route',r=>{ r.status.count=0; }],
  ['different recipient',r=>{ r.logs[0].recipient=bytes(other); }],
  ['incomplete stage in history',r=>{ r.logs[0].stage=4; }],
  ['paid amount inconsistent with output fee',r=>{ r.logs[0].paid=90n; }],
  ['paid despite price refusal',r=>{ r.logs[0].code=3; }],
  ['paid without a submitted withdrawal',r=>{ r.logs[0].expires=0n; }],
  ['deposit without an attempted send',r=>{ r.logs[0].sent_at=0n; }],
  ['no balance reply',r=>{ r.balances=null; }],
  ['incomplete balance tuple',r=>{ r.balances.some.pop(); }],
  ['negative credit',r=>{ r.balances.some[2]=-1n; }],
]) {
  test('returns unavailable for '+name,async()=>{
    const rows=fixture('paid');
    change(rows);
    assert.equal((await observe(rows)).state,'unavailable');
  });
}

test('a lost reply at any step prevents a conclusive result',async()=>{
  for (let lose=1;lose<=9;lose++) {
    assert.equal((await observe(fixture('paid'),{lose})).state,'unavailable','call '+lose);
  }
});

for (const [name,state,during] of [
  ['generation','paid',r=>{ r.status.generation++; }],
  ['completion count','paid',r=>{ r.status.completed++; }],
  ['sample','deposited',r=>{ r.route.sampled++; }],
  ['payout block','paid',r=>{ r.logs[0].payout_block++; }],
  ['pending send time','unknown',r=>{ r.status.active.sent_at++; }],
]) {
  test('rejects a changed '+name+' even when the adapter reuses its objects',async()=>{
    for (const shared of [false,true]) {
      const result=await observe(fixture(state),{during,shared});
      assert.equal(result.state,'unavailable');
    }
  });
}
