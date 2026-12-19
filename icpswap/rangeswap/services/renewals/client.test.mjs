import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {serialize,deserialize} from 'node:v8';
import {DatabaseSync} from 'node:sqlite';
import {Principal} from '@icp-sdk/core/principal';
import {renewalWallet} from './client.mjs';

const user=i=>Principal.fromUint8Array(Uint8Array.of(i,1));
const [owner,pool,registry]=[1,2,3].map(user);
const ledgers=[user(4),user(5)].sort((a,b)=>a.toText()<b.toText()?-1:1);
const [a,b]=ledgers;
const network='a'.repeat(64),identity={pool,registry,owner,ledgers,network,creation:17n};
const MAX=(1n<<64n)-1n,now=1_000_000_000n,expires=now+300_000_000_000n;
const approval=()=>true;
const queryNames=['pool_terms','operation_page','metadata','balances','renewal_capacity','renewal_status','fee_refresh_after'];
const updateNames=['renew_withdrawal','resume_renewal','verify_renewal_receipt','reconcile_renewal_at','request_asset_fee_refresh'];
const makeWire=()=>Object.fromEntries([...queryNames,...updateNames].map(methodName=>[methodName,
  {methodName,mode:queryNames.includes(methodName)?'query':'update',encodeRequest:serialize,decodeResponse:deserialize}]));
const target=fileURLToPath(new URL('./target/',import.meta.url));
function fixture(t) {
  mkdirSync(target,{recursive:true});
  const path=join(mkdtempSync(join(target,'unit-')),'owner.sqlite');
  const opened=new Set(),signed=[];
  const meta={ledger0:a.toUint8Array(),ledger1:b.toUint8Array(),fee0:2n,fee1:3n,mode:1};
  const state={meta,creation:17n,now,high:MAX,epoch:18n,owner,pool,fee:[2n,3n],
    available:[4000n,4000n],reserved:[0n,0n],next:[1n,1n],room:{},rows:[{},{}]};
  const actor={network,canisterId:pool,principal:owner,wire:makeWire(),
    async query(method,...args) {
      const i=args[0]?0:1;
      switch(method) {
        case 'pool_terms': return {creation:state.creation,registry:registry.toUint8Array(),epoch:state.epoch,can_exit:true};
        case 'operation_page': return {...meta,owner:state.owner.toUint8Array(),pool:state.pool.toUint8Array(),high:state.high};
        case 'metadata': return meta;
        case 'balances': return {high:state.high,available0:state.available[0],available1:state.available[1],
          reserved0:state.reserved[0],reserved1:state.reserved[1]};
        case 'fee_refresh_after': return state.after??0n;
        case 'renewal_capacity': return {...meta,next:state.next[i],attempts:0,pending:0,positions:0,
          protected_remaining:Math.max(9-Number(state.next[i]),0),shared_remaining:65_536,
          available:state.available[i],reserved:state.reserved[i],ledger:ledgers[i].toUint8Array(),
          epoch:state.epoch,retry_at:0n,reason:'ready',...state.room};
        case 'renewal_status': return state.rows[i][args[1]]??{id:0n};
        default: assert.fail(method);
      }
    },
    async sign(method,arg) {
      const args=deserialize(arg);
      signed.push({method,args,hex:Buffer.from(arg).toString('hex')});
      if(state.timeout) return new Promise(()=>{});
      if(state.lost) throw Error('Lost');
      if(state.reply) return serialize(state.reply);
      return serialize(method==='renew_withdrawal'?{id:args[0].id,code:0,reason:'accepted'}:true);
    }};
  const open=(options={})=>{
    const wallet=renewalWallet({identity,owner,actor,now:()=>state.now,path,timeoutMs:1000,ledger:id=>{
      const i=ledgers.findIndex(l=>l.toText()===id.toText());
      assert.equal(i,state.expectedAsset??0,'Do not probe the other ledger');
      return {icrc1_fee:()=>state.fee[i]};
    },...options});
    opened.add(wallet);
    return wallet;
  };
  t.after(()=>{for(const w of opened) w.close();});
  const row=(asset,id,code,block=null)=>state.rows[asset][id]={
    id:BigInt(id),route:7,decision:6,zero_for_one:asset===0,requested:4000n,minimum:0n,partial:false,
    subaccount:[],expires,settled:[4,5].includes(code),funding:{state:0},refund:{state:0},
    output:{state:code,gross:4000n,fee:asset===0?2n:3n,block:block===null?null:{some:block},execution:null}};
  return {state,actor,path,signed,open,row};
}

test('counter one is independent of ordinary MAX and the other ledger; exact signed bytes are immutable',async t=>{
  const {open,signed,state,row}=fixture(t),w=open({create:true});
  const plan=await w.review(a,expires);
  assert.deepEqual([plan.id,plan.ordinaryHigh,plan.destination,plan.net,plan.remaining],
    [1n,MAX,owner.toText(),3998n,8]);
  assert.throws(()=>{plan.scope.ledgers.reverse();});
  const admission=await w.sign(plan,p=>{assert.deepEqual(p,plan);return true;});
  assert.equal(admission.state,'admitted');
  assert.equal(signed[0].hex,plan.argumentHex);
  assert.deepEqual(signed[0].args,[{id:1n,zero_for_one:true,ledger:a.toUint8Array(),amount:4000n,
    fee0:2n,fee1:3n,epoch:18n,expires}]);
  await assert.rejects(w.sign(plan,approval),/Stale/);
  assert.equal((await w.preflight(a)).reason,'inspect');
  state.expectedAsset=1;
  const other=await w.review(b,expires);
  assert.deepEqual([other.id,other.net],[1n,3997n]);
  await w.sign(other,approval);
  assert.equal(signed[1].args[0].zero_for_one,false);
  row(1,1,4,0n);
  assert.equal((await w.inspect(b)).net,3997n);
  assert.equal((await w.inspect(a)).state,'missing');
  assert.deepEqual(w.history().last.map(x=>x.state),['admitted','paid']);
});

test('wrong creation, caller, pool, network, ledger, fee, clock and budgets stop signing',async t=>{
  const {open,signed,state,actor}=fixture(t),w=open({create:true});
  await assert.rejects(w.preflight(user(9)),/Wrong ledger/);
  for(const field of ['creation','owner','pool','epoch','now']) {
    const plan=await w.review(a,expires);
    const old=state[field];
    state[field]=['owner','pool'].includes(field)?user(9):field==='now'?old-1n:old+1n;
    await assert.rejects(w.sign(plan,approval));
    state[field]=old;
  }
  for(const field of ['principal','network','canisterId']) {
    const old=actor[field];
    actor[field]=field==='network'?'0'.repeat(64):user(9);
    await assert.rejects(w.preflight(a));
    actor[field]=old;
  }
  for(const field of ['fee0','fee1']) {
    const p=await w.review(a,expires);
    state.meta[field]++;
    await assert.rejects(w.sign(p,approval));
    state.meta[field]--;
  }
  for(const reason of ['invalid_owner','not_exhausted','policy_denied','pending_obligation','below_fee','cooldown','capacity_exhausted']) {
    state.room={reason};
    assert.equal((await w.preflight(a)).reason,reason);
    await assert.rejects(w.review(a,expires));
  }
  for(const change of [{positions:1},{pending:1},{attempts:1},{reserved:77n},{protected_remaining:7},{ledger:b.toUint8Array()}]) {
    state.room=change;
    await assert.rejects(w.review(a,expires));
  }
  state.room={};
  state.next[0]=9n;
  assert.equal((await w.preflight(a)).source,'shared');
  state.room.shared_remaining=0;
  assert.equal((await w.preflight(a)).reason,'capacity_exhausted');
  state.room={};
  state.available[0]=2n;
  assert.equal((await w.preflight(a)).reason,'below_fee');
  assert.equal(signed.length,0);
});

test('expiry and literal consent, no copied plans, fresh review after each rejected decision',async t=>{
  const {open,signed,state}=fixture(t),w=open({create:true});
  for(const end of [now,expires+1n,0,undefined]) await assert.rejects(w.review(a,end));
  const p=await w.review(a,expires);
  await assert.rejects(w.sign({...p},approval),/Stale/);
  assert.equal(await w.sign(p,()=>1),null);
  await assert.rejects(w.sign(p,approval),/Stale/);
  await assert.rejects(w.sign(await w.review(a,expires),r=>{r.argumentHex='';return true;}),/altered/);
  const old=await w.review(a,expires);
  await w.review(a,expires);
  await assert.rejects(w.sign(old,approval),/Stale/);
  const stale=await w.review(a,expires);
  await assert.rejects(w.sign(stale,()=>{state.now=expires;return true;}),/Expiry/);
  assert.equal(signed.length,0);
});

test('a timed-out intent survives reopening, blocks reissue and needs the exact asset and original terms',async t=>{
  const {open,signed,state,row}=fixture(t),w=open({create:true,timeoutMs:40});
  state.timeout=true;
  const result=await w.sign(await w.review(a,expires),approval);
  assert.equal(result.state,'uncertain');
  const fresh=open();
  state.now=expires+900_000_000_000n;
  assert.equal((await fresh.inspect(a)).state,'missing');
  await assert.rejects(fresh.review(a,state.now+1n),/Inspect/);
  for(const change of [{id:2n},{route:5},{zero_for_one:false},{partial:true},{expires:expires+1n},{subaccount:[1]}]) {
    Object.assign(row(0,1,4,8n),change);
    await assert.rejects(fresh.inspect(a));
  }
  row(0,1,3);
  assert.equal((await fresh.inspect(a)).state,'unknown');
  state.timeout=false;
  await assert.rejects(fresh.reviewRecovery(a,1n,'resume'));
  const verified=await fresh.reviewRecovery(a,1n,'verify',8n);
  assert.equal((await fresh.sign(verified,approval)).accepted,true);
  assert.equal((await fresh.inspect(a)).state,'unknown');
  const settle=await fresh.reviewRecovery(a,1n,'reconcile',8n);
  await fresh.sign(settle,approval);
  assert.deepEqual(signed[2].args,[true,1n,8n]);
  row(0,1,4,8n);
  assert.equal((await fresh.inspect(a)).block,8n);
  assert.equal(signed.filter(s=>s.method==='renew_withdrawal').length,1);
});

test('fee refresh and released BadFee each require new consent and respect the independent cooldown',async t=>{
  const {open,signed,state,row}=fixture(t),w=open({create:true});
  await w.sign(await w.review(a,expires),approval);
  row(0,1,5);
  state.next[0]=2n;
  assert.equal((await w.inspect(a)).state,'released');
  assert.equal((await w.preflight(a)).retryAt,now+900_000_000_000n);
  state.now+=899_999_999_999n;
  await assert.rejects(w.review(a,state.now+300n),/Wait/);
  state.now++;
  state.fee[0]=4n;
  state.after=state.now+10n;
  assert.equal((await w.preflight(a)).reason,'refresh_cooldown');
  state.now+=10n;
  const fee=await w.review(a);
  assert.equal(fee.method,'request_asset_fee_refresh');
  assert.equal((await w.sign(fee,approval)).next,'review');
  assert.deepEqual(signed[1].args,[0]);
  state.meta.fee0=4n;
  const retry=await w.review(a,state.now+300n);
  assert.deepEqual([retry.id,retry.net,retry.remaining],[2n,3996n,7]);
  await w.sign(retry,approval);
  assert.equal(signed.length,3);
});

test('two instances fencing the same owner sequence allow only one submission, existing records cannot be rewritten',async t=>{
  const {open,signed,path}=fixture(t),w=open({create:true}),other=open();
  const p=await w.review(a,expires),q=await other.review(a,expires);
  const results=await Promise.allSettled([w.sign(p,approval),other.sign(q,approval)]);
  assert.equal(results.filter(x=>x.value?.state==='admitted').length,1);
  assert.equal(signed.length,1);
  assert.equal(w.history().events.length,2);
  assert.throws(()=>open({owner:user(10),actor:{network,canisterId:pool,principal:user(10),wire:makeWire(),sign:()=>{}}}),
    /Wrong wallet/);
  assert.throws(()=>open({identity:{...identity,creation:19n}}),/Wrong wallet/);
  assert.throws(()=>open({create:true}),/exist/);
  const db=new DatabaseSync(path);
  try {
    assert.throws(()=>db.exec("UPDATE events SET entry='foreign' WHERE seq=0"),/immutable/);
    assert.throws(()=>db.exec('DELETE FROM events WHERE seq=1'),/immutable/);
  } finally {db.close();}
});

test('only an unassigned reservation permits resume, and changed evidence invalidates that decision',async t=>{
  const {open,signed,row}=fixture(t),w=open({create:true});
  const original=row(0,1,1);
  const review=await w.reviewRecovery(a,1n,'resume');
  original.output.execution={some:95n};
  await assert.rejects(w.sign(review,approval),/unassigned/);
  await assert.rejects(w.reviewRecovery(a,1n,'resume'),/unassigned/);
  await assert.rejects(w.reviewRecovery(a,1n,'verify',2n));
  original.output.execution=null;
  assert.equal((await w.sign(await w.reviewRecovery(a,1n,'resume'),approval)).accepted,true);
  assert.deepEqual(signed.map(x=>[x.method,x.args]),[['resume_renewal',[true,1n]]]);
  assert.equal(w.history().last[0],null);
  row(0,1,8);
  assert.equal((await w.inspect(a,1n)).state,'disputed');
  await assert.rejects(w.reviewRecovery(a,1n,'resume'));
  await assert.rejects(w.reviewRecovery(a,1n,'reconcile',2n));
});

test('a conflict or malformed reply cannot release a pending intent; only definitive declines allow re-review',async t=>{
  for(const [reply,result] of [
    [{id:1n,code:2,reason:'conflict'},'conflict'],
    [{id:1n,code:0,reason:'replayed'},'admitted'],
    [{id:0n,code:0,reason:'accepted'},'uncertain'],
    [{id:1n,code:2,reason:'accepted'},'uncertain'],
    [{id:1n,code:1,reason:'unknown'},'uncertain'],
    [{id:1n,code:4,reason:'stale_exit_terms'},'declined']]) {
    const {open,state,signed}=fixture(t),w=open({create:true});
    state.reply=reply;
    assert.equal((await w.sign(await w.review(a,expires),approval)).state,result);
    assert.equal((await open().preflight(a)).reason,result==='declined'?'ready':'inspect');
    assert.equal(signed.length,1);
  }
});

test('one immutable plan never signs after a slow fee read reaches expiry',async t=>{
  const {open,state,signed}=fixture(t);
  let reads=0;
  const w=open({create:true,ledger:()=>({icrc1_fee:()=>{
    if(++reads===2) state.now=expires;
    return 2n;
  }})});
  await assert.rejects(w.sign(await w.review(a,expires),approval),/expired/);
  assert.equal(signed.length,0);
  assert.equal(w.history().events.length,0);
});
