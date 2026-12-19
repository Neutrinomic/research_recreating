// Local, reviewed packages only. The fresh C15 build has the same Wasm as
// KEEP but lacks the C14 predecessor. Pin both manifests as well as the Wasm.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const V7 = '041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c';
export const REGISTRY_MANIFEST = '6a3d636309bafb538a70922d5994deeb341d0ca42157abc840dc444f85311032';
export const FEES = 'c82cf9022495bfb5d4c91c1ed8046f11a5442331020695ae845e65a2f970db5f';

const here = fileURLToPath(new URL('.', import.meta.url));
const c14 = {
  stem:'rangeswap', dir:'../../target/candidate14', version:14, methods:106,
  manifest:'98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a',
  wasm:'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369',
};
const c15 = {
  stem:'rangeswap', dir:'../protocol-claims/target/exact/build', version:15, methods:108,
  manifest:'a7a9583b81123f11fd754871b8d1fb73a80373c9e48bfe08e9f929a66416ce61',
  wasm:'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069',
};
const registry = {
  stem:'registry', dir:'../protocol-claims/registry/target/exact/build', methods:60,
  manifest:REGISTRY_MANIFEST, wasm:V7,
};
const fees = {
  stem:'fees', dir:'../fees-v5/target/exact/build', methods:28, manifest:
    '0ab904946c9eebd5572338aa977e5936b0e19d6a4061b40cfda9a1b708acec45', wasm:FEES,
};
const reviewed = new WeakMap();
const sha = data => createHash('sha256').update(data).digest('hex');
const outputs = ['wasm','wire.json','wire.ts','wire.runtime.mjs','wire.codec.mjs',
  'wire.runtime.mts','wire.codec.mts','raw.wasm','raw.policies.json','policies.json',
  'origin.json','memory.json','inspect.json','toolchain.txt','build.json','metadata.json.gz',
  'source-before.json','wasm-tool','source-archive.json.gz'];

async function checked(path, expected, bytes) {
  assert.equal(await fs.realpath(path), path, 'unexpected release path');
  if (bytes > 4*1024*1024) {
    // The local source archives reach hundreds of MiB. Verify them in place
    // without holding the archives in memory or executing the bundled tools.
    const hash = createHash('sha256');
    let length = 0;
    for await (const chunk of createReadStream(path, {highWaterMark:1024*1024})) {
      length += chunk.length;
      hash.update(chunk);
    }
    assert.equal(length, bytes, 'changed size for '+path);
    assert.equal(hash.digest('hex'), expected, 'changed digest for '+path);
    return;
  }
  const data = await fs.readFile(path);
  assert.equal(sha(data), expected, 'changed digest for '+path);
  if (bytes !== undefined) assert.equal(data.length, bytes, 'changed size for '+path);
  return data;
}

async function inspect(pin) {
  const prefix = resolve(here, pin.dir, pin.stem+'.');
  const path = prefix+'manifest.json';
  const raw = await checked(path, pin.manifest);
  const manifest = JSON.parse(raw);
  assert.equal(manifest.package, pin.stem);
  assert.equal(manifest.wasmSha256, pin.wasm);
  assert.equal(manifest.sourceUnchangedDuringBuild, true);
  assert.deepEqual(manifest.canonicalBuild.features, []);
  assert.deepEqual(manifest.canonicalBuild.feature_options, []);
  const entries = new Map(manifest.outputs.map(item => [item.path, item]));
  assert.equal(entries.size, manifest.outputs.length, 'duplicate output');
  assert.equal(entries.size, outputs.length, 'unexpected output count');
  let wasm, schema;
  for (const suffix of outputs) {
    const file = prefix+suffix;
    const item = entries.get(file);
    assert.ok(item, 'missing output '+file);
    const data = await checked(file, item.sha256, item.bytes);
    if (suffix === 'wasm') wasm = data;
    if (suffix === 'wire.json') schema = JSON.parse(data);
  }
  assert.equal(sha(wasm), pin.wasm);
  assert.equal(schema.methods.length, pin.methods);
  return {pin, prefix, wasm, schema, manifest, identity:{path, bytes:raw.length, sha256:pin.manifest}};
}

// Use the original generated clients at their canonical paths. The local
// rehearsal assumes exclusive read-only access from verification to import.
async function load({pin, prefix, wasm, schema}) {
  const {createPayloadCodec} = await import(pathToFileURL(prefix+'wire.runtime.mjs'));
  const bindings = await import(pathToFileURL(prefix+'wire.ts'));
  assert.deepEqual(Object.keys(bindings).sort(), schema.methods.map(m=>m.name).sort());
  const wire = {};
  for (const {name, mode} of schema.methods) {
    const method = bindings[name];
    assert.equal(method.methodName, name);
    assert.equal(method.mode, mode);
    wire[name] = Object.freeze({...method});
  }
  const init = schema.constructor;
  const ctor = createPayloadCodec({schema:init.request, bytes:init.requestBytes,
    allocation:init.requestAllocation, depth:init.requestDepth, nodes:init.requestNodes}, schema.types);
  const arg = ctor.encode([null]);
  assert.deepEqual([...arg], [0], 'unexpected constructor');
  const image = {
    get wasm() { return Buffer.from(wasm); },
    get arg() { return Uint8Array.from(arg); },
    wasmSha256:pin.wasm, wire:Object.freeze(wire),
  };
  if (pin === fees) return Object.freeze(image);
  assert.equal(wire.configure, undefined, 'seeded pool');
  assert.equal(wire.owner_activity.mode, 'query');
  for (const name of ['claim_log', 'token_amount_state'])
    assert.equal(wire[name]?.mode, pin === c15 ? 'query' : undefined);
  const release = Object.freeze(Object.assign(image, {
    version:pin.version, manifestSha256:pin.manifest,
    hash:Object.freeze([...Buffer.from(pin.wasm, 'hex')]),
    constructor:Object.freeze({encode(args) {
      assert.deepEqual(args, [null], 'expected the reviewed constructor arguments');
      return Uint8Array.from(arg);
    }}),
  }));
  reviewed.set(release, Object.freeze({version:pin.version, digest:pin.wasm,
    manifest:pin.manifest, constructorDigest:sha(arg)}));
  return release;
}

export async function receiver() {
  return load(await inspect(fees));
}

export async function releases(path = 'direct') {
  assert.equal(path, 'direct', 'unsupported upgrade path');
  await inspect(registry);
  const before = await inspect(c14);
  const after = await inspect(c15);
  assert.equal(before.manifest.canonicalBuild.compatibility.upgrade_from, undefined);
  assert.deepEqual(after.manifest.canonicalBuild.compatibility.upgrade_from, before.identity,
    'wrong KEEP predecessor');
  assert.deepEqual(after.manifest.sources.filter(item => item.path === before.identity.path),
    [before.identity], 'predecessor missing from the source closure');
  return Object.freeze({path, source:await load(before), destination:await load(after)});
}

export function describe(release) {
  const facts = reviewed.get(release);
  assert.ok(facts, 'unreviewed release object');
  return facts;
}

export function describePair({path, source, destination}) {
  assert.equal(path, 'direct', 'unsupported upgrade path');
  const before = describe(source), after = describe(destination);
  assert.equal(before.version, 14);
  assert.equal(after.version, 15);
  return Object.freeze({path, source:before, destination:after});
}
