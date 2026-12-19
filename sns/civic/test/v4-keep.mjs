// Upgrade the exact V4 issuer with a queued payout and a frozen ballot.
// Confirm the unmodified V4 client can still redeem the original request.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs, launchArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {earnAndQueue,paid} from './merge.mjs';
import {parameters,at,checkMints,logPage} from './sns-rewards.mjs';
import {key} from './launch.mjs';

const original='0a4c3422f078944c0098f40d6dc3e14bdbf7829fbac4363f604025cb24575766';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    assert.equal(ctx.image.wasmSha256,original);
    assert.ok(!ctx.image.wire.merge_maturity);
    return constructorArgs(ctx,parameters);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image}=ctx;
  assert.ok(image.wire.merge_maturity && !image.wire.seed_neurons);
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
    supply:await supply(), payments:await read('payments',1n,16),
    reservations:await Promise.all([1,3].map(d=>read('history_capacity',d))),
  };
}

export async function seed(ctx) {
  saved=await earnAndQueue(ctx);
  const {config:c,pic,call,sender}=saved.env;
  assert.equal(key(c.governance),key(ctx.canisterId));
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
  assert.equal(await act('maturity_merge',target),null);
  const first=(await logPage(env)).log_length;
  const {free,revision}=await maturity(a);
  const {stake}=before.member.some;
  const sub=await read('staking_account',a);
  const run=await act('merge_maturity',target,100,revision,stake);
  assert.equal((await paid(env,run)).block.some,first);
  const merged=(await act('maturity_merge',target)).some;
  assert.equal(merged.new_stake_e8s.some,stake+free);
  assert.equal(await balance(c.token,c.governance,sub),stake+free);
  assert.equal((await read('member',a)).some.stake,stake+free);
  assert.equal((await maturity(a)).free,0n);
  assert.deepEqual((await maturity(a)).pending,[queued]);
  assert.equal(await supply(),issued+free);
  await assert.rejects(as(a,'finalize_maturity',target),/not due/);
  await at(pic,queued.due);
  const final=await maturity(a);
  assert.equal(final.latest.some.request,queued.request);
  assert.equal(final.pending.length,0);
  assert.equal(await balance(c.token,a),queued.amount);
  assert.equal(await supply(),issued+free+queued.amount);
  assert.deepEqual((await act('maturity_merge',target)).some,merged);
  await checkMints(env,first,[{amount:free,to:c.governance,sub,due:merged.reserved_at},queued]);
  assert.deepEqual(await snapshot(state,current),await snapshot(state,baseline));
  await checkClosedHistories(env,baseline,[['governance',1],['governance',3]]);
  return 'V4 ballots, issuance terms, custody and queued payout survived KEEP. Both clients verified the merge and the original delayed mint.';
}
