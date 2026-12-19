// Fresh V5 control for the same page boundaries, forced sweep and retired exits.
import assert from 'node:assert/strict';
import {market,sync,deposit,sweep,retiredExit} from '../../journeys14/fees/large.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,'c82cf9022495bfb5d4c91c1ed8046f11a5442331020695ae845e65a2f970db5f');
  assert.equal(ctx.baseline.descriptor.methods.length,28);
  const fees=(...args)=>ctx.call(ctx.baseline,...args);
  const f=await market(ctx,fees);
  await f.grow(32);
  let snapshot=await sync(fees,f);
  const first=await deposit(ctx,fees,f,0,1n,1n,0n);
  for(const count of [33,64,65,96,97,127,128]) {
    await f.grow(count);
    const next=await sync(fees,f,{run:count===128});
    assert.deepEqual(next.routes.slice(0,snapshot.routes.length),snapshot.routes);
    snapshot=next;
  }
  assert.deepEqual([snapshot.routes.length,snapshot.tokens.length],[128,128]);
  for(const [index,row] of snapshot.routes.entries()) assert.deepEqual(await fees('route',index),row);
  assert.equal(snapshot.routes.at(-1).fee_ppm,500);
  const revenue=(await f.govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await f.bank.balance(f.registry)],[384n,13n,0n,397n]);
  const prior=await sweep(ctx,fees,fees,f,snapshot.routes,first);
  assert.equal(prior.length,383);
  const all=await retiredExit(ctx,fees,fees,f,prior);
  assert.equal(all.length,385);
  assert.equal((await f.govern('revenue')).some.earned,384n);
  console.log('J19_FRESH',JSON.stringify({routes:128,tokens:128,claims:256,conversions:126,commands:all.length,
    retired:[0,127],wallet:Number(await f.bank.balance(ctx.canisterId))}));
}
