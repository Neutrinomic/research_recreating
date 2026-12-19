import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs, launchArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {launch} from './sns-rewards.mjs';
import {UNIT,DAY} from './harness.mjs';
import {key} from './launch.mjs';

const original='819701456f78f63d84dff7e58f5883b0486c86c78d54070617f2d21e22ad7481';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    if(!ctx.image.wire.get_metadata)assert.equal(ctx.image.wasmSha256,original);
    assert.ok(ctx.image.wire.increase_dissolve_delay && ctx.image.wire.recover_withdrawal);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image}=ctx;
  assert.ok(image.wire.get_metadata && !image.wire.seed_neurons);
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
import {asPatch,commitment,verifyReview} from '../examples/metadata.mjs';
import {logo} from './metadata.mjs';

async function snapshot(env,image,modern){
  const {config:c,callImage,outsider,app,supply,buyers}=env;
  const read=(...args)=>callImage(image,'governance',outsider,...args);
  const data={
    registry:await callImage(image,'root',outsider,'app_custody',app),
    sale:await callImage(image,'swap',outsider,'sale'),
    config:await read('config'),stats:await read('stats'),
    supply:await supply(),members:await read('neurons',0n,128),
    first:await read('proposal',1n),votes:await read('ballots',1n,0n,128),
    list:await read('proposals',0n,128),
    capacities:await Promise.all([1,3].map(d=>read('history_capacity',d))),
    weights:await Promise.all(buyers.map(b=>read('voting_power',env.id(b))))
  };
  if(modern){
    data.current=await read('get_metadata');
    data.all=await read('decisions',0n,128);
    data.patch=await read('metadata_patch',2n);
    data.ballots=await read('ballots',2n,0n,128);
  }
  return data;
}

export async function seed(ctx){
  const env=await launch(ctx,{count:4});
  const {as,read,id,buyers:[a,b,c],config,pic,call,sender}=env;
  const modern=Boolean(ctx.baseline.wire.get_metadata);
  const first=await as(a,'propose','Keep a fee vote',{tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}});
  assert.equal(first,1n);
  await read('continue_roll',first,0n);
  await as(b,'vote',first,true);
  const patch=asPatch(0n,{name:'Civic Garden',logo:logo(255984)});
  if(modern) {
    const n=await as(c,'propose_metadata',id(c),'Before upgrade',patch);
    assert.equal(n,2n);
    await read('continue_roll',n,0n);
    await as(a,'vote_metadata',n,id(a),commitment(n,patch),true);
  }
  await pic.tick(6);
  for(const role of roles) {
    const gate=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved={env,modern,patch,before:await snapshot(env,ctx.baseline,modern)};
  assert.equal(saved.before.first.some.status,'Open');
  return saved;
}

export async function verify({state,current,baseline}){
  const {env,modern,patch,before,arg}=state;
  const {pic,sender,config,buyers:[a,b,c,d],as,read,callImage,advance,id,outsider}=env;
  for(const role of ['swap','root'])await keepImage(pic,sender,config[role],current,arg);
  const now=(who,...args)=>callImage(current,'governance',who,...args);
  const query=(...args)=>now(outsider,...args);
  for(const image of [baseline,current])assert.deepEqual(await snapshot(env,image,modern),before);
  assert.equal((await query('get_metadata')).revision,0n);
  if(!modern){
    assert.equal(await now(c,'propose_metadata',id(c),'After upgrade',patch),2n);
    await read('continue_roll',2n,0n);
    await now(a,'vote_metadata',2n,id(a),commitment(2n,patch),true);
  }
  const decision=(await query('decision',2n)).some;
  const digest=verifyReview(2n,decision,(await query('metadata_patch',2n)).some);
  assert.deepEqual(digest,commitment(2n,patch));
  await assert.rejects(as(b,'vote',2n,true),/digest/);
  const motion=await as(d,'propose','Classic motion after KEEP',{tag:'Motion',value:null});
  await read('continue_roll',motion,0n);
  assert.deepEqual((await read('proposals',0n,128)).map(row=>row.id),[1n,3n]);
  assert.deepEqual((await read('proposals',1n,1)).map(row=>row.id),[3n]);
  assert.equal(await read('proposal',2n),null);
  assert.deepEqual((await query('decisions',0n,128)).map(row=>row.id),[1n,2n,3n]);
  await as(c,'vote',1n,true);
  await advance(6n*DAY);
  for(const n of [1n,2n,3n])await read('finalize',n);
  await advance(DAY);
  await read('execute_fee',1n);
  await query('execute_metadata',2n,digest);
  const after=await query('get_metadata');
  assert.equal(after.revision,1n);
  assert.equal(after.name.some,'Civic Garden');
  assert.equal(after.logo.some,patch.logo.some);
  assert.equal((await read('stats')).fee,2n*UNIT);
  assert.equal((await read('proposal',1n)).some.status,'Executed');
  assert.equal((await query('decision',2n)).some.status,'Executed');
  assert.equal((await read('history_capacity',1)).some.reserved,0n);
  assert.equal((await read('history_capacity',3)).some.written,0n);
  await checkClosedHistories(env,baseline,[['governance',1]]);
  await checkClosedHistories(env,current,[['governance',1]]);
  return modern?'Open profile, maximum logo and fee ballot survived KEEP.':'V8 ballot preserved. Both clients read and wrote the mixed history.';
}
