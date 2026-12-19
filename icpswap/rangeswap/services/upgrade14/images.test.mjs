import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {test} from 'node:test';
import {describe, describePair, releases, V5, REGISTRY_MANIFEST} from './images.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = fs.readFile.bind(fs);
const target = new URL('../../target/', import.meta.url);
const manifest = name => read(new URL(name + '/rangeswap.manifest.json', target));
const paths = [
  ['direct', 'candidate13', 'upgrade1314'],
  ['single', 'upgrade1213', 'upgrade121314'],
  ['linked', 'upgrade111213', 'upgrade11121314'],
  ['series', 'upgrade10111213', 'upgrade1011121314'],
  ['chain', 'upgrade9111213', 'upgrade911121314'],
];

test('all five released KEEP pairs bind their own predecessor and constructor', async () => {
  const registry = await read(new URL('reg14-strict/final/build/registry.manifest.json', target));
  assert.equal(sha(registry), REGISTRY_MANIFEST);
  assert.equal(JSON.parse(registry).wasmSha256, V5);
  const digests = new Set();
  for (const [path, before, after] of paths) {
    const pair = await releases(path);
    const facts = describePair(pair);
    assert.equal(facts.path, path);
    assert.ok(Object.isFrozen(facts));
    for (const [name, id, version] of [['source', before, 13], ['destination', after, 14]]) {
      const release = pair[name];
      const bytes = await manifest(id);
      assert.deepEqual(describe(release), {
        version, digest:JSON.parse(bytes).wasmSha256, manifest:sha(bytes), constructorDigest:sha(Buffer.of(0))
      });
      assert.deepEqual(facts[name], describe(release));
      assert.ok(Object.isFrozen(facts[name]));
      assert.equal(sha(release.wasm), facts[name].digest);
      assert.deepEqual(release.hash, [...Buffer.from(facts[name].digest, 'hex')]);
      assert.equal(release.wire.configure, undefined);
      assert.equal(release.wire.owner_activity?.mode, version === 14 ? 'query' : undefined);
      assert.equal(release.wire.metadata.mode, 'query');
      assert.ok(release.wire.metadata.encodeRequest([]) instanceof Uint8Array);
      assert.deepEqual([...release.constructor.encode([null])], [0]);
      assert.throws(() => release.constructor.encode([]));
      assert.throws(() => release.constructor.encode([0]));
      digests.add(facts[name].digest);
    }
    const from = JSON.parse(await manifest(after)).canonicalBuild.compatibility.upgrade_from;
    assert.equal(from.sha256, facts.source.manifest);
  }
  assert.equal(digests.size, 10);
});

test('image bytes, arguments and descriptions cannot alter a later installation', async () => {
  const {destination} = await releases();
  const expected = describe(destination);
  destination.wasm.fill(0);
  destination.arg.fill(1);
  destination.constructor.encode([null]).fill(2);
  assert.throws(() => { destination.hash[0] = 3; }, TypeError);
  assert.throws(() => { expected.version = 99; }, TypeError);
  assert.equal(sha(destination.wasm), expected.digest);
  assert.equal(sha(destination.arg), expected.constructorDigest);
  assert.equal(sha(destination.constructor.encode([null])), expected.constructorDigest);
});

test('a different path, a mixed pair and a fresh release with equal Wasm are refused', async () => {
  const a = await releases();
  const b = await releases('chain');
  for (const path of ['fresh', 'candidate14', '../candidate14', 'direct ', 'constructor', null, ['direct']]) {
    await assert.rejects(releases(path), /path/);
  }
  assert.throws(() => describePair({...a, path:'chain'}));
  assert.throws(() => describePair({...a, destination:b.destination}));
  assert.throws(() => describePair({...a, source:b.source}));
  assert.throws(() => describePair({...a, source:a.destination, destination:a.source}));
  const fresh = await manifest('candidate14');
  assert.equal(JSON.parse(fresh).wasmSha256, a.destination.wasmSha256);
  assert.notEqual(sha(fresh), a.destination.manifestSha256);
  assert.throws(() => describe({...a.destination, manifestSha256:sha(fresh)}));
  assert.throws(() => describe({...a.destination, wasmSha256:b.destination.wasmSha256}));
  assert.throws(() => describe({...a.source, arg:Uint8Array.of(42)}));
});

// Use in-memory substitutions. None of the archived inputs are edited.
test('rejects the fresh manifest at the direct KEEP path before opening the client', async t => {
  const fresh = await manifest('candidate14');
  const keep = await manifest('upgrade1314');
  assert.equal(JSON.parse(fresh).wasmSha256, JSON.parse(keep).wasmSha256);
  let opened = false;
  t.mock.method(fs, 'readFile', async (file, ...args) => {
    if (String(file).endsWith('/upgrade1314/rangeswap.manifest.json')) return fresh;
    if (String(file).includes('/upgrade1314/rangeswap.wire.')) opened = true;
    return read(file, ...args);
  });
  await assert.rejects(releases(), /changed digest.*upgrade1314\/rangeswap\.manifest/);
  assert.equal(opened, false);
});

for (const name of ['pool/archive.json', 'registry.manifest.json', 'registry.wasm', 'rangeswap.manifest.json',
                    'rangeswap.wasm', 'rangeswap.wire.json', 'rangeswap.wire.runtime.mjs',
                    'rangeswap.wire.codec.mjs', 'rangeswap.wire.ts']) {
  test('refuses changed ' + name, async t => {
    let replaced = false;
    t.mock.method(fs, 'readFile', async (file, ...args) => {
      const data = await read(file, ...args);
      if (!String(file).endsWith('/' + name)) return data;
      replaced = true;
      const altered = Buffer.from(data);
      altered[0] ^= 1;
      return altered;
    });
    await assert.rejects(releases(), /digest/);
    assert.equal(replaced, true);
  });
}
