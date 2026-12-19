// A confirmed bid in a retained V2 sale stays fixed. A later deposit still
// belongs to its owner, even if the new installation accepts growing bids.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {args as constructorArgs, launchArgs, setup, UNIT} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories, verifier} from './cert/history.mjs';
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
  const {config:c, sender, outsider, buyers:[owner], call, transfer} = env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  await checkModules(env,ctx.baseline);
  await call('swap',outsider,'open_sale');
  await transfer(c.icp,owner,c.swap,subaccount('swap',owner),half);
  assert.equal(await call('swap',owner,'confirm_bid'),half);
  await env.advance(2n);
  for (const role of roles) {
    const status = await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...status},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  const retained = await snapshot(env,ctx.baseline);
  assert.equal(retained.sale.phase,'Open');
  assert.equal(retained.sale.epoch,1n);
  assert.equal(retained.sale.buyers,1n);
  assert.equal(retained.sale.raised,half);
  assert.deepEqual(retained.rows,[retained.buyer]);
  assert.equal(retained.buyer.accepted,half);
  assert.equal(retained.escrow,half);
  assert.equal(retained.capacity.reserved,5n);
  saved = {env,retained};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,retained,arg} = state;
  const {pic, config:c, sender, outsider, buyers, balance, transfer, call, callImage} = env;
  // The SDK already upgraded governance. Replace both original peers with
  // the same candidate, then verify all three actual installed hashes.
  for (const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  // KEEP cannot establish retroactive consent from a new constructor.
  for (const role of ['governance','swap','root']) {
    assert.equal(await callImage(current,role,sender,'custody_origins'),null);
  }
  assert.equal(await callImage(current,'root',sender,'app_custody',env.app),null);
  await assert.rejects(callImage(current,'root',outsider,'resume_return',env.app),/legacy app custody/);
  await checkModules(env,current);
  const swap = (...a)=>call('swap',outsider,...a);
  const first = buyers[0];
  if (current.wire.new_sale_ticket) {
    await assert.rejects(callImage(current,'swap',first,'new_sale_ticket',half,null),/retained sale/);
  }
  const held = owner=>balance(c.icp,c.swap,subaccount('swap',owner));
  for (const image of [baseline,current]) assert.deepEqual(await snapshot(env,image),retained);
  await transfer(c.icp,first,c.swap,subaccount('swap',first),2n*UNIT);
  assert.equal(await held(first),5n*half);
  for (const image of [baseline,current]) {
    assert.equal(await callImage(image,'swap',first,'confirm_bid'),half);
    assert.deepEqual(await snapshot(env,image),{
      ...retained,wallet:retained.wallet-2n*UNIT-c.icp_fee,escrow:5n*half,
    });
  }
  // With two new participants the deposited total clears the goal. The
  // original accepted total does not. A changed rule would commit the sale.
  for (const owner of buyers.slice(1)) {
    await transfer(c.icp,owner,c.swap,subaccount('swap',owner),half);
    assert.equal(await call('swap',owner,'confirm_bid'),half);
  }
  const open = await swap('sale');
  assert.equal(open.buyers,c.min_buyers);
  assert.equal(open.raised,3n*half);
  assert.equal(c.min_raise,3n*UNIT);
  const deposits = await Promise.all(buyers.map(held));
  assert.deepEqual(deposits,[5n*half,half,half]);
  const total = deposits.reduce((i,x)=>i+x,0n);
  assert.ok(open.raised<c.min_raise && total>=c.min_raise && total<c.cap && deposits[0]<=c.max_bid);
  const wallets = await Promise.all(buyers.map(owner=>balance(c.icp,owner)));
  await pic.setTime(Number(c.closes)*1000);
  await pic.tick(80);
  const closed = await swap('sale');
  assert.equal(closed.phase,'Aborted');
  assert.equal(closed.epoch,2n);
  assert.equal(closed.raised,open.raised);
  assert.equal(closed.settled,0n);
  assert.equal((await call('governance',outsider,'stats')).live,false);
  assert.equal(await balance(c.icp,c.governance),0n);
  assert.equal(await balance(c.token,c.swap),c.pool);
  const blocks = new Set();
  for (const [i,owner] of buyers.entries()) {
    const row = await swap('buyer',owner);
    assert.equal(row.refund_generation,1n);
    assert.equal(row.refund_pending,0n);
    assert.equal(row.last_refund,deposits[i]-c.icp_fee);
    assert.equal(row.accepted,half);
    assert.equal(row.swept,false);
    assert.equal(await held(owner),0n);
    assert.equal(await balance(c.icp,owner),wallets[i]+row.last_refund);
    const execution = (await swap('refund_execution',owner)).some;
    const status = (await swap('payment_status',execution)).some;
    assert.equal(status.status,'Confirmed');
    assert.equal(status.operation_id,row.refund_operation.some);
    const p = (await swap('payment',status.operation_id)).some;
    assert.equal(key(p.ledger),key(c.icp));
    assert.equal(key(p.sender),key(c.swap));
    assert.equal(key(p.from),key(subaccount('swap',owner)));
    assert.equal(key(p.to),key(owner));
    assert.equal(p.sub.length,0);
    assert.equal(p.gross,deposits[i]);
    assert.equal(p.fee,c.icp_fee);
    assert.equal(p.failed,false);
    assert.equal(p.attempts,1);
    assert.equal(status.block.some,p.block.some);
    assert.equal(await swap('reconcile_payment',p.id,p.block.some),p.block.some);
    blocks.add(p.block.some);
    await assert.rejects(call('swap',owner,'refund'),/above fee|empty/);
  }
  assert.equal(blocks.size,buyers.length);
  await env.advance(61n);
  await pic.tick(20);
  assert.equal((await swap('payments',1n,16)).length,buyers.length);
  for (const [i,owner] of buyers.entries()) {
    assert.equal(await balance(c.icp,owner),wallets[i]+deposits[i]-c.icp_fee);
  }
  await checkClosedHistories(env,baseline,[['swap',2],['swap',3]]);
  assert.deepEqual(await snapshot(env,current),await snapshot(env,baseline));
  console.log('Legacy sale verified '+JSON.stringify({
    baseline:baseline.wasmSha256, candidate:current.wasmSha256,
    tip:retained.tip,accepted:String(open.raised),deposited:String(total),
    refunded:String(total-BigInt(buyers.length)*c.icp_fee),blocks:[...blocks].map(String),
  }));
  return 'An epoch 1 sale retained fixed bids across KEEP. Both clients read the original history. Three unique refunds matched the ICP ledger with zero remaining reservations.';
}
