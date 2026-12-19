import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {serialize,deserialize} from 'node:v8';
import {Principal} from '@icp-sdk/core/principal';
import {renewalWallet} from '../renewals/client.mjs';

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

import {sameNumber} from './same-number.mjs';

const freshExpiry=expires+200n;
async function lost(t) {
  const f=fixture(t),{open,state,path,actor}=f;
  state.lost=true;
  const w=open({create:true});
  const old=await w.review(a,expires);
  assert.equal((await w.sign(old,approval)).state,'uncertain');
  state.lost=false;
  state.now=expires;
  const options={identity,owner,actor,now:()=>state.now,path,ledger:()=>({icrc1_fee:()=>state.fee[0]})};
  function resume() {
    const r=sameNumber(options,a);
    t.after(()=>r.close());
    return r;
  }
  return {...f,w,old,options,resume,r:resume()};
}

test('reconnect preserves loss and binds ledger, account, original pool and exact number',async t=>{
  const {options,actor,r,state,signed}=await lost(t);
  assert.throws(()=>sameNumber(options,b),/saved/);
  assert.throws(()=>sameNumber({...options,identity:{...identity,creation:19n}},a),/Wrong wallet/);
  state.now=expires-1n;
  await assert.rejects(r.review(freshExpiry),/expire/);
  state.now++;
  state.next[0]=2n;
  await assert.rejects(r.review(freshExpiry),/advanced/);
  state.next[0]=1n;
  actor.principal=user(10);
  await assert.rejects(r.review(freshExpiry),/Wallet/);
  actor.principal=owner;
  state.room.reason='pending_obligation';
  await assert.rejects(r.review(freshExpiry));
  assert.equal(signed.length,1);
});

test('fresh confirmation excludes editing, cancellation, stale terms and a late original',async t=>{
  const {r,state,row,signed}=await lost(t);
  const p=await r.review(freshExpiry);
  assert.equal(await r.sign(p,()=>1),null);
  await assert.rejects(r.sign(p,approval),/Review/);
  await assert.rejects(r.sign(await r.review(freshExpiry),d=>{d.prior=[];return true;}),/Approval/);
  await assert.rejects(r.sign(await r.review(freshExpiry),()=>{state.epoch++;return true;}),/terms/);
  await assert.rejects(r.sign(await r.review(freshExpiry),()=>{row(0,1,4,0n);return true;}),/exists/);
  assert.equal((await r.inspect()).block,0n);
  assert.equal(signed.length,1);
});

test('if the fresh request is refused, the old one remains possible even across reopen',async t=>{
  const {r,old,resume,w,row,state,signed}=await lost(t);
  state.reply={id:1n,code:4,reason:'stale_exit_terms'};
  assert.equal((await r.sign(await r.review(freshExpiry),approval)).state,'declined');
  assert.equal((await w.preflight(a)).reason,'inspect');
  const next=resume();
  assert.equal((await next.inspect()).state,'missing');
  await assert.rejects(next.review(freshExpiry+100n),/expire/);
  assert.equal(next.history().versions.length,2);
  row(0,1,4,7n);
  assert.deepEqual((await next.inspect()).winner,old);
  assert.equal(signed.length,2);
});

test('second reply lost, further fresh attempt admitted, receipt must match one signed version',async t=>{
  const {state,r,row,signed,resume}=await lost(t);
  state.lost=true;
  assert.equal((await r.sign(await r.review(freshExpiry),approval)).state,'uncertain');
  state.lost=false;
  state.now=freshExpiry+1n;
  const later=resume(),p=await later.review(freshExpiry+100n);
  assert.equal(p.prior.length,2);
  assert.equal((await later.sign(p,approval)).state,'admitted');
  await assert.rejects(later.review(freshExpiry+200n),/Inspect/);
  const report=row(0,1,4,2n);
  report.expires=freshExpiry+99n;
  await assert.rejects(later.inspect(),/matches/);
  report.expires=p.proposed.expires;
  assert.deepEqual((await later.inspect()).winner,p.proposed);
  assert.equal(signed.length,3);
  assert.ok(signed.every(s=>s.args[0].id===1n));
});

test('fee refresh is separate, and the changed version can be reconciled by block',async t=>{
  const {state,r,row,signed,w}=await lost(t);
  state.fee[0]=5n;
  const refresh=await r.review();
  assert.equal(refresh.proposed.method,'request_asset_fee_refresh');
  assert.equal((await r.sign(refresh,approval)).accepted,true);
  assert.equal(r.history().versions.length,1);
  state.meta.fee0=5n;
  const retry=await r.review(freshExpiry);
  assert.deepEqual([retry.prior[0].fee,retry.proposed.fee],[2n,5n]);
  await r.sign(retry,approval);
  const receipt=row(0,1,3);
  receipt.expires=freshExpiry;
  receipt.output.fee=5n;
  assert.equal((await r.inspect()).state,'unknown');
  for(const action of ['verify','reconcile']) {
    const recovery=await r.reviewRecovery(action,11n);
    assert.equal((await r.sign(recovery,approval)).accepted,true);
  }
  Object.assign(receipt.output,{state:4,block:{some:11n}});
  receipt.settled=true;
  assert.equal((await r.inspect()).net,3995n);
  assert.equal(w.history().last[0].state,'paid');
  assert.equal(signed.filter(s=>s.method==='renew_withdrawal').length,2);
});

test('concurrent approving instances cannot submit two fresh variants',async t=>{
  const {r,resume,signed}=await lost(t),other=resume();
  const a=await r.review(freshExpiry),b=await other.review(freshExpiry+1n);
  const answers=await Promise.allSettled([r.sign(a,approval),other.sign(b,approval)]);
  assert.equal(answers.filter(x=>x.value?.state==='admitted').length,1);
  assert.equal(signed.length,2);
});

test('declined versions never win and a receipt cannot switch to another signed expiry',async t=>{
  const {r,state,row}=await lost(t);
  state.reply={id:1n,code:4,reason:'stale_exit_terms'};
  await r.sign(await r.review(freshExpiry),approval);
  const receipt=row(0,1,3);
  receipt.expires=freshExpiry;
  await assert.rejects(r.inspect(),/contradicts/);
  receipt.expires=expires;
  assert.equal((await r.inspect()).state,'unknown');
  receipt.expires=freshExpiry;
  await assert.rejects(r.reviewRecovery('reconcile',3n),/contradicts/);
});

test('a late winner stays pinned even when both sign attempts lost their replies',async t=>{
  const {r,state,row}=await lost(t);
  state.lost=true;
  await r.sign(await r.review(freshExpiry),approval);
  const receipt=row(0,1,3);
  receipt.expires=freshExpiry;
  assert.equal((await r.inspect()).winner.expires,freshExpiry);
  receipt.expires=expires;
  await assert.rejects(r.inspect(),/contradicts/);
});
