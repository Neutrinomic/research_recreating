// Read the reviewed, local builds at their recorded paths. No discovery by
// package version or Wasm alone. The fresh C14 and direct KEEP share a Wasm.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPool} from '../registry/test/rehearse.mjs';

export const V5 = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
export const REGISTRY_MANIFEST = '4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1';
const ARCHIVE = '8239b377d70386713246687f4b5535103e3b851b19dbd0fd59f8782724cb0f2e';
const archive = fileURLToPath(new URL('../registry14/pool/archive.json', import.meta.url));
const target = fileURLToPath(new URL('../../target/', import.meta.url));
const routes = new Map([
  ['direct', 'candidate13'],
  ['single', 'upgrade1213'],
  ['linked', 'upgrade111213'],
  ['series', 'upgrade10111213'],
  ['chain', 'upgrade9111213'],
]);
const reviewed = new WeakMap();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function checked(file, digest, length) {
  assert.equal(await fs.realpath(file), file, 'unexpected release path');
  const data = await fs.readFile(file);
  assert.equal(sha(data), digest, 'changed digest for ' + file);
  if (length !== undefined) assert.equal(data.length, length, 'changed size for ' + file);
  return data;
}

async function inspect(dir, stem, pin) {
  const folder = join(target, dir);
  const prefix = join(folder, stem + '.');
  const path = prefix + 'manifest.json';
  const data = await checked(path, pin.manifest);
  const manifest = JSON.parse(data);
  assert.equal(manifest.wasmSha256, pin.wasm);
  assert.deepEqual(manifest.canonicalBuild.features, []);
  assert.deepEqual(manifest.canonicalBuild.feature_options, []);
  // Verify the exact generated client and every relative import before
  // calling loadPool. This assumes exclusive access to the release files.
  for (const suffix of ['wasm', 'wire.json', 'wire.ts', 'wire.runtime.mjs', 'wire.codec.mjs']) {
    const file = prefix + suffix;
    const matches = manifest.outputs.filter(item => item.path === file);
    assert.equal(matches.length, 1, 'missing or duplicated output ' + file);
    const [item] = matches;
    if (suffix === 'wasm') assert.equal(item.sha256, pin.wasm);
    if (suffix === 'wire.json' && pin.wire) assert.equal(item.sha256, pin.wire);
    await checked(file, item.sha256, item.bytes);
  }
  return {folder, manifest, pin, identity:{path, bytes:data.length, sha256:pin.manifest}};
}

async function load(path, version, {folder, pin}) {
  const {wasm, arg, wire} = await loadPool(folder);
  assert.equal(sha(wasm), pin.wasm);
  assert.deepEqual([...arg], [0], 'unexpected constructor');
  assert.equal(wire.configure, undefined, 'seeded image');
  assert.equal(wire.owner_activity?.mode, version === 14 ? 'query' : undefined);
  const facts = Object.freeze({
    version, digest:pin.wasm, manifest:pin.manifest, constructorDigest:sha(arg),
  });
  // Copy bytes on access. Neither a caller nor a transport gets a mutable
  // reference to the package from which later KEEP requests are constructed.
  const release = Object.freeze({
    version, wasmSha256:pin.wasm, manifestSha256:pin.manifest,
    hash:Object.freeze([...Buffer.from(pin.wasm, 'hex')]),
    get wasm() { return Buffer.from(wasm); },
    get arg() { return Uint8Array.from(arg); },
    wire:Object.freeze(Object.fromEntries(Object.entries(wire).map(([k, v]) => [k, Object.freeze({...v})]))),
    constructor:Object.freeze({
      encode(args) {
        assert.deepEqual(args, [null], 'expected the reviewed constructor arguments');
        return Uint8Array.from(arg);
      }
    }),
  });
  reviewed.set(release, {path, facts});
  return release;
}

export async function releases(path = 'direct') {
  assert.ok(routes.has(path), 'unsupported upgrade path');
  const book = JSON.parse(await checked(archive, ARCHIVE));
  const id = routes.get(path);
  const pair = path === 'direct'
    ? {baseline:book.direct.baseline, candidate:book.direct.keep, target:'upgrade1314'}
    : book.pairs[id];
  await inspect('reg14-strict/final/build', 'registry', {manifest:REGISTRY_MANIFEST, wasm:V5});
  const before = await inspect(id, 'rangeswap', pair.baseline);
  const after = await inspect(pair.target, 'rangeswap', pair.candidate);
  assert.deepEqual(after.manifest.canonicalBuild.compatibility.upgrade_from, before.identity,
    'wrong KEEP predecessor');
  assert.deepEqual(after.manifest.sources.filter(item => item.path === before.identity.path),
    [before.identity], 'predecessor missing from the source closure');
  return Object.freeze({path, source:await load(path, 13, before), destination:await load(path, 14, after)});
}

export function describe(release) {
  const record = reviewed.get(release);
  assert.ok(record, 'unreviewed release object');
  return record.facts;
}

export function describePair({path, source, destination}) {
  const before = describe(source), after = describe(destination);
  assert.equal(reviewed.get(source).path, path, 'wrong source path');
  assert.equal(reviewed.get(destination).path, path, 'wrong destination path');
  assert.equal(before.version, 13);
  assert.equal(after.version, 14);
  assert.notEqual(before.digest, after.digest);
  return Object.freeze({path, source:before, destination:after});
}
