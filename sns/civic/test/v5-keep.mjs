// Upgrade the exact V5 issuer with a confirmed merge, a queued payout and a frozen ballot.
// Confirm the unmodified V5 client can still exit after interrupted payments on the new image.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs, launchArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {earnAndQueue,paid} from './merge.mjs';
import {parameters,at} from './sns-rewards.mjs';
import {UNIT,DAY} from './harness.mjs';
import {neuronTools} from '../examples/neurons.mjs';
import {key} from './launch.mjs';

const original='66978ce73e19764a7ad6e660e25a4f064c12012002a765bfa7520a1e2bcd5219';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    assert.equal(ctx.image.wasmSha256,original);
    assert.ok(ctx.image.wire.merge_maturity && !ctx.image.wire.recover_withdrawal);
    return constructorArgs(ctx,parameters);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image}=ctx;
  assert.ok(image.wire.recover_withdrawal && !image.wire.seed_neurons);
  const tuple=launchArgs(image,saved.env.config,parameters);
  saved.arg=image.constructor.encode(tuple);
  pic.upgradeCanister=async request=>{
    assert.equal(key(request.canisterId),key(canisterId));
    assert.equal(key(request.sender),key(sender));
    assert.deepEqual(request.upgradeModeOptions,{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]});
    assert.equal(createHash('sha256').update(request.wasm).digest('hex'),image.wasmSha256);
    assert.deepEqual(request.arg,saved.arg);
    return keepImage(pic,sender,canisterId,image,request.arg);
  };
  return tuple;
}

async function snapshot({env,poll},image) {
  const {config:c,buyers:[buyer],outsider,callImage,app,id,supply}=env;
  const read=(...args)=>callImage(image,'governance',buyer,...args);
  return {
    registry:await callImage(image,'root',outsider,'app_custody',app),
    sale:await callImage(image,'swap',outsider,'sale'),
    config:await read('config'), rates:await read('reward_parameters'),
    governance:key(c.governance), stats:await read('stats'),
    power:await read('ballots',poll,0n,128), member:await read('member',buyer),
    rewards:await read('reward_status'), free:await read('maturity',id(buyer)),
    merge:await read('maturity_merge',id(buyer)),exit:await read('neuron_exit',id(buyer)),
    supply:await supply(), payments:await read('payments',1n,16),
    reservations:await Promise.all([1,3].map(d=>read('history_capacity',d))),
  };
}

export async function seed(ctx) {
  saved=await earnAndQueue(ctx);
  const {config:c,pic,call,sender}=saved.env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  const {buyers:[a],maturity,as,id,read}=saved.env;
  const stake=(await read('member',a)).some.stake;
  const run=await as(a,'merge_maturity',id(a),50,(await maturity(a)).revision,stake);
  await paid(saved.env,run);
  await as(a,'start_dissolving');
  await saved.env.advance(2n);
  await pic.tick(6);
  for(const role of roles) {
    const gate=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved.before=await snapshot(saved,ctx.baseline);
  assert.equal(saved.before.free.some.pending.length,1);
  assert.equal(saved.before.registry.some.status,'Secured');
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,issued,queued,arg,before}=state;
  const {pic,sender,config:c,buyers:[a],as,read,id,callImage,supply,balance,maturity}=env;
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  for(const image of [baseline,current]) assert.deepEqual(await snapshot(state,image),before);
  const act=(...args)=>callImage(current,'governance',a,...args);
  const target=id(a);
  const receipt=(await act('maturity_merge',target)).some;
  assert.ok(receipt.block);
  assert.equal(await supply(),issued+receipt.amount);

  await at(pic,queued.due);
  assert.equal((await maturity(a)).latest.some.request,queued.request);
  assert.equal(await balance(c.token,a),queued.amount);
  await at(pic,before.member.some.unlock);
  const gross=before.member.some.stake;
  const vault=()=>balance(c.token,c.governance,receiptAccount);
  const receiptAccount=await read('staking_account',a);
  assert.equal(await vault(),gross);
  await pic.stopCanister({canisterId:c.token,sender});
  const execution=await as(a,'disburse_neuron',target,{some:5n*UNIT},0n,null);
  const {operation_id:op}=await paid(env,execution,'Blocked');
  await pic.startCanister({canisterId:c.token,sender});
  await env.advance(DAY);
  await assert.rejects(read('resume_payment',execution),/retry expired/);
  const tools=neuronTools({env,gov:act,wire:current.wire,actor:()=>a,members:env.buyers,
    member:async owner=>(await read('member',owner)).some,fmt:String,paid:run=>paid(env,run)});
  await assert.rejects(tools.action('recover_exit',[String(op+1n)]),/matching/);
  await tools.action('recover_exit',[String(op)]);
  await paid(env,execution,'Declined');
  assert.equal((await read('stake_exit',a)).some.failed,true);
  assert.equal((await read('member',a)).some.withdrawing,false);
  assert.equal(await vault(),gross);
  assert.equal(await balance(c.token,a),queued.amount);
  await assert.rejects(tools.action('recover_exit',[String(op)]),/matching/);
  // A new decision, with different terms and a new generation, via V5.
  await paid(env,await as(a,'disburse_neuron',target,null,1n,null));
  assert.equal(await vault(),0n);
  assert.equal(await balance(c.token,a),queued.amount+gross-c.token_fee);
  assert.equal(await supply(),issued+receipt.amount+queued.amount-c.token_fee);
  assert.deepEqual(await snapshot(state,current),await snapshot(state,baseline));
  await checkClosedHistories(env,baseline,[['governance',1],['governance',3]]);
  return 'V5 merge, payout and countdown survived KEEP. A missed partial withdrawal was released on V6. The V5 client completed a fresh full exit.';
}
