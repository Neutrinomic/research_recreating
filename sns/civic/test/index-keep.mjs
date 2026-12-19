// An upgrade may neither add a pin to an old sale nor replace an existing pin.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {args as constructorArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {key} from './launch.mjs';
import {keepArgs,checkModules} from './role-upgrade.mjs';
import {indexModule} from './ledgers.mjs';
import {launch} from './sns-rewards.mjs';
import {catchUp} from './index.mjs';
import {walletIndex} from '../examples/index.mjs';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    if(!ctx.image.wire.token_index) assert.equal(ctx.image.wasmSha256,
      'bfd213c5481113b81706ca4c391967fcfe3fdce2b531c6ccd0d75d5fbce33854');
    return constructorArgs(ctx);
  }
  assert.ok(ctx.image.wire.token_index);
  const decoy=await ctx.pic.createCanister({sender:ctx.sender,controllers:[ctx.sender]});
  return keepArgs(ctx,saved,launch=>{launch.index={some:decoy.toUint8Array()};});
}

async function snapshot(env,image) {
  const {callImage,outsider:x,buyers:[a],id}=env;
  const read=(...args)=>callImage(image,'governance',x,...args);
  return [await read('stats'),await read('get_neuron',id(a)),await read('history_page',1,0n,16),
    await read('neuron_account',id(a)), await callImage(image,'governance',a,'neuron_permissions',id(a)),
    await callImage(image,'swap',x,'sale'),...await Promise.all(roles.map(r=>callImage(image,r,x,'config')))];
}

export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {config:c,as,read,id,outsider:x,buyers:[a],call,sender}=env;
  await checkModules(env,ctx.baseline);
  await as(a,'add_neuron_permissions',id(a),0n,x,[4]);
  const sub=Uint8Array.from((await read('neuron_account',id(a))).some);
  if(c.index) await catchUp(env);
  const view=await walletIndex(env.pic,c).observe(c.governance,{bytes:sub});
  assert.equal(view.state,c.index?'synchronized':'unindexed');
  assert.equal(view.live,(await read('get_neuron',id(a))).some.stake);
  await env.advance(2n);
  for(const role of roles) {
    assert.deepEqual({...await call(role,sender,'set_dispatch_paused',true)},
      {paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved={env,sub,view,upgrade:env.pic.upgradeCanister.bind(env.pic),retained:await snapshot(env,ctx.baseline)};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,sub,view,retained,arg}=state;
  const {pic,config:c,sender,outsider:x,buyers:[a,b],id,callImage}=env;
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  await checkModules(env,current);
  for(const image of [baseline,current]) assert.deepEqual(await snapshot(env,image),retained);
  const call=(role,...args)=>callImage(current,role,x,...args);
  const directory=await call('root','list_sns_canisters');
  assert.equal(key(directory.ledger),key(c.token));
  for(const role of roles) {
    const pin=await call(role,'token_index');
    assert.deepEqual(pin,directory.index);
    if(c.index) assert.equal(key(pin.some),key(c.index));
    else assert.equal(pin,null);
  }
  const api=walletIndex(pic,c);
  if(c.index) {
    await state.upgrade({canisterId:c.index,sender,wasm:await indexModule(),
      arg:IDL.encode([IDL.Opt(IDL.Null)],[[]])});
    assert.ok(await api.bound());
  }
  assert.deepEqual(await api.observe(c.governance,{bytes:sub}),view);
  for(const role of roles) await callImage(current,role,sender,'set_dispatch_paused',false);
  const poll=await env.publish(b);
  await call('governance','vote_as_delegate',id(a),1n,poll,true);
  assert.equal((await env.proposal(poll)).yes>0n,true);
  return c.index?'V12 pin, ledger row and delegated vote survived three-role KEEP and index upgrade.':
    'V11 kept its unindexed directory, stake, history and delegated vote without adopting the supplied pin.';
}
