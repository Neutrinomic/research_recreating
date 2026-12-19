// Run only with the disposable population fixture as the baseline. The
// candidate is the prepared release. Materialize rows through the original
// import commit function, then verify the final pages through real peer reads.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {sourceFactory} from './growth.mjs';
export {args} from '../../../test/chunked.mjs';
async function measure({pic,sender,canisterId},rows) {
  const request = IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply = await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),arg:request});
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,memory_size:IDL.Nat,memory_metrics:metrics,
    module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply);
  const point={rows:String(rows),heap:String(s.memory_metrics.wasm_memory_size),
    stable:String(s.memory_metrics.stable_memory_size),bytes:String(s.memory_size),cycles:String(s.cycles),
    module:Buffer.from(s.module_hash[0]).toString('hex')};
  console.log('CATALOG_GROWTH',JSON.stringify(point));
}
export async function seed(ctx) {
  const {baseline,call}=ctx;
  assert.ok(baseline.wire.populate_for_measurement);
  const register=await sourceFactory(ctx);
  const a=await register(), b=await register();
  const read=(name,...args)=>call(baseline,name,...args);
  await measure(ctx,0n);
  async function populate(pool,points,sample=true) {
    assert.equal(await read('ingest',pool,8),true);
    let count=8n;
    for(const target of points) {
      while(count<target) {
        const end=count+8192n>target ? target : count+8192n;
        count=await read('populate_for_measurement',pool,end);
        assert.equal(count,end);
      }
      const cap=(await read('fill_capacity',pool)).some;
      assert.equal(cap.count,count);
      if(sample)await measure(ctx,cap.catalog_count);
    }
  }
  await populate(a,[32768n,65536n,250000n,500000n,999997n]);
  await populate(b,[32765n]);
  for(let n=3;n<=128;n++) {
    await populate(await register(),[32768n],n%16===0);
  }
  const first=await read('pools',null,64);
  assert.equal(first.length,64);
  const last=await read('pools',{some:first.at(-1)},64);
  assert.equal(last.length,64);
  assert.deepEqual(await read('pools',{some:last.at(-1)},64),[]);
  assert.equal(await read('acknowledge',a,1n),true);
  const capacities=await Promise.all([a,b].map(pool=>read('fill_capacity',pool)));
  assert.equal(capacities[0].some.remaining,3n);
  assert.equal(capacities[1].some.remaining,6n);
  return {a,b,capacities};
}

export async function verify(ctx) {
  const {current,call,state:{a,b,capacities}}=ctx;
  assert.equal(current.wire.populate_for_measurement,undefined);
  const read=(name,...args)=>call(current,name,...args);
  assert.deepEqual(await Promise.all([a,b].map(pool=>read('fill_capacity',pool))),capacities);
  assert.equal((await read('pending',a,null))[0].sequence,2n);
  assert.deepEqual((await read('activity',a,32766n,4)).map(x=>x.sequence),[32767n,32768n,32769n,32770n]);
  // The actual release imports shortened final pages, then reports no space
  // on the second pool without manufacturing an acknowledgement.
  assert.equal(await read('ingest',a,8),true);
  assert.equal((await read('fill_capacity',b)).some.remaining,3n);
  assert.equal(await read('ingest',b,8),true);
  assert.equal((await read('fill_capacity',b)).some.remaining,0n);
  assert.equal((await read('fill_capacity',b)).some.observed_backlog,967232n);
  assert.equal((await read('fill_capacity',a)).some.remaining,0n);
  const exhausted=await read('totals',b);
  assert.equal(await read('ingest',b,8),false);
  assert.deepEqual(await read('totals',b),exhausted);
  assert.equal(await read('ingest',a,8),true);
  assert.equal(await read('acknowledge',a,2n),true);
  assert.equal((await read('totals',a)).some.saved,2n);
  assert.deepEqual((await read('totals',a)).some.input0,[7000000n,0n]);
  assert.equal((await read('activity',a,999999n,8))[0].sequence,1000000n);
  assert.equal((await read('activity',b,32767n,8))[0].sequence,32768n);
  const final=(await read('fill_capacity',a)).some;
  assert.equal(final.catalog_count,5_161_536n);
  assert.equal(final.catalog_count,final.catalog_limit);
  assert.equal(final.shared_remaining,0n);
  await measure(ctx,final.catalog_count);
  return 'The release retained synthetic histories, shortened both final pages, kept a protected prefix, rejected exhausted growth and allowed acknowledgement.';
}
