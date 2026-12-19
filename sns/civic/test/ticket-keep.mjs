// Retain the roster, existing credits, escrow owner and pending ticket records.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {args as constructorArgs, launchArgs, setup, UNIT} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories, verifier} from './cert/history.mjs';
import {source} from './tickets.mjs';
import {key, subaccount,reachManualClose} from './launch.mjs';

const original = '415bfc3397327d237aaad9a7394dd9accd597f4dd24e1627b557412fd986429b';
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

// Reads from each image use its actual generated codec. Compare the sale,
// roster, balances, history quota and authenticated Rechain tip across KEEP.
async function snapshot(env, image) {
  const {config:c, buyers:[owner], balance, callImage, outsider} = env;
  const read = (...a)=>callImage(image,'swap',outsider,...a);
  const sub = await read('deposit_subaccount',owner);
  assert.equal(key(sub),key(subaccount('swap',owner)));
  const capacity = (await read('history_capacity',2)).some;
  const page = await read('history_page',2,0n,16);
  assert.equal(page.log_length,capacity.written);
  assert.equal(BigInt(page.blocks.length),capacity.written);
  const proof = (await read('certified_tip',2)).some;
  const check = await verifier(env,image);
  const tip = key(await check(page.blocks.map(row=>row.block),proof));
  return {
    config:await read('config'), sale:await read('sale'), rows:await read('buyers_page',0n,16),
    buyer:await read('buyer',owner), wallet:await balance(c.icp,owner),
    escrow:await balance(c.icp,c.swap,sub), capacity, tip,
  };
}

export async function args(ctx) {
  if (ctx.step===0) {
    if (!ctx.image.wire.new_sale_ticket) assert.equal(ctx.image.wasmSha256,original);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image} = ctx;
  assert.ok(image.wire.new_sale_ticket);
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
  const env=await setup(ctx,{count:3});
  const {config:c,sender,outsider,buyers:[a,b],call,transfer}=env;
  const modern=Boolean(ctx.baseline.wire.new_sale_ticket);
  await checkModules(env,ctx.baseline);
  await call('swap',outsider,'open_sale');
  await transfer(c.icp,a,c.swap,subaccount('swap',a),half);
  assert.equal(await call('swap',a,'confirm_bid'),half);
  await transfer(c.icp,a,c.swap,subaccount('swap',a),half);
  await transfer(c.icp,b,c.swap,subaccount('swap',b),UNIT);
  let outstanding;
  if(modern){
    outstanding=await call('swap',a,'new_sale_ticket',UNIT,{some:source});
    const old=await call('swap',b,'new_sale_ticket',UNIT,null);
    assert.deepEqual((await call('swap',b,'notify_payment_failure',old.ticket_id)).some,old);
  }
  // Let the scheduled Rechain certification publish the committed suffix.
  await env.advance(2n);
  for(const role of roles){
    const status=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...status},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  const retained=await snapshot(env,ctx.baseline);
  assert.equal(retained.sale.epoch,4n);
  assert.equal(retained.sale.raised,half);
  assert.equal(retained.capacity.reserved,modern?6n:5n);
  assert.equal(retained.escrow,UNIT);
  saved={env,retained,modern,outstanding};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,retained,modern,outstanding,arg}=state;
  const {pic,config:c,sender,outsider,buyers:[a,b],balance,transfer,call,callImage}=env;
  for(const role of ['swap','root'])await keepImage(pic,sender,c[role],current,arg);
  await checkModules(env,current);
  const act=(who,...args)=>callImage(current,'swap',who,...args);
  const admin=(...args)=>act(outsider,...args);
  for(const image of [baseline,current])assert.deepEqual(await snapshot(env,image),retained);
  let t=await act(a,'get_open_ticket');
  if(modern){
    assert.deepEqual(t.some,outstanding);
    assert.equal(await act(b,'get_open_ticket'),null);
  }else{
    assert.equal(t,null);
    t={some:await act(a,'new_sale_ticket',UNIT,{some:source})};
  }
  assert.equal(t.some.ticket_id,0n);
  assert.equal((await act(a,'bid_quote')).shortfall,half);
  await assert.rejects(call('swap',a,'confirm_bid'),/below the current ticket/);
  const next=await act(b,'new_sale_ticket',UNIT,null);
  assert.equal(next.ticket_id,modern?2n:1n);
  await assert.rejects(act(b,'notify_payment_failure',0n),/changed/);
  await transfer(c.icp,a,c.swap,subaccount('swap',a),half);
  assert.equal(await call('swap',a,'confirm_bid'),3n*half);
  assert.equal(await act(a,'get_open_ticket'),null);
  assert.equal(await act(b,'confirm_ticket',next.ticket_id),UNIT);
  assert.equal((await admin('sale')).buyers,2n);
  await env.advance(2n);
  assert.deepEqual(await snapshot(env,baseline),await snapshot(env,current));
  await reachManualClose(pic,c,admin);
  assert.equal(await admin('close_sale'),'Aborted');
  for(const [owner,gross] of [[a,3n*half],[b,UNIT]]) {
    const before=await balance(c.icp,owner);
    const run=await call('swap',owner,'refund');
    await pic.tick(40);
    assert.equal((await admin('payment_status',run)).some.status,'Confirmed');
    assert.equal(await balance(c.icp,owner),before+gross-c.icp_fee);
    assert.equal(await balance(c.icp,c.swap,subaccount('swap',owner)),0n);
  }
  await env.advance(2n);
  for(const image of [baseline,current]) {
    const view={...env,call:(...args)=>callImage(image,...args)};
    await checkClosedHistories(view,image,[['swap',2],['swap',3]]);
  }
  return modern?'Open ticket, cancelled ID, participation and both refunds survived KEEP.':
    'V9 sale and mixed client history preserved. Two credits and two refunds completed.';
}
