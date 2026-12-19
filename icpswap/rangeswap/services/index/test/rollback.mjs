// Local negative control only. Attempt an unsupported reverse KEEP using
// the exact earlier catalog, then read the surviving image and write again.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {image} from './rehearse.mjs';
import {seed as populate, verify} from './operators.mjs';
export {args} from '../../../test/chunked.mjs';
const hash = wasm => createHash('sha256').update(wasm).digest('hex');
async function installed({pic,sender,canisterId}) {
  const request = IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply = await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),arg:request});
  const [status] = IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply);
  return Buffer.from(status.module_hash[0]).toString('hex');
}
export async function seed(ctx) {
  const {pic,canisterId,sender,baseline}=ctx;
  const state=await populate(ctx);
  const old=await image('catalog',process.env.CATALOG_V1_DIR,'index/discovery/build');
  const current=hash(baseline.wasm);
  assert.notEqual(current,hash(old.wasm));
  assert.equal(await installed(ctx),current);
  await assert.rejects(pic.upgradeCanister({
    canisterId,sender,wasm:old.wasm,arg:old.constructor.encode([null]),
    upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]}
  }),/root catalog rejected[\s\S]*CanisterCalledTrap/);
  assert.equal(await installed(ctx),current);
  await verify({...ctx,state,current:baseline});
  console.log('Unsupported reverse KEEP rejected. Original V2 module, directory and admin revisions remained writable.');
}
