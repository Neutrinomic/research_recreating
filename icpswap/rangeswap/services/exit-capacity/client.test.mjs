import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {capacityExit} from './client.mjs';

const user=n=>Principal.fromUint8Array(Uint8Array.of(n,1));
const [owner,pool,registry,x,y]=[1,2,3,4,5].map(user);
const request={id:5n,gross:60n,expires:1000n};
function fixture(asset=0,modern=true) {
  const events=[];
  const selected=asset?y:x;
  const ids={ledger0:x.toUint8Array(),ledger1:y.toUint8Array()};
  const state={actor:owner,site:pool,now:10n,fee:asset?3n:2n,retryAt:0n,high:4n,
    free:60n,held:20n,otherHeld:80n,positions:[],epoch:1n,mode:1,creation:2n,canExit:true,fee0:2n,fee1:3n,
    room:{extended:true,ordinary_remaining:0,exit_only:true,pending:0,exit_attempts0:8,exit_attempts1:8}};
  const flow=capacityExit({owner,pool,registry,creation:2n,input:selected,wire:modern?{admission_capacity:{}}:{},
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
        case 'submit_detailed':
          events.push([method,...args]);
          if (state.loseReply) throw Error('response lost');
          return {code:0,reason:'accepted',fee0:state.fee0,fee1:state.fee1,high:request.id,now:state.now};
        default: assert.fail(method);
      }
    },
  });
  return {state,flow,events};
}

test('complete protected-exit decision table mirrors the selected-asset debt guard',async()=>{
  let signed=0,blocked=0;
  for (const asset of [0,1]) for (let attempts=0;attempts<=8;attempts++)
  for (const held of [0n,20n]) for (const pending of [0,1]) for (const open of [false,true]) {
    const {state,flow,events}=fixture(asset);
    state.room['exit_attempts'+asset]=attempts;
    state.held=held;
    state.room.pending=pending;
    state.positions=open?[8n]:[];
    const allowed=attempts>1 || (attempts===1 && !held && !pending && !open);
    for (const gross of [59n,60n,61n,held?60n+held:62n]) {
      if (allowed&&gross===60n) {
        const p=await flow.review({...request,gross});
        assert.deepEqual([p.lastAttempt,p.attempts,p.terminal,p.gross,p.reserved,p.pending],
          [attempts===1,attempts,true,60n,held,pending]);
        assert.equal((await flow.confirm(p)).code,0);
        ++signed;
      } else {
        await assert.rejects(flow.review({...request,gross}),/full available|Only available|exhausted|Last attempt/);
        ++blocked;
      }
    }
    assert.equal(events.length,Number(allowed));
    if (allowed) assert.deepEqual(events[0],['submit_detailed',{id:5n,route:5,zero_for_one:asset===0,
      amount:60n,minimum:0n,partial:false,fee0:2n,fee1:3n,expires:1000n,subaccount:[]}]);
  }
  assert.deepEqual([signed,blocked],[114,462]);
});

test('both ordinary limits allow partial credit with other work pending',async()=>{
  for (const extended of [false,true]) {
    const {state,flow}=fixture(1);
    Object.assign(state.room,{exit_only:false,ordinary_remaining:12,pending:1,extended});
    const p=await flow.review({...request,gross:10n});
    assert.equal(p.net,7n);
    assert.equal(p.terminal,false);
    assert.equal((await flow.confirm(p)).reason,'accepted');
  }
});

test('each changed term invalidates consent without dispatch or fallback',async()=>{
  for (const change of [{actor:user(9)},{site:user(8)},{creation:7n},{now:9n},{now:1000n},{canExit:false},
    {epoch:2n},{mode:2},{fee0:6n},{fee1:5n},{fee:4n},{held:21n},{high:5n},{free:61n},{fail:true},
    {room:{exit_attempts0:1}},{room:{pending:1}},{room:{exit_only:false,ordinary_remaining:10}},
    {room:{exit_only:false}},{room:{pending:-1}},{room:{exit_attempts0:10}}]) {
    const {state,flow,events}=fixture();
    const p=await flow.review(request);
    if(change.room) Object.assign(state.room,change.room);
    else Object.assign(state,change);
    await assert.rejects(flow.confirm(p));
    assert.deepEqual(events,[]);
  }
});

test('a late position cannot spend the last attempt and a high request cannot skip the next ID',async()=>{
  const {state,flow,events}=fixture();
  state.held=0n;
  state.room.exit_attempts0=1;
  await assert.rejects(flow.review({...request,id:(1n<<64n)-1n}),/next owner/);
  const p=await flow.review(request);
  state.positions=[6n];
  await assert.rejects(flow.confirm(p),/closed positions/);
  assert.deepEqual(events,[]);
});

test('fee refresh uses only the selected actor, observes cooldown and requires separate confirmation',async()=>{
  const {state,flow,events}=fixture(1);
  state.fee=4n;
  state.retryAt=12n;
  const earlier=await flow.review(request);
  assert.equal(earlier.net,null);
  await assert.rejects(flow.confirm(earlier),/cooling/);
  state.now=12n;
  const p=await flow.review(request);
  assert.equal((await flow.confirm(p)).next,'review');
  await assert.rejects(flow.confirm(p),/Stale/);
  assert.deepEqual(events,[['request_asset_fee_refresh',1]]);
  state.fee1=4n;
  const ready=await flow.review(request);
  const results=await Promise.allSettled([flow.confirm(ready),flow.confirm(ready)]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  assert.equal(events.length,2);
  assert.equal(ready.net,56n);
});

test('older Wire selects the previous conservative one-asset flow',async()=>{
  const {state,flow,events}=fixture(0,false);
  assert.equal(flow.kind,'legacy');
  await assert.rejects(flow.review(request),/capacity/);
  state.held=0n;
  assert.equal((await flow.confirm(await flow.review(request))).code,0);
  assert.equal(events.length,1);
});

test('a lost admission reply never repeats the update or falls back to the older flow',async()=>{
  const {state,flow,events}=fixture();
  const p=await flow.review(request);
  state.loseReply=true;
  await assert.rejects(flow.confirm(p),/response lost/);
  await assert.rejects(flow.confirm(p),/Stale/);
  assert.deepEqual(events.map(([method])=>method),['submit_detailed']);
  state.high=5n;
  await assert.rejects(flow.review(request),/next owner/);
  assert.equal(events.length,1);
});

test('the final attempt uses current available credit, never fee-sized dust or an expired request',async()=>{
  const {state,flow,events}=fixture();
  state.room.exit_attempts0=1;
  state.held=0n;
  for (const gross of [0n,1n,2n]) await assert.rejects(flow.review({...request,gross}));
  state.free=2n;
  await assert.rejects(flow.review({...request,gross:2n}),/exceed/);
  state.free=3n;
  await assert.rejects(flow.review({...request,gross:3n,expires:state.now}),/expiry/);
  await assert.rejects(flow.review({...request,gross:3n,expires:state.now+3_600_000_000_001n}),/expiry/);
  const p=await flow.review({...request,gross:3n});
  assert.equal(p.net,1n);
  flow.invalidate();
  await assert.rejects(flow.confirm(p),/Stale/);
  assert.equal(events.length,0);
});
