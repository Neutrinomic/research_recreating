// Populate a real V3 launch with one completed settlement. The first
// settlement after KEEP needs the new recovery, then the old client
// verifies both sides of the migration, including the certified journal.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs, launchArgs, setup, UNIT, DAY} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {key, waitForSettlements} from './launch.mjs';

const original='15f500589001ad6b6537583fa8683bd8e90c07b9cb9660c52e32eec4c00b8e5e';
const roles=['governance','swap','root'];
let saved;

export async function args(ctx) {
  if(ctx.step===0) {
    assert.equal(ctx.image.wasmSha256,original);
    assert.ok(!ctx.image.wire.recover_settlement);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image}=ctx;
  assert.ok(image.wire.recover_settlement && !image.wire.seed_neurons);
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

async function snapshot(env,image,id) {
  const {buyers,outsider,callImage,app}=env;
  const read=(role,...args)=>callImage(image,role,outsider,...args);
  const swap=(...args)=>read('swap',...args);
  return {
    registry:await read('root','app_custody',app),
    sale:await swap('sale'), rows:await swap('buyers_page',0n,16),
    completed:await swap('settlement_status',id),
    journal:await swap('payments',1n,16),
    records:await swap('history_page',3,0n,16),
    member:await read('governance','member',buyers[0]),
  };
}

export async function seed(ctx) {
  const env=await setup(ctx,{count:4});
  const {config:c,call,sender,outsider,buyers,transfer}=env;
  const swap=(...args)=>call('swap',outsider,...args);
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),3n*UNIT);
    assert.equal(await call('swap',buyer,'confirm_bid'),3n*UNIT);
  }
  await swap('close_sale');
  const id=await swap('settle_buyer',buyers[0]);
  await waitForSettlements(env.pic,swap,[buyers[0]],[id]);
  for(const role of roles) {
    const gate=await call(role,sender,'set_dispatch_paused',true);
    assert.deepEqual({...gate},{paused:true,pending_call_callbacks:0n,pending_timer_callbacks:0});
  }
  const retained=await snapshot(env,ctx.baseline,id);
  assert.equal(retained.sale.settled,1n);
  assert.equal(retained.journal.length,2);
  assert.equal(retained.registry.some.status,'Secured');
  assert.equal(retained.records.log_length,4n);
  saved={env,id,retained};
  return saved;
}

export async function verify({state,current,baseline}) {
  const {env,id,retained,arg}=state;
  const {pic, config:c,sender,outsider,buyers,balance,advance,call,callImage}=env;
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,arg);
  for(const image of [baseline,current]) assert.deepEqual(await snapshot(env,image,id),retained);
  const swap=(...args)=>call('swap',outsider,...args);
  const gov=(...args)=>call('governance',outsider,...args);
  assert.equal(await swap('settle_buyer',buyers[0]),id);
  await pic.stopCanister({canisterId:c.icp,sender});
  const other=await swap('settle_buyer',buyers[1]);
  const [blocked]=await waitForSettlements(pic,swap,[buyers[1]],[other],'Collect');
  const p=(await swap('payment',blocked.operation_id.some)).some;
  await pic.startCanister({canisterId:c.icp,sender});
  const execution=[id,other];
  for(const buyer of buyers.slice(2)) execution.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers.slice(2),execution.slice(2));
  await advance(DAY);
  await assert.rejects(swap('resume_settlement',other),/retry expired/);
  const found=await callImage(current,'swap',outsider,'recover_settlement',other,p.id,p.created_at_time);
  assert.equal(found.status,'Renewed');
  assert.ok(found.block);
  await waitForSettlements(pic,swap,buyers,execution);
  const payments=await swap('payments',1n,16);
  assert.deepEqual(payments.slice(0,2),retained.journal);
  assert.equal(payments.length,8);
  assert.equal(payments.find(q=>q.id===p.id).block.some,found.block.some);
  assert.equal(payments.find(q=>q.id===p.id).attempts,2);
  assert.equal(new Set(payments.map(q=>key(q.ledger)+'/'+q.block.some)).size,8);
  await swap('launch');
  assert.equal((await gov('stats')).live,true);
  assert.equal(await balance(c.icp,c.governance),c.cap-4n*c.icp_fee);
  for(const buyer of buyers) assert.equal((await gov('member',buyer)).some.stake,c.pool/4n-c.token_fee);
  assert.deepEqual(await snapshot(env,current,id),await snapshot(env,baseline,id));
  await checkClosedHistories(env,baseline,[['swap',2],['swap',3]]);
  return 'V3 stake, completed sale leg, both payments and controller origin survived KEEP. All four buyers settled after a post-upgrade ICP outage. The original client verified eight receipts and the closed history.';
}
