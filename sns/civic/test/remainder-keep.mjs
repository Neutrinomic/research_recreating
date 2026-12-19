// Upgrade after submission but before publication. A relocked remainder
// gains no power on that V7 motion. A fresh motion must include it.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs, launchArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {paid} from './merge.mjs';
import {launch} from './sns-rewards.mjs';
import {UNIT,DAY} from './harness.mjs';
import {key} from './launch.mjs';

const original='39cda0c34848cd3f9359ab9b8b5ea6c60289016024280f544278f640e8bf9e88';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    assert.equal(ctx.image.wasmSha256,original);
    assert.ok(!ctx.image.wire.increase_dissolve_delay && ctx.image.wire.recover_withdrawal);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image}=ctx;
  assert.ok(image.wire.increase_dissolve_delay && !image.wire.seed_neurons);
  const tuple=launchArgs(image,saved.env.config);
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

const YEAR=365n*DAY+DAY/4n;
const motion={tag:'Motion',value:null};

export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {config:c,pic,call,sender,buyers:[a,b],id,read,as,advance}=env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  await as(a,'start_dissolving');
  await advance(YEAR+DAY);
  const gross=(await read('get_neuron',id(a))).some.stake-5n*UNIT;
  await paid(env,await as(a,'disburse_neuron',id(a),{some:gross},0n,null));
  const target=BigInt(Math.floor(await pic.getTime()/1000))+YEAR;
  await as(a,'set_dissolve_timestamp',id(a),target);
  assert.equal(await read('voting_power',id(a)),0n);
  const p=await as(b,'propose','Submitted on old code',motion);
  const before=await read('proposal',p);
  assert.equal(before.some.status,'Building');
  for(const role of roles) {
    const gate=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  assert.deepEqual(await read('proposal',p),before);
  saved={env,p,before};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,p,arg,before}=state;
  const {pic,sender,config:c,buyers:[a,,d],as,read,id,callImage,advance,proposal}=env;
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  const now=(...args)=>callImage(current,'governance',a,...args);
  assert.deepEqual(await now('proposal',p),before);
  assert.deepEqual(await read('proposal',p),before);
  const weight=await now('motion_voting_power',id(a));
  assert.equal(weight,562500000n);
  assert.equal(await read('voting_power',id(a)),0n);
  const old=await read('continue_roll',p,0n);
  assert.equal(old,4n);
  assert.equal((await read('ballots',p,id(a)-1n,1)).length,0);
  await assert.rejects(as(a,'vote',p,true),/ineligible/);
  const fresh=await as(d,'propose','New motion from old client',motion);
  assert.equal((await proposal(fresh)).status,'Building');
  assert.equal((await read('proposals',p,1))[0].status,'Building');
  // Force the Council to save the first preimage before the scan arrives.
  await as(a,'start_dissolving');
  assert.equal(await read('continue_roll',fresh,0n),4n);
  assert.equal((await read('ballots',fresh,id(a)-1n,1))[0].power,weight);
  await as(a,'vote',fresh,true);
  await assert.rejects(now('vote',fresh,false),/already voted/);
  await advance(12n*DAY);
  await pic.tick(40);
  for(const q of [p,fresh])await read('finalize',q);
  await checkClosedHistories(env,baseline,[['governance',1],['governance',3]]);
  return 'V7 builder retained its threshold. The next motion accepted a vote from the old client using frozen power.';
}
