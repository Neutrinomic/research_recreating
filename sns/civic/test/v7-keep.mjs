// Preserve the stored age of a V7 top-up. A new V8 top-up from the V7
// client uses elapsed age. Neither can change a frozen V7 ballot.
import {Principal} from '@icp-sdk/core/principal';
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
const person=i=>Principal.selfAuthenticating(new TextEncoder().encode('retained-age-'+i));
const now=async pic=>BigInt(Math.floor(await pic.getTime()/1000));

async function snapshot({env,old,fresh,poll},image) {
  const {config:c,buyers:[,p,expired],callImage,app,supply,balance}=env;
  const read=(...args)=>callImage(image,'governance',p,...args);
  const position=async who=>{
    const row=(await read('member',who)).some;
    return {row,power:await read('voting_power',row.id),
      vault:await balance(c.token,c.governance,await read('staking_account',who))};
  };
  return {
    registry:await callImage(image,'root',p,'app_custody',app),
    sale:await callImage(image,'swap',p,'sale'),
    config:await read('config'),stats:await read('stats'),
    old:await position(old),fresh:await position(fresh),expired:await position(expired),
    supply:await supply(),poll:await read('proposal',poll),votes:await read('ballots',poll,0n,128),
    capacities:await Promise.all([1,3].map(d=>read('history_capacity',d))),
  };
}

export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {config:c,pic,call,sender,buyers:[donor,p,expired],read,as,advance,transfer}=env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  await as(donor,'start_dissolving');
  await as(expired,'start_dissolving');
  await advance(YEAR+DAY);
  await paid(env,await as(donor,'disburse'));
  const old=person('old'),fresh=person('fresh');
  const begin=await now(pic);
  for(const who of [old,fresh]){
    const sub=await read('staking_account',who);
    await transfer(c.token,donor,c.governance,sub,10n*UNIT);
    await as(who,'claim',YEAR);
    await transfer(c.token,donor,c.governance,sub,10n*UNIT);
  }
  await advance(8n*YEAR);
  assert.equal(await now(pic),begin+8n*YEAR);
  await as(old,'top_up',10n*UNIT,10n*UNIT);
  assert.equal((await read('member',old)).some.since,begin+6n*YEAR);
  const poll=await as(p,'propose','Keep old voting power',{tag:'Motion',value:null});
  await read('continue_roll',poll,0n);
  await advance(2n);
  await pic.tick(6);
  for(const role of roles) {
    const gate=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved={env,old,fresh,poll};
  saved.before=await snapshot(saved,ctx.baseline);
  assert.equal(saved.before.poll.some.status,'Open');
  assert.equal(saved.before.fresh.vault,20n*UNIT);
  assert.equal(saved.before.fresh.row.stake,10n*UNIT);
  assert.equal(saved.before.expired.power,0n);
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,fresh,arg,before}=state;
  const {pic,sender,config:c,buyers:[,,expired],as,read,callImage,advance}=env;
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  for(const image of [baseline,current]) assert.deepEqual(await snapshot(state,image),before);
  const at=await now(pic);
  await as(fresh,'top_up',10n*UNIT,10n*UNIT);
  await assert.rejects(as(fresh,'top_up',10n*UNIT,10n*UNIT),/changed/);
  const n=before.expired.row;
  const set=yes=>callImage(current,'governance',expired,'increase_dissolve_delay',n.id,Number(YEAR),n.delay,n.unlock,n.since,yes);
  await assert.rejects(set(false),/relock/);
  await set(true);
  await assert.rejects(set(true),/review/);
  const after=await snapshot(state,current);
  assert.deepEqual(after,await snapshot(state,baseline));
  assert.deepEqual(after.old,before.old);
  assert.equal(after.fresh.row.stake,20n*UNIT);
  assert.equal(after.fresh.row.since,at-(at-before.fresh.row.since)/2n);
  assert.equal(after.fresh.power,2_812_500_000n);
  assert.equal(after.fresh.vault,after.fresh.row.stake);
  assert.equal(after.supply,before.supply);
  assert.equal(after.expired.row.since,at);
  assert.equal(after.expired.row.unlock,0n);
  assert.equal(after.expired.row.delay,YEAR);
  assert.ok(after.expired.power>0n);
  assert.deepEqual(after.votes,before.votes);
  await advance(12n*DAY);
  await pic.tick(30);
  assert.ok(['Adopted','Rejected'].includes((await read('proposal',state.poll)).some.status));
  await checkClosedHistories(env,baseline,[['governance',1],['governance',3]]);
  return 'V7 age and ballots retained. V7 client refreshed against elapsed age after KEEP. V8 client explicitly relocked and rejected a repeated instruction.';
}
