// Exercise the reviewed local coordinator unchanged, without injecting a
// lost registration reply. Read cycle balances externally in PocketIC.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pocket} from '../../upgrades/pocket.mjs';
import {deadline,intent,waitFor} from '../../../test/rehearse.mjs';
import {client} from '../../registry/test/wallet.mjs';
import {coordinator} from '../coordinator.mjs';
import {local,selection} from '../local.mjs';
import {releases,V5} from '../images.mjs';
import {fixture} from '../fixture.mjs';
import {prepare} from '../connect-scene.mjs';
import {orderFixture} from '../order-exit.mjs';
import {prepareReturns} from '../return-scene.mjs';
export {args} from '../fixture.mjs';

async function setup(ctx,images,variant,dir) {
  if(variant==='connected') return prepare(ctx,images,dir);
  if(variant==='returns') return prepareReturns(ctx,images);
  const trades=variant==='trades';
  const f=trades ? await orderFixture(ctx,images) : await fixture(ctx,images,{count:1,modes:[1]});
  const [t]=f.targets;
  if(trades) {
    // Match the connected fixture's order admissions and trades exactly.
    const desk=client(ctx.pic,t.id,images.source.wire,t.trader);
    for(let i=1;i<=9;i++) {
      const left=i>1 && i%2===1;
      const req=intent(i+3,0,100n,{zero_for_one:left,minimum:left?99n:98n,fee0:3n,fee1:2n,
        expires:await deadline(ctx.pic)});
      assert.equal(await desk('submit',req),0);
      const op=await waitFor(ctx.pic,desk,req.id);
      assert.deepEqual([op.decision,op.gross,op.used],[2,req.minimum,100n]);
      assert.equal(await desk('submit',req),0);
    }
    await ctx.pic.tick(12);
  }
  return {f,t,host:local(ctx,images,f)};
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const variant=process.env.RANGESWAP_MEASURE;
  assert.ok(['plain','returns','trades','connected'].includes(variant));
  const images=await releases();
  const dir=mkdtempSync(join(tmpdir(),'rangeswap-cost-'));
  try {
    const {pic}=ctx;
    const {f,t,host,connection,catalog,foreign}=await setup(ctx,images,variant,dir);
    const ids={pool:t.id,registry:ctx.canisterId,left:t.ledgers[0].id,right:t.ledgers[1].id};
    if(connection) Object.assign(ids,{consumer:connection.id,catalog:catalog.id});
    if(foreign) ids.foreign=foreign.id;
    const pool=t.id.toText();
    const before=await host.observe(pool,false,true);
    const {health,limits,activity,accounts}=before.business;
    const trader=accounts.find(a=>a.owner===Buffer.from(t.trader.toUint8Array()).toString('hex'));
    assert.equal(trader.balances.reserved1,'100');
    const workload={mode:before.mode,admissions:health.admissions,positions:limits.positions,
      fills:activity.count,records:before.records,held:trader.balances.reserved1};
    let approval;
    const run=coordinator(dir,host,()=>approval);
    const costs={},previous={};
    const mark=async phase=>{
      const delta={};
      for(const [role,id] of Object.entries(ids)) {
        const balance=await pic.getCyclesBalance(id);
        assert.ok(Number.isSafeInteger(balance));
        if(phase) {
          delta[role]=previous[role]-balance;
          assert.ok(delta[role]>=0);
        }
        previous[role]=balance;
      }
      if(phase) costs[phase]=delta;
    };
    await mark();
    approval=await run.review('cost',selection(f,images.source));
    await mark('review');
    await run.admit('cost');
    await mark('admit');
    const result=await run.run('cost');
    await mark('execute');
    assert.equal(result.confirmed,1);
    assert.equal(result.tasks[0].stage,'Done',JSON.stringify(result));
    assert.equal(result.tasks[0].revision,f.revision+1);
    assert.deepEqual(await host.backups(pool),[]);
    assert.equal(await host.mode(pool),before.mode);
    const after=await host.observe(pool,true);
    assert.deepEqual(after.business,before.business);
    assert.deepEqual(after.custody,before.custody);
    assert.deepEqual(after.access,before.access);
    console.log('UPGRADE14_MEASURE '+JSON.stringify({variant,workload,costs}));
  } finally { rmSync(dir,{recursive:true,force:true}); }
  return 'Measured one registered local maintenance batch and compared the accounts before and after.';
}
