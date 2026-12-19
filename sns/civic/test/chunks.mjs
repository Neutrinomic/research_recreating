// The CLI calls pic.installCode directly for its first canister. Keep the
// request, sender and exact Wasm intact, replacing only an oversized initial
// install with the IC's chunk store API. The CLI independently reads back the
// installed module hash. This adapter exists only on this PocketIC instance.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

const blob = IDL.Vec(IDL.Nat8);
const chunkHash = IDL.Record({hash:blob});
const target = IDL.Record({canister_id:IDL.Principal});
const upload = IDL.Record({canister_id:IDL.Principal, chunk:blob});
const modeType = IDL.Variant({
  install: IDL.Null,
  upgrade: IDL.Opt(IDL.Record({
    skip_pre_upgrade: IDL.Opt(IDL.Bool),
    wasm_memory_persistence: IDL.Opt(IDL.Variant({keep: IDL.Null})),
  })),
});
const request = IDL.Record({
  arg:blob, canister_id:IDL.Principal, mode:IDL.Variant({
    install:IDL.Null, upgrade:IDL.Reserved, reinstall:IDL.Reserved,
  }), wasm_module:blob,
});
const install = IDL.Record({
  target_canister:IDL.Principal, store_canister:IDL.Opt(IDL.Principal),
  mode:modeType, chunk_hashes_list:IDL.Vec(chunkHash), wasm_module_hash:blob,
  arg:blob, sender_canister_version:IDL.Opt(IDL.Nat64),
});
const digest = bytes => new Uint8Array(createHash('sha256').update(bytes).digest());

export function enableChunkedInstall(pic, image) {
  const update = pic.client.updateCall.bind(pic.client);
  pic.client.updateCall = async call => {
    if (call.method !== 'install_code' || call.payload.length < 2_000_000 ||
        call.canisterId.toText() !== Principal.managementCanister().toText()) return update(call);
    const [{canister_id, mode, wasm_module, arg}] = IDL.decode([request], call.payload);
    assert.ok('install' in mode, 'adapter only supports initial installation');
    return installImage(update, call, canister_id, image, wasm_module, arg, {install:null});
  };
}

// Preserve the caller's upgrade bytes and run both root hooks. Earlier
// rehearsals and the managed app fixture use an empty upgrade payload.
export function keepImage(pic, sender, canisterId, image, arg = new Uint8Array()) {
  return installImage(pic.client.updateCall.bind(pic.client),
    {sender, canisterId: Principal.managementCanister()}, canisterId, image,
    image.wasm, arg, {upgrade: [{
      skip_pre_upgrade: [false], wasm_memory_persistence: [{keep: null}],
    }]});
}

async function installImage(update, call, canister_id, image, wasm_module, arg, mode) {
  const wasm_module_hash = digest(wasm_module);
  assert.equal(Buffer.from(wasm_module_hash).toString('hex'), image.wasmSha256);
  const invoke = (method, type, value) => update({
    ...call, method, effectivePrincipal:{canisterId:canister_id},
    payload: new Uint8Array(IDL.encode([type],[value])),
  });
  const chunk_hashes_list = [];
  const size = 1 << 20;
  try {
    for (let offset=0; offset<wasm_module.length; offset+=size) {
      const chunk = wasm_module.slice(offset,offset+size);
      const reply = await invoke('upload_chunk',upload,{canister_id,chunk});
      const [{hash}] = IDL.decode([chunkHash],reply.body);
      assert.deepEqual(hash, digest(chunk));
      chunk_hashes_list.push({hash});
    }
    return await invoke('install_chunked_code', install, {
      target_canister:canister_id, store_canister:[], mode,
      arg, chunk_hashes_list, wasm_module_hash, sender_canister_version:[],
    });
  } finally {
    await invoke('clear_chunk_store',target,{canister_id});
  }
}
