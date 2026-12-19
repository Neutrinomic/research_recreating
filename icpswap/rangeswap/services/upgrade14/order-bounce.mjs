// Real registered worker. The operator cannot complete an order for this pool.
import {Assert} from 'node:assert';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Principal} from '@icp-sdk/core/principal';
import {deadline,intent,waitFor} from '../../test/rehearse.mjs';
import {bytes,client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture,pull} from './fixture.mjs';
import {releases,V5} from './images.mjs';
import {local,selection} from './local.mjs';
export {args} from './fixture.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const height=async t=>(await t.admin.icrc3_get_blocks([])).log_length;

async function bounce(ctx,directory,images,f) {
  const {pic}=ctx;
  const {source,destination}=images;
  const [t]=f.targets;
  const {lp,trader,id,ledgers:[left,right]}=t;
  const pool=id.toText();
  const host=local(ctx,images,f);
  const fees={fee0:left.fee,fee1:right.fee,expires:await deadline(pic)};
  const owner=client(pic,id,source.wire,lp);
  const admin=client(pic,id,source.wire,f.gov);
  const market=client(pic,id,source.wire,trader);
  const fresh=client(pic,id,destination.wire,lp);
  const command=(n,op,terms)=>({...fees,id:n,op,position:2n,lower:0,upper:0,liquidity:[],
    desired0:0n,desired1:0n,minimum0:0n,minimum1:0n,other:bytes(Principal.anonymous()),
    limit:0,order:0n,subaccount:[],...terms});
  const pulse=async (ms=1100)=>{
    await pic.tick(5);
    await pic.advanceTime(ms);
    await pic.tick(8);
  };
  const volumes=[];
  async function trade(n,leftIn,budget,wantTick) {
    const quoted=await market('quote',leftIn,budget);
    const q=await market('quote',leftIn,quoted.used);
    assert.ok(q.gross>0n && q.used>0n && q.used<=budget);
    const req=intent(n,0,q.used,{...fees,zero_for_one:leftIn,minimum:q.gross});
    assert.equal(await market('submit',req),0);
    const {used,gross,tick,fee}=await waitFor(pic,market,n);
    assert.deepEqual([used,gross,tick,fee],[q.used,q.gross,q.tick,q.fee]);
    assert.equal(tick,wantTick,JSON.stringify({tick,gross:String(gross),used:String(used)}));
    volumes.push({n,leftIn,used,gross,tick,fee});
  }
  await pull(pic,source.wire,id,lp,right,fees,1,4n,3000n);
  await pull(pic,source.wire,id,trader,left,fees,0,2n,8000n);
  const mint=command(5n,1,{position:0n,lower:-180,upper:-60,desired1:3000n});
  assert.equal(await owner('liquidity',mint),0);
  assert.equal(await owner('liquidity',command(6n,7,{limit:-120})),0);
  const initial=await owner('position',2n);
  assert.deepEqual([initial.order,initial.upper_order,initial.principal1,initial.state],[1n,false,2999n,1]);
  const heights=async()=>[await height(left),await height(right)];
  const before=await heights();
  const items=selection(f,source);
  const batch='lower';
  let approval=null;
  const open=()=>coordinator(directory,host,key=>key===batch?approval:null);
  const refused=async (state,reason)=>{
    const start=await host.status(pool);
    assert.equal((await owner('position',2n)).state,state);
    await assert.rejects(open().review(batch,items),reason);
    assert.deepEqual(open().read(),[]);
    assert.deepEqual(await host.status(pool),start);
    assert.deepEqual(await host.backups(pool),[]);
    assert.equal(await host.mode(pool),0);
    assert.equal(await host.dispatchPaused(pool,false),false);
  };

  // Reject maintenance while the worker is selected, then executing.
  await trade(3n,true,7500n,-181);
  const [selected]=(await owner('limit_order_queue')).stack;
  assert.equal(selected.order,1n);
  await refused(2,/drain order queue/);
  await pulse();
  const old=await owner('active_worker');
  assert.ok(old>0n);
  await refused(5,/drain work/);
  assert.equal(await admin('execute_order',old),false);
  await trade(4n,false,3n,-180);
  await pulse();
  const restored=await owner('position',2n);
  assert.deepEqual([restored.order,restored.state,restored.liquidity],[1n,1,initial.liquidity]);
  assert.equal((await owner('balances')).high,6n);
  assert.equal(await owner('active_worker'),0n);
  assert.equal((await owner('order_result',1n)).request,0n);
  assert.deepEqual(await heights(),before);

  // The exact lower edge is still resting. It can undergo maintenance.
  approval=await open().review(batch,items);
  await open().admit(batch);
  const result=await open().run(batch);
  assert.equal(result.tasks[0].stage,'Done',JSON.stringify(result));
  assert.equal(result.tasks[0].revision,f.revision+1);
  assert.deepEqual(await host.backups(pool),[]);
  assert.deepEqual(await fresh('position',2n),restored);
  assert.deepEqual(await heights(),before);

  // Cross again. An owner cancel cannot race a selected order into two burns.
  await trade(5n,true,500n,-181);
  const cancel=command(7n,8,{order:1n});
  assert.notEqual(await owner('liquidity',cancel),0);
  await pulse();
  const newer=await fresh('active_worker');
  assert.ok(newer>old);
  assert.equal(await admin('execute_order',old),false);
  assert.notEqual(await fresh('liquidity',cancel),0);
  const p=await fresh('position',2n);
  assert.equal(p.state,5);
  const expected=p.principal0+p.income0;
  assert.equal(p.principal1+p.income1,0n);
  await pulse();
  const paid=await waitFor(pic,fresh,7n);
  const leg=paid.output;
  assert.deepEqual([leg.state,leg.gross,leg.fee,leg.block.some,paid.refund.gross],[4,expected,left.fee,before[0],0n]);
  for(const read of [owner,fresh]) {
    assert.equal((await read('position',2n)).id,0n);
    assert.deepEqual(await read('order_result',1n),{request:7n,position:2n,state:3});
    assert.deepEqual(await read('operation',7n),paid);
    assert.equal(await read('verify_receipt',7n,1,before[0]),true);
    assert.notEqual(await read('liquidity',cancel),0);
  }
  await pulse(90000);
  assert.deepEqual(await heights(),[before[0]+1n,before[1]]);
  assert.equal((await owner('balances')).high,7n);
  assert.equal(await left.balance(lp),expected-left.fee);
  assert.equal((await owner('position',1n)).id,1n);
  assert.equal((await f.govern('metadata')).changes,f.revision+1);
  assert.deepEqual(await host.observe(pool,true),await host.observe(pool,false));
  const evidence={registry:V5,from:source.wasmSha256,to:destination.wasmSha256,pool,
    start:f.revision,end:f.revision+1,before,after:await heights(),old,newer,volumes,
    limit:initial.limit,lower:initial.lower,placement:6,exit:7,refused:[2,5],
    gross:expected,fee:left.fee,net:expected-left.fee,block:leg.block.some};
  console.log('UPGRADE14_BOUNCE',JSON.stringify(evidence,(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Verified lower boundary, two refused upgrade plans, bounce, KEEP and one later worker settlement.';
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const images=await releases();
  const f=await fixture(ctx,images,{count:1,hold:false});
  const directory=mkdtempSync(join(tmpdir(),'upgrade14-bounce-'));
  try { return await bounce(ctx,directory,images,f); }
  finally { rmSync(directory,{recursive:true,force:true}); }
}
