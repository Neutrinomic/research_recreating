import {createHash} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewExpired,recoverBatch,replicaNs} from './continue.mjs';
function sale(outcomes,collect=false) {
  const owner=Uint8Array.of(42,1);
  const c={pool:303n,swap:[1,1],governance:[2,1],token:[3,1],icp:[4,1],token_fee:1n,icp_fee:2n};
  const p={id:1n,attempts:1,last_attempt:1n,created_at_time:1n,memo:[42],sender:c.swap,
    to:c.governance,ledger:c.token,from:[],sub:Array(32).fill(1),gross:101n,fee:1n,block:null,failed:false};
  const account=domain=>createHash('sha256').update('civic/'+domain+'/v1\0').update(owner).digest();
  const buyer={accepted:101n,owner,execution:{some:0n},swept:false,funding_operation:null,
               sweep_operation:null,stake:0n,neuron:0n};
  const state={phase:'Committed',raised:303n};
  p.sub=account('stake');
  if(collect){
    Object.assign(p,{from:account('swap'),sub:[],fee:2n,ledger:c.icp});
    Object.assign(buyer,{funding_operation:{some:2n},neuron:1n,stake:100n});
  }
  const calls=[];
  const now=async()=>86400_000_000_000n;
  async function swap(method,...args) {
    switch(method) {
      case 'role':return 'swap';
      case 'config':return c;
      case 'payment':return {some:p};
      case 'buyer':return buyer;
      case 'sale':return state;
      case 'settlement_status':return {some:{owner,id:0n,stage:collect?'Collect':'Fund',status:'Blocked',operation_id:{some:1n}}};
      case 'recover_settlement': {
        calls.push(args);
        assert.deepEqual(args,[0n,1n,1n]);
        const x=outcomes.shift();
        if(x instanceof Error) throw x;
        if(typeof x==='object')return x;
        if(typeof x==='bigint')return {status:'Scanning',operation:1n,next_end:x,block:null};
        return {operation:1n,next_end:0n,status:x,block:x==='Held'?null:{some:0n}};
      }
    }
    assert.fail(method);
  }
  return {swap,now,p,calls,buyer,state,c,review:()=>reviewExpired(swap,0n,now)};
}

test('stop on any final reply, including block zero, with no second authorization',async()=>{
  for(const end of ['Renewed','Held','Receipt']) {
    const {calls,review,swap,now}=sale([10n,3n,end,'Renewed']);
    const row=await review();
    assert.equal(row.net,100n);
    assert.equal(calls.length,0);
    const result=await recoverBatch(swap,row,now);
    assert.deepEqual(result,{status:end,calls:3,operation:1n,block:end==='Held'?null:0n});
    assert.equal(calls.length,3);
  }
});
test('a budget exhaustion returns progress and requires another explicit request',async()=>{
  const {calls,review,swap,now}=sale([12n,6n,'Renewed']);
  const row=await review();
  for(const n of [0,257,-2,1.2]) await assert.rejects(recoverBatch(swap,row,now,n),/limit/);
  assert.equal(calls.length,0);
  assert.deepEqual(await recoverBatch(swap,row,now,2),{status:'Scanning',calls:2,operation:1n,next_end:6n});
  assert.equal(calls.length,2);
});
test('malformed, inconclusive, wrong or nondecreasing responses halt immediately',async()=>{
  for(const x of [3n,4n,0n,1n<<64n,new Error('reply lost'),'Surprise',{operation:9n,status:'Receipt',next_end:0n,block:{some:1n}}]){
    const {calls,review,swap,now}=sale([3n,x,'Renewed']);
    await assert.rejects(recoverBatch(swap,await review(),now));
    assert.equal(calls.length,2);
  }
});
test('a change in the original terms stops the next page',async()=>{
  const {p,calls,review,swap,now}=sale([12n,'Renewed']);
  const row=await review();
  await assert.rejects(recoverBatch(swap,row,now,3,()=>{p.gross++}),/changed/);
  assert.equal(calls.length,1);
});
test('bind both assets to the bid, sale, stage and exact subaccount before any request',async()=>{
  for(const collect of [true,false]){
    const good=sale(['Receipt'],collect);
    const row=await good.review();
    assert.equal(row.gross,101n);
    assert.equal(row.net,collect?99n:100n);
    assert.equal(row.accepted,101n);
    for(const change of [
      x=>x.p[collect?'from':'sub'][7]^=1,
      x=>x.p.gross++,x=>x.p.fee++,x=>x.buyer.accepted--,x=>x.buyer.swept=true,
      x=>x.buyer.stake++,x=>x.buyer.sweep_operation={some:1n},
      x=>x.buyer.funding_operation=collect?null:{some:7n},
      x=>x.state.phase='Aborted',x=>x.state.raised=0n,x=>x.c.pool+=11n
    ]){
      const ctx=sale(['Renewed'],collect);
      change(ctx);
      await assert.rejects(ctx.review(),/changed/);
      assert.equal(ctx.calls.length,0);
    }
  }
});
test('a later sale total requires a fresh review even if the rounded allocation stays equal',async()=>{
  const {swap,review,c,state,now,calls}=sale(['Renewed']);
  const row=await review();
  state.raised++; c.pool++;
  await assert.rejects(recoverBatch(swap,row,now),/changed/);
  assert.equal(calls.length,0);
});
test('fractional PocketIC time never authorizes a premature renewal',()=>{
  assert.equal(replicaNs(1620415030000.001),1620415030000000000n);
  assert.equal(replicaNs(1.999),1000000n);
  for(const ms of [NaN,-.1,Infinity,Number.MAX_SAFE_INTEGER,'100',null])
    assert.throws(()=>replicaNs(ms),/replica time/);
});
