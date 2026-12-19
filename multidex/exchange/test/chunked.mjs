// Test transport for the disposable PocketIC process started by cdk-rsx.
// PIC JS 0.16.1 uses one install_code ingress even for modules over 2 MiB.
// Route only large raw Wasm installations through the management canister.
// https://docs.internetcomputer.org/references/ic-interface-spec/management-canister/#ic-install_chunked_code
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PocketIc} from '@dfinity/pic';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

const blob = IDL.Vec(IDL.Nat8);
const chunkHash = IDL.Record({hash:blob});
const chunks = IDL.Vec(chunkHash);
const target = IDL.Record({canister_id:IDL.Principal});
const upload = IDL.Record({canister_id:IDL.Principal, chunk:blob});
const keepOptions = IDL.Record({
  skip_pre_upgrade:IDL.Opt(IDL.Bool),
  wasm_memory_persistence:IDL.Opt(IDL.Variant({keep:IDL.Null,replace:IDL.Null})),
});
const install = IDL.Record({
  mode:IDL.Variant({install:IDL.Null,upgrade:IDL.Opt(keepOptions)}),
  target_canister:IDL.Principal,store_canister:IDL.Opt(IDL.Principal),
  chunk_hashes_list:chunks,wasm_module_hash:blob,arg:blob,
  sender_canister_version:IDL.Opt(IDL.Nat64),
});
const digest = data => createHash('sha256').update(data).digest();
const size = 1024*1024;

async function chunked(pic, mode, {canisterId, sender, wasm, arg, targetSubnetId}) {
  const subnet = targetSubnetId ?? await pic.getCanisterSubnetId(canisterId);
  const call = (method, type, value) => pic.updateCall({
    canisterId:Principal.managementCanister(), targetSubnetId:subnet, sender, method,
    arg:IDL.encode([type],[value]),
  });
  const owner = {canister_id:canisterId};
  const stored = async () => IDL.decode([chunks],await call('stored_chunks',target,owner))[0];
  assert.equal((await stored()).length,0,'expected a fresh local chunk store');
  const hashes = [];
  try {
    for(let i=0; i<wasm.length; i+=size) {
      const chunk = wasm.subarray(i,i+size);
      const [receipt] = IDL.decode([chunkHash],await call('upload_chunk',upload,{...owner,chunk}));
      assert.deepEqual(Buffer.from(receipt.hash),digest(chunk));
      hashes.push(receipt);
    }
    await call('install_chunked_code',install,{
      mode,target_canister:canisterId,store_canister:[],chunk_hashes_list:hashes,
      wasm_module_hash:digest(wasm),arg:arg??new Uint8Array(),sender_canister_version:[],
    });
  } finally {
    await call('clear_chunk_store',target,owner);
    assert.equal((await stored()).length,0);
  }
}

// The CLI imports its scenario before constructing the local PIC instance.
// Scope this compatibility adapter to the scenario process. Use the original
// implementation for the pinned, compressed ledger fixtures and small images.
// The CLI independently checks canister_status.module_hash after every step.
for(const method of ['installCode','upgradeCanister']) {
  const direct = PocketIc.prototype[method];
  PocketIc.prototype[method] = async function(options) {
    const {wasm,upgradeModeOptions:opts} = options;
    if(!(wasm instanceof Uint8Array) || wasm.length < 2*size - 4096 ||
        !Buffer.from(wasm.subarray(0,4)).equals(Buffer.from([0,97,115,109]))) {
      return direct.call(this,options);
    }
    const mode = method==='installCode' ? {install:null} : {upgrade:opts ? [opts] : []};
    return chunked(this,mode,options);
  };
}
