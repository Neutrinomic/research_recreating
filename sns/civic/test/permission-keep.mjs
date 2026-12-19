// Keep owner-only V10 records and V11 grants through a real three-role upgrade.
import assert from 'node:assert/strict';
import {keepArgs,checkModules} from './role-upgrade.mjs';
import {args as constructorArgs, UNIT, DAY} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {launch,at} from './sns-rewards.mjs';

const original = '2031624215424c6c2dd5d8b1118268a2b8c43143c84ff720118a8db013cc1784';
const roles = ['governance','swap','root'];

let saved;

export async function args(ctx) {
  if (ctx.step===0) {
    if (!ctx.image.wire.add_neuron_permissions) assert.equal(ctx.image.wasmSha256,original);
    return constructorArgs(ctx);
  }
  assert.ok(ctx.image.wire.add_neuron_permissions);
  return keepArgs(ctx,saved);
}

async function snapshot(env,image,poll){
  const {callImage,outsider:x,buyers:[a,b],id}=env;
  const read=(...args)=>callImage(image,'governance',x,...args);
  return [await read('stats'),await read('proposal',poll),await read('motion_key',id(b)),
    await read('history_capacity',1),await read('history_page',1,0n,16),
    await read('get_neuron',id(a)),await read('get_neuron',id(b))];
}
export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {as,read,id,outsider:x,buyers:[a,b],sender,call}=env;
  const modern=Boolean(ctx.baseline.wire.add_neuron_permissions);
  await checkModules(env,ctx.baseline);
  await as(b,'set_motion_key',0n,{some:x});
  const fee={tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}};
  if(modern) {
    await as(a,'add_neuron_permissions',id(a),0n,x,[3]);
    await as(b,'add_neuron_permissions',id(b),0n,x,[1,4,8]);
  }
  const poll=modern ? await as(x,'propose_as_delegate',id(a),1n,'Policy',fee)
                    : await as(a,'propose','Policy',fee);
  await read('continue_roll',poll,0n);
  assert.equal((await env.proposal(poll)).supporters,1n);
  await env.advance(2n);
  for(const role of roles){
    const status=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...status},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved={env,modern,poll,retained:await snapshot(env,ctx.baseline,poll),
    grants:modern?await as(b,'neuron_permissions',id(b)):null};
  return saved;
}
export async function verify({state,current,baseline}) {
  const {env,modern,poll,retained,grants,arg}=state;
  const {pic,config:c,sender,outsider:x,buyers:[a,b,d,f],id,as,callImage,proposal}=env;
  for(const role of ['swap','root'])await keepImage(pic,sender,c[role],current,arg);
  await checkModules(env,current);
  const act=(who,...args)=>callImage(current,'governance',who,...args);
  const delegated=(...args)=>act(x,...args);
  for(const image of [baseline,current])assert.deepEqual(await snapshot(env,image,poll),retained);
  const n=id(b);
  if(modern){
    assert.deepEqual(await act(b,'neuron_permissions',n),grants);
    assert.deepEqual(await delegated('delegated_neurons',0n,128),[id(a),n].sort((a,b)=>a<b?-1:1));
  } else {
    assert.equal((await act(b,'neuron_permissions',n)).some.revision,0n);
    assert.equal(await delegated('neuron_permissions',n),null);
    assert.deepEqual(await delegated('delegated_neurons',0n,128),[]);
    await assert.rejects(delegated('vote_as_delegate',n,0n,poll,true),/missing/);
    await act(b,'add_neuron_permissions',n,0n,x,[4]);
  }
  await act(b,'revoke_all_neuron_permissions',n,1n);
  await act(b,'add_neuron_permissions',n,2n,x,[4]);
  await assert.rejects(delegated('vote_as_delegate',n,1n,poll,true),/stale/);
  await delegated('vote_as_delegate',n,3n,poll,true);
  assert.equal((await proposal(poll)).supporters,modern?1n:2n);
  await as(d,'vote',poll,true);
  assert.equal((await proposal(poll)).supporters,modern?2n:3n);
  await act(b,'revoke_all_neuron_permissions',n,3n);
  if(modern) await act(a,'revoke_all_neuron_permissions',id(a),1n);
  assert.deepEqual(await delegated('delegated_neurons',0n,128),[]);
  // The legacy, separately revocable key must still work on motions only.
  const motion=await env.publish(f);
  await as(x,'vote_motion',motion,n,1n,true);
  assert.equal((await proposal(motion)).status,'Adopted');
  await as(b,'set_motion_key',1n,null);
  await at(pic,(await proposal(poll)).deadline);
  assert.equal(await delegated('finalize',poll),'Adopted');
  await env.advance(DAY);
  await as(d,'execute_fee',poll);
  assert.equal((await delegated('stats')).fee,2n*UNIT);
  await env.advance(2n);
  for(const image of [baseline,current]){
    await checkClosedHistories({...env,call:(...args)=>callImage(image,...args)},image,[['governance',1]]);
  }
  return modern?'V11 grants, signer independence and revocation survived KEEP.':
    'V10 roll, motion key and prior support survived KEEP without implicit grants.';
}
