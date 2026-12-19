import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const artifact = (version, suffix) =>
  new URL(`../../target/fixture/${version}/fixture.${suffix}`, import.meta.url);

async function checkedWasm(version) {
  const wasm = await readFile(artifact(version, 'wasm'));
  const manifest = JSON.parse(await readFile(artifact(version, 'manifest.json')));
  const digest = createHash('sha256').update(wasm).digest('hex');
  assert.equal(digest, manifest.wasmSha256);
  return new Uint8Array(wasm);
}

export async function fixture() {
  const wasm = await checkedWasm('baseline');
  const candidate = await checkedWasm('candidate');
  assert.notDeepEqual(wasm, candidate);
  const descriptor = JSON.parse(await readFile(artifact('baseline', 'wire.json')));
  const init = descriptor.constructor;
  const {createPayloadCodec} = await import(artifact('baseline', 'wire.runtime.mjs'));
  const codec = createPayloadCodec({
    schema: init.request, bytes: init.requestBytes, nodes: init.requestNodes,
    depth: init.requestDepth, allocation: init.requestAllocation,
  }, descriptor.types);
  const wire = await import(artifact('baseline', 'wire.ts'));
  const current = await import(artifact('candidate', 'wire.ts'));

  async function query(pic, canisterId, sender, method) {
    // Exercise the original client on both images wherever possible.
    const endpoint = wire[method] ?? current[method];
    assert.equal(endpoint.mode, 'query');
    const reply = await pic.queryCall({
      canisterId, sender, method: endpoint.methodName, arg: endpoint.encodeRequest([]),
    });
    return endpoint.decodeResponse(reply);
  }
  return {wasm, candidate, arg: codec.encode([7]), query};
}
