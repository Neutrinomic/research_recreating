import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {capacityExit,guardedRequest} from './client.mjs';

const user=n=>Principal.fromUint8Array(Uint8Array.of(n,1));
const [owner,pool,registry,x,y]=[1,2,3,4,5].map(user);
const request={id:5n,gross:60n,expires:1000n};
function fixture(asset=0,modern=true,guarded=false) {
  const events=[];
  const selected=asset?y:x;
  const ids={ledger0:x.toUint8Array(),ledger1:y.toUint8Array()};
  const state={actor:owner,site:pool,now:10n,fee:asset?3n:2n,retryAt:0n,high:4n,
    free:60n,held:20n,otherHeld:80n,positions:[],epoch:1n,mode:1,creation:2n,canExit:true,fee0:2n,fee1:3n,
    room:{extended:true,ordinary_remaining:0,exit_only:true,pending:0,exit_attempts0:8,exit_attempts1:8}};
  const flow=capacityExit({owner,pool,registry,creation:2n,input:selected,wire:{submit_detailed:{},...(modern?{admission_capacity:{}}:{}),...(guarded?{withdraw_guarded:{}}:{})},
    connected:()=>state.actor,now:()=>state.now,
    ledger:id=>{
      assert.equal(id.toText(),selected.toText(),'Peer must not be read');
      return {icrc1_fee:async()=>state.fee};
    },
    call:async(method,...args)=>{
      switch(method) {
        case 'operation_page': return {...ids,pool:state.site.toUint8Array(),owner:owner.toUint8Array(),
          rows:[],high:state.high,next:null};
        case 'pool_terms': return {epoch:state.epoch,creation:state.creation,registry:registry.toUint8Array(),
          remaining:BigInt(state.room.ordinary_remaining),next_request:state.high+1n,can_exit:state.canExit,retired:true};
        case 'metadata': return {...ids,mode:state.mode,fee0:state.fee0,fee1:state.fee1};
        case 'balances': return {high:state.high,available0:asset?500n:state.free,available1:asset?state.free:500n,
          reserved0:asset?state.otherHeld:state.held,reserved1:asset?state.held:state.otherHeld};
        case 'admission_capacity':
          assert.ok(modern);
          if(state.fail) throw Error('Capacity unavailable');
          return state.room;
        case 'positions':
          assert.deepEqual(args,[owner.toUint8Array(),0n,1]);
          return state.positions;
        case 'fee_refresh_after': return state.retryAt;
        case 'request_asset_fee_refresh': events.push([method,...args]); return true;
        case 'withdraw_guarded':
          assert.ok(guarded);
          events.push([method,...args]);
          if (state.loseReply) throw Error('guarded response lost');
          return {code:4,reason:'stale_exit_terms',fee0:state.fee0,fee1:state.fee1,high:state.high,now:state.now};
        case 'submit_detailed':
          assert.ok(!guarded);
          events.push([method,...args]);
          if (state.loseReply) throw Error('response lost');
          return {code:0,reason:'accepted',fee0:state.fee0,fee1:state.fee1,high:request.id,now:state.now};
        default: assert.fail(method);
      }
    },
  });
  return {state,flow,events};
}

test('guarded Wire signs every guard with the owner default destination and never downgrades',async()=>{
  for (const asset of [0,1]) for (const mode of [0,1,2]) {
    const {state,flow,events}=fixture(asset,true,true);
    Object.assign(state.room,{extended:mode>0,exit_only:mode===2,ordinary_remaining:mode===2?0:1});
    const p=await flow.review(request);
    assert.deepEqual(guardedRequest(p),{id:5n,zero_for_one:asset===0,ledger:(asset?y:x).toUint8Array(),
      amount:60n,fee0:2n,fee1:3n,expires:1000n,storage_mode:mode,attempts:8,
      available:60n,reserved:20n,pending:0,epoch:1n});
    const stale=await flow.confirm(p);
    assert.deepEqual([stale.code,stale.next],[4,'review']);
    state.loseReply=true;
    const second=await flow.review(request);
    await assert.rejects(flow.confirm(second),/guarded response lost/);
    await assert.rejects(flow.confirm(second),/Stale/);
    assert.deepEqual(events,[['withdraw_guarded',guardedRequest(p)],['withdraw_guarded',guardedRequest(second)]]);
  }
  assert.throws(()=>fixture(0,false,true),/requires capacity/);
  assert.throws(()=>capacityExit({call:()=>{}}),/Wire method table/);
  const old=fixture();
  assert.throws(()=>guardedRequest(undefined),/guarded withdrawal/);
  assert.throws(()=>guardedRequest({guarded:true,action:'refreshAssetFee'}),/guarded withdrawal/);
  assert.throws(()=>guardedRequest({guarded:false,action:'withdraw'}),/guarded withdrawal/);
  assert.equal(old.flow.guarded,false);
  assert.equal((await old.flow.confirm(await old.flow.review(request))).code,0);
});

test('overlapping reviews, changes during recheck and double confirmation send at most once',async()=>{
  const {state,flow,events}=fixture(0,true,true);
  const a=flow.review(request),b=flow.review(request);
  await assert.rejects(a);
  const p=await b;
  await assert.rejects(flow.confirm({...p}),/Stale/);
  const outdated=flow.confirm(p);
  flow.invalidate();
  await assert.rejects(outdated);
  assert.deepEqual(events,[]);
  const second=await flow.review(request);
  state.held++;
  await assert.rejects(flow.confirm(second),/details changed/);
  state.held--;
  const last=await flow.review(request);
  const pair=await Promise.allSettled([flow.confirm(last),flow.confirm(last)]);
  assert.deepEqual(pair.map(p=>p.status),['fulfilled','rejected']);
  assert.deepEqual(events,[['withdraw_guarded',guardedRequest(last)]]);
});

test('fees still require a distinct confirmation and a changed owner cannot dispatch',async()=>{
  const {state,flow,events}=fixture(1,true,true);
  state.fee=4n;
  const refresh=await flow.review(request);
  assert.equal(refresh.action,'refreshAssetFee');
  assert.equal((await flow.confirm(refresh)).accepted,true);
  state.fee1=4n;
  const ready=await flow.review(request);
  state.actor=user(11);
  await assert.rejects(flow.confirm(ready),/Wallet selection/);
  assert.deepEqual(events,[['request_asset_fee_refresh',1]]);
});
