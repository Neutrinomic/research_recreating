// The previous catalog can register a busy source but refuses to pull any
// of its rows. Check that the *same* installed client can resume after KEEP.
import assert from 'node:assert/strict';
import {seed as populate,verify as resume} from './consent-keep.mjs';
import {sourceFactory} from './growth.mjs';
export {args} from './consent-keep.mjs';
export async function seed(ctx) {
  const state=await populate(ctx);
  const register=await sourceFactory(ctx);
  const busy=await register();
  assert.equal(ctx.baseline.wire.fill_capacity,undefined);
  assert.equal(await ctx.call(ctx.baseline,'ingest',busy,8),false);
  assert.equal((await ctx.call(ctx.baseline,'totals',busy)).some.count,0n);
  return {...state,busy};
}
export async function verify(ctx) {
  const {baseline,current,call,state}=ctx;
  const {pool,busy}=state;
  assert.equal(current.wire.populate_for_measurement,undefined);
  const cap=async()=> (await call(current,'fill_capacity',pool)).some;
  assert.equal((await cap()).count,2n);
  assert.equal((await cap()).reserved_remaining,32766n);
  assert.equal((await cap()).catalog_count,2n);
  await resume(ctx);
  assert.equal(await call(baseline,'ingest',busy,8),true);
  const first=(await call(baseline,'totals',busy)).some;
  assert.equal(first.observed_count,1000000n);
  assert.equal(first.count,8n);
  assert.equal((await call(baseline,'pending',busy,null)).length,8);
  assert.equal(await call(baseline,'acknowledge',busy,1n),true);
  assert.equal((await cap()).catalog_count,10n);
  for(let i=0;i<12;i++) assert.equal(await call(baseline,'ingest',busy,8),true);
  assert.equal((await call(baseline,'activity',busy,0n,255)).length,100);
  assert.equal((await call(baseline,'pending',busy,null)).length,100);
  return 'The supported client resumed ingest from a formerly blocked source and read 100-row pages. Existing receipts, preferences and staged work survived.';
}
