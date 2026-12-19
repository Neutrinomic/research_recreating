// Upgrade V6 after a multi-page release and a successful partial payout.
// Both original and current clients must see the same generations and receipts.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs, launchArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {paid} from './merge.mjs';
import {launch} from './sns-rewards.mjs';
import {UNIT,DAY} from './harness.mjs';
import {key,transferBatch} from './launch.mjs';

const original='8a1f717eea00d8983229663fe8ac822b5f12de1cd575e4b9db0a5b7123329bcc';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    assert.equal(ctx.image.wasmSha256,original);
    assert.ok(ctx.image.wire.merge_maturity && ctx.image.wire.recover_withdrawal);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image}=ctx;
  assert.ok(image.wire.recover_withdrawal && !image.wire.seed_neurons);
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

async function snapshot(env,image) {
  const {config:c,buyers:[buyer],outsider,callImage,app,id,supply,balance}=env;
  const read=(...args)=>callImage(image,'governance',buyer,...args);
  return {
    registry:await callImage(image,'root',outsider,'app_custody',app),
    sale:await callImage(image,'swap',outsider,'sale'),
    config:await read('config'), stats:await read('stats'),
    member:await read('member',buyer), exit:await read('neuron_exit',id(buyer)),
    supply:await supply(), payments:await read('payments',1n,16),
    vault:await balance(c.token,c.governance,await read('staking_account',buyer)),
    received:await balance(c.token,buyer),
    capacities:await Promise.all([1,3].map(d=>read('history_capacity',d))),
  };
}

async function interrupted(env,image,gen) {
  const {pic,sender,config:c,buyers:[a],id,as,read,callImage,advance}=env;
  await pic.stopCanister({canisterId:c.token,sender});
  const run=await as(a,'disburse_neuron',id(a),{some:5n*UNIT},gen,null);
  const {operation_id:op}=await paid(env,run,'Blocked');
  const payment=(await read('payment',op)).some;
  await pic.startCanister({canisterId:c.token,sender});
  await advance(DAY);
  await assert.rejects(read('resume_payment',run),/retry expired/);
  const check=()=>callImage(image,'governance',a,'recover_withdrawal',op,payment.created_at_time);
  return {op,run,check};
}

export async function seed(ctx) {
  const env=await launch(ctx,{count:4,archive:true});
  const {config:c,pic,call,sender,buyers:[a,b,d],read,as,advance,id}=env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  const stake=(await read('member',a)).some.stake;
  for(const buyer of [a,d]) await as(buyer,'start_dissolving');
  await advance(366n*DAY);
  await paid(env,await as(d,'disburse'));
  const missed=await interrupted(env,ctx.baseline,0n);
  for(let j=0;j<4;j++) {
    await transferBatch(pic,Array.from({length:36},(_,k)=>
      [c.token,d,b,[],1n+BigInt(36*j+k),c.token_fee]));
    await pic.tick(10);
  }
  assert.equal((await missed.check()).status,'Scanning');
  assert.equal((await missed.check()).status,'Released');
  await paid(env,missed.run,'Declined');
  const partial=await as(a,'disburse_neuron',id(a),{some:5n*UNIT},1n,null);
  const receipt=await paid(env,partial);
  assert.ok(receipt.block.some>0n);
  await advance(2n);
  await pic.tick(6);
  for(const role of roles) {
    const gate=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  const before=await snapshot(env,ctx.baseline);
  assert.equal(before.vault,stake-5n*UNIT);
  assert.equal(before.received,5n*UNIT-c.token_fee);
  assert.equal(before.registry.some.status,'Secured');
  saved={env,stake,before,missed,receipt};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,stake,arg,before,missed,receipt}=state;
  const {pic,sender,config:c,buyers:[a],as,read,id}=env;
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  for(const image of [baseline,current]) assert.deepEqual(await snapshot(env,image),before);
  await assert.rejects(missed.check(),/review/);
  assert.equal((await read('payment',missed.op)).some.failed,true);
  assert.equal((await read('payment',receipt.operation_id)).some.block.some,receipt.block.some);
  await assert.rejects(as(a,'disburse_neuron',id(a),null,1n,null),/stale/);
  const next=await interrupted(env,current,2n);
  assert.notEqual(missed.op,next.op);
  // V6's last payment and 144 prior transfers are inside the clock tolerance.
  const page=await next.check();
  assert.equal(page.status,'Scanning');
  assert.ok(page.next_end>0n);
  assert.equal((await read('payment',next.op)).some.failed,false);
  assert.equal((await next.check()).status,'Released');
  await paid(env,next.run,'Declined');
  await assert.rejects(next.check(),/review/);
  const final=await paid(env,await as(a,'disburse_neuron',id(a),null,3n,null));
  assert.notEqual(receipt.block.some,final.block.some);
  const after=await snapshot(env,current);
  assert.deepEqual(after,await snapshot(env,baseline));
  assert.equal(after.vault,0n);
  assert.equal(after.received,stake-2n*c.token_fee);
  assert.equal(after.member.some.stake,0n);
  assert.equal(after.supply,before.supply-c.token_fee);
  assert.ok(after.capacities.every(x=>x.some.reserved===0n));
  await checkClosedHistories(env,baseline,[['governance',1],['governance',3]]);
  return 'V6 archived scan and payout survived KEEP. Both clients agree. A second release and a full exit paid the original stake less two ledger fees.';
}
