import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {launchArgs} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {key} from './launch.mjs';
const roles=['governance','swap','root'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export async function checkModules({pic, sender, config}, image) {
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

export function keepArgs(ctx,saved,edit) {
  assert.equal(ctx.step,1);
  const {pic,sender,canisterId,image} = ctx;
  assert.ok(!image.wire.seed_neurons);
  const tuple = launchArgs(image,saved.env.config);
  edit?.(tuple[0]);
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

