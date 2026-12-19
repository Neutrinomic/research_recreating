// PocketIC 0.16.1 sends install_code as one ingress message. Preserve the
// exact Wasm, constructor, sender and KEEP flags when that message won't fit.
// https://docs.internetcomputer.org/references/management-canister/#install_chunked_code
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

const CHUNK = 1024 * 1024;
const MAX_PAYLOAD = 2 * CHUNK - 1024; // Leave room for PocketIC's ingress envelope.
const management = Principal.managementCanister().toText();
const digest = bytes => createHash('sha256').update(bytes).digest();
const blob = IDL.Vec(IDL.Nat8);
const target = IDL.Record({canister_id: IDL.Principal});
const upload = IDL.Record({canister_id: IDL.Principal, chunk: blob});
const hash = IDL.Record({hash: blob});
const options = IDL.Record({
  skip_pre_upgrade: IDL.Opt(IDL.Bool),
  wasm_memory_persistence: IDL.Opt(IDL.Variant({keep: IDL.Null, replace: IDL.Null})),
});
const common = {
  mode: IDL.Variant({install: IDL.Null, reinstall: IDL.Null, upgrade: IDL.Opt(options)}),
  arg: blob, sender_canister_version: IDL.Opt(IDL.Nat64),
};
const single = IDL.Record({...common, canister_id: IDL.Principal, wasm_module: blob});
const chunked = IDL.Record({
  ...common, target_canister: IDL.Principal, store_canister: IDL.Opt(IDL.Principal),
  chunk_hashes_list: IDL.Vec(hash), wasm_module_hash: blob,
});

async function installChunks(update, request) {
  const [{canister_id, wasm_module, ...fields}] = IDL.decode([single], request.payload);
  const effectivePrincipal = request.effectivePrincipal ?? {canisterId: canister_id};
  const call = (method, type, value) => {
    const payload = IDL.encode([type], [value]);
    assert.ok(payload.byteLength <= MAX_PAYLOAD, 'install arguments exceed the ingress budget');
    return update({...request, method, payload, effectivePrincipal});
  };
  // The target's own store is sufficient on a fresh fixture. Leave existing
  // chunks alone and never change canister controllers to install a module.
  const stored = await call('stored_chunks', target, {canister_id});
  const [existing] = IDL.decode([IDL.Vec(hash)], stored.body);
  const chunk_hashes_list = [];
  try {
    for (let offset = 0; offset < wasm_module.length; offset += CHUNK) {
      const chunk = wasm_module.subarray(offset, offset + CHUNK);
      const reply = await call('upload_chunk', upload, {canister_id, chunk});
      const [part] = IDL.decode([hash], reply.body);
      assert.deepEqual(Buffer.from(part.hash), digest(chunk), 'unexpected uploaded chunk hash');
      chunk_hashes_list.push(part);
    }
    return await call('install_chunked_code', chunked, {
      ...fields, target_canister: canister_id, store_canister: [],
      chunk_hashes_list, wasm_module_hash: digest(wasm_module),
    });
  } finally {
    if (!existing.length) await call('clear_chunk_store', target, {canister_id});
  }
}

const enabled = new WeakSet();
export function enableChunkedInstalls(pic) {
  const {client} = pic;
  if (enabled.has(client)) return;
  const update = client.updateCall.bind(client);
  client.updateCall = request =>
    request.method === 'install_code' && request.canisterId.toText() === management &&
      request.payload.byteLength > MAX_PAYLOAD
      ? installChunks(update, request)
      : update(request);
  enabled.add(client);
}

// Re-export args from each RSX scenario. The runner resolves pic.installCode
// before awaiting args, then passes its encoded request through this client.
export function args({pic}) {
  enableChunkedInstalls(pic);
  return [null];
}
