// Isolate the persistent cost of low-turnout proposals. This uses the seeded
// profiling image only. Every roll and decision uses ordinary public calls.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const count=10_000;
  const {buyers,call,advance,pic,config,sender}=await setup(ctx,{count,profile:true});
  const read=(...args)=>call('governance',buyers[0],...args);
  const canisterId=config.governance;
  async function snapshot(proposals) {
    const reply=await pic.client.updateCall({
      canisterId:Principal.managementCanister(),effectivePrincipal:{canisterId},sender,
      method:'canister_status',
      payload:new Uint8Array(IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])),
    });
    const [status]=IDL.decode([IDL.Record({
      module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
      memory_metrics:IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat})
    })],reply.body);
    assert.equal(Buffer.from(status.module_hash[0]).toString('hex'),ctx.baseline.wasmSha256);
    assert.ok(status.memory_metrics.stable_memory_size > 0n, 'expected a populated stable journal');
    const cap=(await read('history_capacity',1)).some;
    assert.equal(cap.reserved,0n);
    assert.equal(cap.written+cap.remaining,2_100_000n);
    const seats=await read('ballot_capacity');
    assert.equal(seats.submitted,BigInt(proposals*count));
    assert.equal(seats.remaining,5_000_000n-seats.submitted);
    const s=await read('stats');
    assert.equal(s.open,0n);
    assert.equal(s.proposals,BigInt(proposals));
    return {proposals,slots:proposals*count,records:Number(cap.written),
      heap:Number(status.memory_metrics.wasm_memory_size),stable:Number(status.memory_metrics.stable_memory_size)};
  }
  const series=[await snapshot(0)];
  let original;
  for(let offset=0;offset<100;offset+=16) {
    const size=Math.min(16,100-offset);
    const batch=[];
    for(const who of buyers.slice(0,size)) {
      const id=await call('governance',who,'propose','Proposal '+(offset+batch.length+1),{tag:'Motion',value:null});
      let cursor=0n;
      for(let page=0;page<79;page++) cursor=await read('continue_roll',id,cursor);
      assert.equal(cursor,10000n);
      batch.push(id);
    }
    assert.equal((await read('history_capacity',1)).some.reserved,BigInt(size)*10000n);
    original ??= await read('ballots',1n,0n,128);
    await advance(5n*DAY);
    for(const id of batch) assert.equal(await read('finalize',id),'Rejected');
    const mark=await snapshot(offset+size);
    assert.equal(mark.records-series[0].records,81*(offset+size));
    assert.deepEqual(await read('ballots',1n,0n,128),original);
    assert.equal((await read('ballots',batch.at(-1),9984n,128)).length,16);
    console.log('Retention sample',mark);
    series.push(mark);
  }
  assert.equal((await read('get_neuron',1n)).some.fees,7n*UNIT);
  await writeFile(join(process.env.CIVIC_PROFILE_DIR, 'retention-summary.json'),
    JSON.stringify({wasm:ctx.baseline.wasmSha256,series},null,2));
}
