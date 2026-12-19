// Complement to sale-keep.mjs. A pre-existing deposit on an unopened
// installation should use the rules in effect when the sale first opens.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {args as constructorArgs, launchArgs, setup, UNIT} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {key, subaccount} from './launch.mjs';

const original = '08f87fd7557507d6d23137ff53eec679988c6e9ddf758e741d1a6fbb22f09acf';
const roles = ['governance','swap','root'];
const half = UNIT/2n;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let saved;

async function checkModules({pic, sender, config}, image) {
  for (const role of roles) {
    const canisterId = config[role];
    const reply = await pic.client.updateCall({
      canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId}, sender,
      method:'canister_status',
      payload:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]),
    });
    const [status] = IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply.body);
    assert.equal(key(status.module_hash[0]), image.wasmSha256, role);
  }
}

export async function args(ctx) {
  if (ctx.step===0) {
    assert.equal(ctx.image.wasmSha256,original);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image} = ctx;
  assert.notEqual(image.wasmSha256,original);
  assert.ok(!image.wire.seed_neurons);
  const tuple = launchArgs(image,saved.env.config);
  saved.arg = image.constructor.encode(tuple);
  // Preserve the SDK's exact call, arguments and KEEP mode for the
  // oversized image. Production code has no access to this test adapter.
  pic.upgradeCanister = async request=>{
    assert.equal(key(request.canisterId),key(canisterId));
    assert.equal(key(request.sender),key(sender));
    assert.deepEqual(request.upgradeModeOptions,{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]});
    assert.equal(hash(request.wasm),image.wasmSha256);
    assert.deepEqual(request.arg,saved.arg);
    return keepImage(pic,sender,canisterId,image,request.arg);
  };
  return tuple;
}

export async function seed(ctx) {
  const env = await setup(ctx,{count:3});
  const {config:c,sender,outsider,buyers:[owner],call,transfer,balance} = env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  await checkModules(env,ctx.baseline);
  const read = (...a)=>call('swap',outsider,...a);
  const sub = await read('deposit_subaccount',owner);
  assert.equal(key(sub),key(subaccount('swap',owner)));
  await transfer(c.icp,owner,c.swap,sub,half);
  assert.equal(await balance(c.icp,c.swap,sub),half);
  await assert.rejects(call('swap',owner,'confirm_bid'),/not open/);
  const pending = await read('sale');
  assert.equal(pending.phase,'Pending');
  assert.equal(pending.epoch,0n);
  assert.equal(pending.raised,0n);
  for (const role of roles) {
    const status = await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...status},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  saved = {env,pending};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,pending,arg} = state;
  const {pic, config:c, sender, outsider, buyers, balance, transfer, call, callImage} = env;
  for (const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  // KEEP cannot establish retroactive consent from a new constructor.
  for (const role of ['governance','swap','root']) {
    assert.equal(await callImage(current,role,sender,'custody_origins'),null);
  }
  assert.equal(await callImage(current,'root',sender,'app_custody',env.app),null);
  await assert.rejects(callImage(current,'root',outsider,'resume_return',env.app),/legacy app custody/);
  await checkModules(env,current);
  const swap = (...a)=>call('swap',outsider,...a);
  const gov = (...a)=>call('governance',outsider,...a);
  const [first, ...others] = buyers;
  const escrow = owner=>subaccount('swap',owner);
  const confirm = owner=>call('swap',owner,'confirm_bid');
  for (const image of [baseline,current]) {
    assert.deepEqual(await callImage(image,'swap',outsider,'sale'),pending);
  }
  assert.equal(await balance(c.icp,c.swap,escrow(first)),half);
  await swap('open_sale');
  assert.equal(await confirm(first),half);
  for (const owner of others) {
    await transfer(c.icp,owner,c.swap,escrow(owner),half);
    assert.equal(await confirm(owner),half);
  }
  const old = await swap('sale');
  assert.equal(old.phase,'Open');
  assert.equal(old.raised,3n*half);
  assert.equal(old.buyers,3n);
  const capacity = async ()=>(await swap('history_capacity',2)).some;
  const before = await capacity();
  await transfer(c.icp,first,c.swap,escrow(first),2n*UNIT);
  assert.equal(await confirm(first),5n*half,'a newly opened sale must credit the extra 2 ICP');
  assert.equal(await callImage(current,'swap',first,'confirm_bid'),5n*half);
  const credited = await swap('sale');
  assert.equal(credited.epoch,4n);
  assert.equal(credited.buyers,old.buyers);
  assert.equal(credited.raised,7n*half);
  assert.ok(old.raised<c.min_raise && credited.raised>=c.min_raise && credited.raised<c.cap);
  assert.deepEqual(await callImage(current,'swap',outsider,'sale'),credited);
  const after = await capacity();
  assert.equal(after.reserved,before.reserved);
  assert.equal(after.written,before.written+1n);
  const rows = await swap('buyers_page',0n,8);
  assert.deepEqual(rows.map(x=>key(x.owner)),buyers.map(key));
  assert.deepEqual(rows.map(x=>x.accepted),[5n*half,half,half]);
  await pic.setTime(Number(c.closes)*1000);
  await pic.tick(80);
  const closed = await swap('sale');
  assert.equal(closed.phase,'Committed');
  assert.equal(closed.epoch,5n);
  await assert.rejects(confirm(first),/not open/);
  for(let i=0;i<5 && (await swap('sale')).phase!=='Live';i++) {
    await env.advance(61n);
    await pic.tick(80);
  }
  const live = await swap('sale');
  assert.equal(live.phase,'Live');
  assert.equal(live.epoch,6n);
  assert.equal(live.raised,credited.raised);
  assert.equal(live.settled,3n);
  const net = credited.raised-3n*c.icp_fee;
  const stats = await gov('stats');
  assert.equal(stats.live,true);
  assert.equal(stats.icp_treasury,net);
  assert.equal(await balance(c.icp,c.governance),net);
  for (const [i,owner] of buyers.entries()) {
    const row = await swap('buyer',owner);
    assert.equal(row.accepted,rows[i].accepted);
    assert.equal(row.swept,true);
    assert.equal(await balance(c.icp,c.swap,escrow(owner)),0n);
    assert.equal(row.stake,c.pool*row.accepted/credited.raised-c.token_fee);
    assert.equal((await gov('member',owner)).some.stake,row.stake);
    assert.equal(await balance(c.token,c.governance,await gov('staking_account',owner)),row.stake);
    await assert.rejects(call('swap',owner,'refund'),/above fee|empty/);
  }
  await checkClosedHistories(env,baseline,[['swap',2],['swap',3]]);
  assert.deepEqual(await callImage(current,'swap',outsider,'sale'),live);
  console.log('Pending sale verified '+JSON.stringify({
    baseline:baseline.wasmSha256,candidate:current.wasmSha256,
    epochs:[pending,credited,closed,live].map(x=>String(x.epoch)),
    buyers:buyers.length,original:String(old.raised),credited:String(credited.raised),proceeds:String(net),
  }));
  return 'The original escrow persisted. Opening after KEEP enabled increasing bids, with one new record, no new rank and 3.5 ICP collected less three fees.';
}
