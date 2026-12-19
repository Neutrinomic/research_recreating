import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {market} from './automation.mjs';
import {budget} from '../services/operations/budget.mjs';
export {args} from './chunked.mjs';

export async function seed(ctx) {
  const {pic, canisterId, sender, baseline} = ctx;
  const {admin, factory, taker} = await market(ctx,false);
  await assert.rejects(taker('operator_health'), /controller required/);
  const pool = canisterId.toText();
  const health = async () => ({pool, ...await admin('operator_health')});
  const targetSubnetId = await pic.getCanisterSubnetId(canisterId);
  async function observe() {
    const before = await health();
    const limits = baseline.wire.operator_limits ? {pool,...await admin('operator_limits')} : null;
    const response = await pic.updateCall({sender,targetSubnetId,canisterId:Principal.managementCanister(),
      method:'canister_status',arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
    const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
      idle_cycles_burned_per_day:IDL.Nat})],response);
    return {pool, wasm:baseline.wasmSha256, limits, before, after:await health(),
      status:{pool, cycles:s.cycles, wasm:Buffer.from(s.module_hash[0]).toString('hex'),
        idleCyclesPerDay:s.idle_cycles_burned_per_day}};
  }
  // Test sizes only. A deployment must supply its own prices and runway.
  const policy={days:1n, exitReserve:1_000_000_000n, perPending:150_000_000n, trades:32n, perTrade:100_000_000n};
  await pic.tick(12);
  const sample=await observe();
  const covered=budget(sample,policy);
  assert.equal(covered.state,'covered',covered.reason);
  if (baseline.wire.operator_limits) {
    assert.equal(covered.limitsChecked,true);
    assert.deepEqual(covered.warnings,[]);
    const threshold=budget(sample,{...policy,minimumRemaining:{worker:150_000n}});
    assert.deepEqual([threshold.state,threshold.warnings],['limitNewWork',['worker']]);
    assert.equal(budget({...sample,limits:{...sample.limits,version:0n}},policy).state,'unknown');
  }
  assert.equal(budget(sample,{...policy,exitReserve:covered.liquid}).state,'reserveShortfall');
  assert.equal(budget(sample,{...policy,trades:999999n}).state,'limitNewWork');
  assert.equal(await factory('retire_pool',1n),true);
  assert.equal(budget({...sample,after:await health()},policy).state,'unknown');
  await pic.tick(12);
  assert.equal(budget(await observe(),policy).state,'limitNewWork');
  assert.equal((await taker('pool_terms')).can_exit,true);
}
