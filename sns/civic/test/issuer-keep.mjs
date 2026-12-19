// The released V2 issuer has already launched, received control of an app
// and booked a mint. V3 must honor the order without inventing app origins.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {args as constructorArgs, launchArgs, setup, DAY} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {readNat} from './ledgers.mjs';
import {checkClosedHistories} from './cert/history.mjs';

const original = '74c4e7111cbfdbfeb7bbd1a02c9f6d73f24b4defbaf77a733c633e9127d087cc';
const roles = ['governance','swap','root'];
const rewards = {
  round_duration_seconds:DAY, reward_rate_transition_duration_seconds:0n,
  initial_reward_rate_basis_points:500n, final_reward_rate_basis_points:500n,
};
const sub = new Uint8Array(32).fill(0x71);
const hash = bytes => createHash('sha256').update(bytes).digest();
let saved;

async function modules({pic,sender,config:c,app,wasm,status,counter},image,controller) {
  for (const role of roles) {
    const canisterId = c[role];
    const reply = await pic.client.updateCall({
      canisterId:Principal.managementCanister(),effectivePrincipal:{canisterId},sender,
      method:'canister_status',
      payload:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]),
    });
    const [info] = IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply.body);
    assert.equal(key(info.module_hash[0]),image.wasmSha256,role);
    assert.deepEqual((await pic.getControllers(canisterId)).map(key),[key(sender)]);
  }
  assert.deepEqual((await pic.getControllers(app)).map(key),[key(controller)]);
  assert.equal(key(await status()),key(hash(wasm)));
  assert.equal(await counter(),7);
}

export async function args(ctx) {
  const {image,pic,sender,canisterId} = ctx;
  if (ctx.step===0) {
    assert.equal(image.wasmSha256,original);
    assert.ok(!image.wire.custody_origins);
    return constructorArgs(ctx,rewards);
  }
  assert.equal(ctx.step,1);
  assert.notEqual(image.wasmSha256,original);
  assert.ok(image.wire.custody_origins && !image.wire.seed_neurons);
  // A fresh launch could accept these terms. No original controller ever
  // appointed this outsider, and V2 has already fixed its reward rate.
  const {config,app,wasm,outsider} = saved.env;
  const offered = {...rewards,initial_reward_rate_basis_points:900n,final_reward_rate_basis_points:900n};
  const origins = [{app,wasm_hash:hash(wasm),controllers:[outsider]}];
  const tuple = launchArgs(image,config,offered,origins);
  assert.deepEqual(tuple[0].origins[0].controllers,[outsider.toUint8Array()]);
  const arg = image.constructor.encode(tuple);
  assert.notDeepEqual(arg,image.constructor.encode(launchArgs(image,config,rewards,origins)));
  assert.notDeepEqual(arg,image.constructor.encode(launchArgs(image,config,offered)));
  saved.arg = arg;
  pic.upgradeCanister = async request=>{
    assert.equal(key(request.canisterId),key(canisterId));
    assert.equal(key(request.sender),key(sender));
    assert.deepEqual(request.upgradeModeOptions,{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]});
    assert.equal(key(hash(request.wasm)),image.wasmSha256);
    assert.deepEqual(request.arg,arg);
    return keepImage(pic,sender,canisterId,image,request.arg);
  };
  return tuple;
}

async function at(pic,time) {
  assert.ok(BigInt(Math.floor(await pic.getTime()/1000))<=time);
  await pic.setTime(Number(time)*1000);
  await pic.tick(40);
  assert.equal(BigInt(Math.floor(await pic.getTime()/1000)),time);
}

async function settle(read,round) {
  for (let i=0;i<16;i++) {
    const state = await read('settle_rewards');
    if (state.round===round && state.phase==='Idle') return state;
  }
  assert.fail('reward event stalled before round '+round);
}

async function snapshot({env,seat,poll,ids},image) {
  const {pic,config:c,buyers:[owner],outsider,callImage,balance} = env;
  const read = (...a)=>callImage(image,'governance',outsider,...a);
  const swap = (...a)=>callImage(image,'swap',outsider,...a);
  const wallet = (who,account)=>balance(c.token,who,account);
  const stake = await read('staking_account',owner);
  return {
    settings:await Promise.all(roles.map(role=>callImage(image,role,outsider,'config'))),
    rates:await Promise.all(roles.map(role=>callImage(image,role,outsider,'reward_parameters'))),
    sale:await swap('sale'), settlements:await Promise.all(ids.map(id=>swap('settlement_status',id))),
    stats:await read('stats'), ballots:await read('ballots',poll,0n,128),
    event:await read('reward_status'), member:await read('member',owner),
    maturity:(await callImage(image,'governance',owner,'maturity',seat)).some,
    capacity:await Promise.all([1,3].map(id=>read('history_capacity',id))),
    root:await callImage(image,'root',outsider,'history_capacity',5),
    payments:await read('payments',1n,16), supply:await readNat(pic,c.token,'icrc1_total_supply'),
    balances:[await wallet(c.governance),await wallet(c.governance,stake),
              await wallet(owner),await wallet(outsider),await wallet(outsider,sub)],
  };
}

export async function seed(ctx) {
  const env = await setup(ctx,{count:4,rewards});
  const {pic,config:c,buyers,sender,outsider,call,transfer,handover} = env;
  const [owner,b,d] = buyers;
  const swap = (...a)=>call('swap',outsider,...a);
  const as = (who,...a)=>call('governance',who,...a);
  const read = (...a)=>as(outsider,...a);
  assert.equal(key(c.governance),key(ctx.canisterId));
  await modules(env,ctx.baseline,sender);
  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),c.max_bid);
    assert.equal(await call('swap',buyer,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const ids = [];
  for (const buyer of buyers) ids.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers,ids);
  await swap('launch');
  await handover();
  await modules(env,ctx.baseline,c.root);

  const seat = (await read('member',owner)).some.id;
  const poll = await as(owner,'propose','Earn on the released issuer',{tag:'Motion',value:null});
  assert.equal(await read('continue_roll',poll,0n),4n);
  for (const who of [b,d]) await as(who,'vote',poll,true);
  const decision = (await read('proposal',poll)).some;
  assert.equal(decision.status,'Adopted');
  await at(pic,decision.deadline);
  const event = await settle(read,4n);
  const supply = c.pool+c.reserve-4n*c.token_fee;
  // Three equal ballots, four daily rounds, 5% per 365.25 days.
  const earned = supply*500n*4n*4n/(10_000n*1461n*3n);
  assert.equal(event.total_distributed,3n*earned);
  const prior = (await as(owner,'maturity',seat)).some;
  assert.equal(prior.free,earned);
  const to = {some:{owner:outsider,subaccount:{some:sub}}};
  const request = await as(owner,'disburse_maturity',seat,100,prior.revision,to);
  const due = decision.deadline+7n*DAY;
  await env.advance(2n);
  await pic.tick(6);
  for (const role of roles) {
    const gate = await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved = {env,seat,poll,ids,request,due,earned};
  const before = await snapshot(saved,ctx.baseline);
  assert.equal(before.supply,supply);
  assert.deepEqual(before.balances,[c.reserve,c.pool/4n-c.token_fee,0n,0n,0n]);
  for (const rate of before.rates) assert.deepEqual({...rate},rewards);
  assert.equal(before.maturity.free,0n);
  assert.deepEqual(before.maturity.pending.map(q=>[q.request,q.amount,q.due,key(q.to),key(q.sub),q.execution]),
    [[request,earned,due,key(outsider),key(sub),null]]);
  assert.deepEqual(before.payments,[]);
  saved.before = before;
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,seat,request,due,earned,before,arg} = state;
  const {pic,config:c,buyers:[owner,b,d],sender,outsider,call,callImage,app} = env;
  for (const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  await modules(env,current,c.root);
  for (const role of roles) assert.equal(await callImage(current,role,sender,'custody_origins'),null);
  const root = (...a)=>callImage(current,'root',outsider,...a);
  assert.equal(await root('app_custody',app),null);
  await assert.rejects(root('resume_return',app),/legacy app custody/);
  await assert.rejects(root('prepare_app',app),/legacy app custody/);
  for (const image of [baseline,current]) assert.deepEqual(await snapshot(state,image),before);

  // The V2 client can still submit a proposal. Both clients vote and V3
  // settles the next event at the original rate before the first mint.
  const old = (who,...a)=>call('governance',who,...a);
  const now = (who,...a)=>callImage(current,'governance',who,...a);
  const read = (...a)=>now(outsider,...a);
  const poll = await old(owner,'propose','Participate after KEEP',{tag:'Motion',value:null});
  assert.equal(await read('continue_roll',poll,0n),4n);
  await old(b,'vote',poll,true);
  await now(d,'vote',poll,true);
  const decision = (await read('proposal',poll)).some;
  assert.equal(decision.status,'Adopted');
  await at(pic,decision.deadline);
  const event = await settle(read,8n);
  assert.equal(event.last_proposals,1n);
  assert.equal(event.total_distributed,6n*earned);
  await at(pic,due-1n);
  await assert.rejects(read('finalize_maturity',seat),/not due/);
  const waiting = await snapshot(state,baseline);
  assert.deepEqual(waiting.maturity.pending,before.maturity.pending);
  assert.equal(waiting.maturity.free,earned);
  assert.equal(waiting.supply,before.supply);
  assert.deepEqual(waiting.balances,before.balances);

  // Give the resumed timer an additional turn to detect a duplicate mint.
  await at(pic,due+61n);
  await at(pic,due+122n);
  await assert.rejects(old(owner,'finalize_maturity',seat),/no pending/);
  const after = await snapshot(state,current);
  assert.deepEqual(await snapshot(state,baseline),after);
  assert.deepEqual(after.maturity.pending,[]);
  assert.equal(after.maturity.free,earned);
  const receipt = after.maturity.latest.some;
  assert.equal(receipt.request,request);
  assert.equal(after.payments.length,1);
  const [p] = after.payments;
  assert.equal(p.id,receipt.operation_id);
  assert.equal(p.block.some,receipt.block);
  assert.equal(p.attempts,1);
  assert.ok(p.created_at_time>=due*1_000_000_000n);
  assert.equal(key(p.ledger),key(c.token));
  assert.equal(key(p.sender),key(c.governance));
  assert.equal(key(p.from),key(new Uint8Array(32).fill(0x52)));
  assert.deepEqual([p.gross,p.fee,key(p.to),key(p.sub)],[earned,0n,key(outsider),key(sub)]);
  assert.equal(await read('reconcile_payment',p.id,receipt.block),receipt.block);
  assert.deepEqual(after.balances,[...before.balances.slice(0,4),earned]);
  assert.equal(after.supply,before.supply+earned);
  assert.deepEqual(after.root,before.root);
  assert.equal(await root('app_custody',app),null);
  await modules(env,current,c.root);
  await checkClosedHistories(env,current,[['governance',1],['governance',3],['swap',2],['swap',3]]);
  console.log('V2 issuer KEEP verified',JSON.stringify({original,candidate:current.wasmSha256,
    mint:String(earned),block:String(receipt.block),controller:c.root.toText()}));
  return 'The V2 issuer retained its 5% rate and actual app controller without adding custody records. Both clients voted. One seven-day maturity payout matched its original account and CIV receipt.';
}
