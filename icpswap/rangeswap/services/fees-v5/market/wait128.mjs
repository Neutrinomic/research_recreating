// Populate every route on V4. The V5 timer must honor the original delay
// and resume one step. Completed claims must not be repeated after KEEP.
import assert from 'node:assert/strict';
import {market,sync,deposit,retiredExit} from '../../journeys14/fees/large.mjs';
import {around,elapse} from '../test/wake.mjs';
import {nextBlock} from '../test/rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

const V4='dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89';
const read=(ctx,image)=>(...args)=>ctx.call(image,...args);
const tip=f=>nextBlock({actor:f.bank.admin});

async function history(fees) {
  const rows=[];
  for(let i=0;i<17;i++) {
    const page=await fees('logs',BigInt(rows.length),32);
    for(const entry of page) {
      rows.push(entry);
      assert.equal(entry.id,BigInt(rows.length));
    }
    if(page.length<32) return rows;
  }
  assert.fail('receiver history did not end');
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,V4);
  const fees=read(ctx,ctx.baseline);
  const f=await market(ctx,fees);
  await f.grow(128);
  await sync(fees,f);
  const first=await deposit(ctx,fees,f,0,1n,1n,0n);
  const policy=(await fees('status')).policy;
  assert.equal(policy.delay,1800n);
  assert.equal(await fees('set_policy',{...policy,automatic:true}),true);
  await sync(fees,f,{run:true});
  const before=await tip(f);
  for(let side=0;side<256;side++) {
    for(let i=0;i<24;i++) {
      assert.equal(await fees('advance'),true);
      if((await fees('status')).completed===BigInt(side+2)) break;
      await ctx.pic.tick(4);
    }
    const s=await fees('status');
    assert.deepEqual([s.phase,s.completed,s.active.id,await fees('route_cursor')],[1,BigInt(side+2),0n,side+1]);
  }
  assert.equal(await fees('advance'),false);
  const waiting=await fees('status');
  assert.deepEqual([waiting.phase,waiting.completed,waiting.policy.automatic],[2,257n,true]);
  assert.equal(waiting.next_swap,waiting.last_icp+1_800_000_000_000n);
  const rows=await history(fees);
  assert.equal(rows.length,257);
  assert.deepEqual(rows[0],first.row);
  for(const [i,row] of rows.slice(1).entries()) {
    const funded=i===first.side;
    assert.deepEqual([row.kind,row.route,row.side,row.code,row.paid],
      [1,Math.floor(i/2),i%2,funded?0:1,funded?96n:0n]);
    if(funded) assert.equal(row.payout_block,before);
  }
  assert.equal(await tip(f),before+1n);
  assert.equal(await f.bank.balance(ctx.canisterId),96n);
  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  const routes=await fees('routes'), tokens=await fees('tokens');
  assert.deepEqual([routes.length,tokens.length],[128,128]);
  return {f,waiting,rows,routes,tokens,before};
}

export async function verify(ctx) {
  const {f,waiting,rows,routes,tokens,before}=ctx.state;
  const old=read(ctx,ctx.baseline), next=read(ctx,ctx.current);
  assert.notEqual(ctx.current.wasmSha256,V4);
  const unchanged=async()=>{
    assert.equal(await tip(f),before+1n);
    assert.equal(await f.bank.balance(ctx.canisterId),96n);
    for(const fees of [old,next]) {
      assert.equal((await fees('info')).paused,false);
      assert.deepEqual(await fees('status'),waiting);
      assert.deepEqual(await fees('routes'),routes);
      assert.deepEqual(await fees('tokens'),tokens);
      assert.deepEqual(await history(fees),rows);
    }
  };
  await unchanged();
  await around(ctx.pic,waiting.next_swap,async()=>{
    await unchanged();
    assert.equal(await old('advance'),false);
    await unchanged();
  });
  const result=await next('status');
  assert.deepEqual([result.phase,result.completed,result.active.id],[3,258n,0n]);
  const [first]=await old('logs',257n,8);
  assert.deepEqual([first.id,first.kind,first.route,first.code,first.paid],[258n,2,1,1,0n]);
  assert.ok(first.completed>=waiting.next_swap && first.completed<waiting.next_swap+1_000_000_000n);

  // The next minute starts from the actual response to the overdue wake.
  await elapse(ctx.pic,59_000);
  assert.deepEqual(await old('status'),result);
  await elapse(ctx.pic,2_000);
  assert.equal((await next('status')).completed,259n);
  for(let i=2;i<126;i++) assert.equal(await (i%2?old:next)('advance'),true);
  assert.equal(await next('advance'),false);
  assert.equal((await old('status')).phase,0);
  assert.equal(await old('set_policy',{...waiting.policy,automatic:false}),true);
  const prior=await history(next);
  assert.deepEqual(await history(old),prior);
  assert.deepEqual(prior.slice(0,257),rows);
  assert.equal(prior.length,383);
  for(const [i,row] of prior.slice(257).entries()) {
    assert.deepEqual([row.kind,row.route,row.code,row.paid],[2,i+1,1,0n]);
  }
  assert.equal(await tip(f),before+1n);
  assert.equal(await f.bank.balance(ctx.canisterId),96n);
  const all=await retiredExit(ctx,old,next,f,prior);
  assert.equal(all.length,385);
  console.log('J19_WAIT_KEEP',JSON.stringify({routes:routes.length,retained:rows.length,delay:1800,
    firstAutomatic:Number(first.id),secondAutomatic:259,paidBefore:96,commands:all.length,
    retired:[0,127],wallet:Number(await f.bank.balance(ctx.canisterId))}));
  return 'V5 honored the V4 conversion deadline with 128 routes and 257 retained commands. Both clients read 385 commands after retirement.';
}
