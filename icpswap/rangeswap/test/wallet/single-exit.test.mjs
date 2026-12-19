import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {singleAssetExit} from './single-exit.mjs';

const who = s => Principal.selfAuthenticating(new TextEncoder().encode(s));
const bytes = p => p.toUint8Array();
const [owner,pool,registry,peer,input] = ['me','old','registry','a','b'].map(who);
const req = {id: 4n, gross: 60n, expires: 200n};
function fixture() {
  const events = [];
  const ctx = {now:10n,fee:2n,retry:0n,mode:1,remaining:12n,epoch:3n,high:3n,canExit:true,
    me:owner,site:pool,cached:2n,peerFee:5n,reserve:0n,ledger:input};
  const flow = singleAssetExit({owner,pool,registry,input,creation:7n,now:async()=>ctx.now,
    ledger(p) {
      assert.equal(p.toText(),input.toText());
      return {icrc1_fee:async()=>ctx.fee};
    },
    call:async(method,...args)=>{
      const ids = {ledger0:bytes(peer),ledger1:bytes(ctx.ledger)};
      switch (method) {
        case 'operation_page': return {...ids,pool:bytes(ctx.site),owner:bytes(ctx.me),high:ctx.high,rows:[],next:null};
        case 'pool_terms': return {epoch:ctx.epoch,registry:bytes(registry),creation:7n,retired:true,
          remaining:ctx.remaining,can_exit:ctx.canExit,next_request:ctx.high+1n};
        case 'metadata': return {...ids,mode:ctx.mode,fee0:ctx.peerFee,fee1:ctx.cached};
        case 'balances': return {high:ctx.high,available1:100n,reserved1:ctx.reserve};
        case 'fee_refresh_after': return ctx.retry;
        case 'request_asset_fee_refresh': events.push([method,...args]); return true;
        case 'submit_detailed':
          events.push([method,...args]);
          return {code:0,reason:'accepted',fee0:ctx.peerFee,fee1:ctx.cached,high:4n,now:ctx.now};
        default: assert.fail(method);
      }
    },
  });
  return {ctx,events,flow};
}

test('token1 signs both cached fees and never requests the other actor', async()=>{
  const {flow,events} = fixture();
  const plan=await flow.review(req);
  assert.equal(plan.net,58n);
  assert.ok(Object.isFrozen(plan));
  const results=await Promise.allSettled([flow.confirm(plan),flow.confirm(plan)]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  assert.deepEqual(events,[['submit_detailed',{id:4n,route:5,zero_for_one:false,amount:60n,
    minimum:0n,partial:false,fee0:5n,fee1:2n,expires:200n,subaccount:[]}]]);
});

test('confirmation stops on clock, party, policy, balance, number or either fee changing', async()=>{
  for (const change of [{now:9n},{now:200n},{site:peer},{me:input},{epoch:4n},{mode:2},{canExit:false},
    {fee:3n},{cached:3n},{peerFee:6n},{high:4n},{reserve:40n},{ledger:owner}]) {
    const {ctx,flow,events}=fixture();
    const plan=await flow.review(req);
    Object.assign(ctx,change);
    await assert.rejects(flow.confirm(plan));
    assert.deepEqual(events,[]);
  }
  const {flow,events} = fixture();
  const pending=flow.review(req);
  flow.invalidate();
  await assert.rejects(pending,/selection changed/);
  assert.deepEqual(events,[]);
});

test('fee refresh respects cooldown and requires separate withdrawal approval', async()=>{
  const {flow,ctx,events}=fixture();
  ctx.fee=3n;
  ctx.retry=11n;
  const early=await flow.review(req);
  assert.equal(early.net,null);
  await assert.rejects(flow.confirm(early),/cooling/);
  ctx.now=11n;
  await flow.confirm(await flow.review(req));
  assert.deepEqual(events,[['request_asset_fee_refresh',1]]);
  ctx.cached=ctx.fee;
  ctx.remaining=0n;
  await assert.rejects(flow.review(req),/capacity/);
  await assert.rejects(flow.review({...req,gross:3n}),/capacity/);
  const review = await flow.review({...req,gross:100n});
  assert.equal(review.net,97n);
  assert.equal(events.length,1);
});
