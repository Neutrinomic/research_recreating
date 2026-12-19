import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {describe, describePair, releases, receiver, V7, REGISTRY_MANIFEST, FEES} from './images.mjs';

const read = fs.readFile.bind(fs);
const realpath = fs.realpath.bind(fs);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const path = name => fileURLToPath(new URL(name, import.meta.url));
const c14 = path('../../target/candidate14/rangeswap.');
const c15 = path('../protocol-claims/target/exact/build/rangeswap.');
const fresh = path('../protocol-claims/target/exact/fresh/rangeswap.');
const v7 = path('../protocol-claims/registry/target/exact/build/registry.');
const v5 = path('../fees-v5/target/exact/build/fees.');

test('all four release manifests and every declared output are checked at their original paths', async t => {
  const visited = new Set();
  t.mock.method(fs, 'realpath', async file => {
    visited.add(file);
    return realpath(file);
  });
  const pair = await releases();
  const fees = await receiver();
  const facts = describePair(pair);
  assert.equal(facts.path, 'direct');
  assert.ok(Object.isFrozen(facts));
  const expected = new Set();
  for (const [prefix, digest, manifest] of [
    [c14, facts.source.digest, facts.source.manifest],
    [c15, facts.destination.digest, facts.destination.manifest],
    [v7, V7, REGISTRY_MANIFEST],
    [v5, FEES, '0ab904946c9eebd5572338aa977e5936b0e19d6a4061b40cfda9a1b708acec45'],
  ]) {
    const file = prefix+'manifest.json';
    expected.add(file);
    const data = await read(file);
    assert.equal(sha(data), manifest);
    const pin = JSON.parse(data);
    assert.equal(pin.wasmSha256, digest);
    for (const output of pin.outputs) expected.add(output.path);
  }
  assert.equal(expected.size, 80);
  assert.deepEqual(visited, expected);
  const before = await read(c14+'manifest.json');
  const after = JSON.parse(await read(c15+'manifest.json'));
  const predecessor = {path:c14+'manifest.json', bytes:before.length, sha256:sha(before)};
  assert.deepEqual(after.canonicalBuild.compatibility.upgrade_from, predecessor);
  assert.deepEqual(after.sources.filter(v=>v.path === predecessor.path), [predecessor]);
  for (const [key, version] of [['source', 14], ['destination', 15]]) {
    const image = pair[key];
    assert.deepEqual(describe(image), facts[key]);
    assert.equal(facts[key].version, version);
    assert.equal(facts[key].digest, sha(image.wasm));
    assert.equal(facts[key].constructorDigest, sha(Buffer.of(0)));
    assert.deepEqual(image.hash, [...Buffer.from(facts[key].digest, 'hex')]);
    assert.equal(image.wire.configure, undefined);
    assert.equal(image.wire.owner_activity.mode, 'query');
    assert.deepEqual([...image.constructor.encode([null])], [0]);
    assert.throws(() => image.constructor.encode([]));
    assert.throws(() => image.constructor.encode([0]));
    assert.throws(() => { image.hash[0] = 3; }, TypeError);
    assert.throws(() => { facts[key].version = 15; }, TypeError);
    image.constructor.encode([null]).fill(4);
    assert.deepEqual([...image.constructor.encode([null])], [0]);
  }
  assert.equal(fees.wasmSha256, FEES);
  assert.equal(Object.keys(fees.wire).length, 28);
  assert.equal(fees.wire.status.mode, 'query');
  assert.equal(fees.wire.set_policy.mode, 'update');
  for (const image of [pair.source, pair.destination, fees]) {
    image.wasm.fill(0);
    image.arg.fill(2);
    assert.equal(sha(image.wasm), image.wasmSha256);
    assert.deepEqual([...image.arg], [0]);
    assert.throws(() => { image.wire = {}; }, TypeError);
    assert.throws(() => { image.wire.set_dispatch_paused.mode = 'query'; }, TypeError);
    const pause = image.wire.set_dispatch_paused;
    assert.deepEqual(pause.decodeRequest(pause.encodeRequest([true])), [true]);
  }
  assert.throws(() => describe(fees), /unreviewed/);
  assert.throws(() => describePair({...pair, path:'fresh'}), /path/);
  assert.throws(() => describePair({...pair, source:pair.destination, destination:pair.source}));
  assert.throws(() => describePair({...pair, destination:{...pair.destination}}), /unreviewed/);
});

// Generated type numbers can change as new methods are inserted. Compare
// each complete contract, including limits, after resolving its local names.
async function contracts(prefix) {
  const schema = JSON.parse(await read(prefix+'wire.json'));
  function expand(value) {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== 'object') return value;
    if (value.k === 'ref') {
      assert.deepEqual(Object.keys(value).sort(), ['k', 'name']);
      assert.ok(Object.hasOwn(schema.types, value.name));
      return expand(schema.types[value.name]);
    }
    return Object.fromEntries(Object.entries(value).map(([k, v])=>[k, expand(v)]));
  }
  return {
    format:schema.format, encoding:schema.encoding, constructor:expand(schema.constructor),
    methods:Object.fromEntries(schema.methods.map(m=>[m.name, expand(m)])),
  };
}

test('C15 preserves all 106 C14 Wire contracts and adds two queries', async () => {
  const before = await contracts(c14);
  const after = await contracts(c15);
  assert.equal(Object.keys(before.methods).length, 106);
  for (const name of ['claim_log', 'token_amount_state']) {
    assert.equal(after.methods[name].mode, 'query');
    delete after.methods[name];
  }
  assert.deepEqual(after, before);
});

test('release selection accepts only the direct C14 predecessor', async () => {
  for (const label of ['chain', 'fresh', '../candidate14', 'direct ', 'constructor', null, ['direct']])
    await assert.rejects(releases(label), /path/);
});

// Change only in-memory reads, leaving all operator evidence intact.
test('the fresh C15 receipt is refused before reading its client despite identical Wasm', async t => {
  const replacement = await read(fresh+'manifest.json');
  const keep = await read(c15+'manifest.json');
  assert.equal(JSON.parse(replacement).wasmSha256, JSON.parse(keep).wasmSha256);
  assert.notEqual(sha(replacement), sha(keep));
  let touched = false;
  t.mock.method(fs, 'readFile', async file => {
    if (file === c15+'manifest.json') return replacement;
    if (file.startsWith(c15+'wire.')) touched = true;
    return read(file);
  });
  await assert.rejects(releases(), /changed digest.*rangeswap\.manifest/);
  assert.equal(touched, false);
});

for (const [prefix, label, load, suffixes] of [
  [v7, 'registry V7', releases, ['manifest.json','wasm','wire.runtime.mjs','policies.json']],
  [c14, 'pool C14', releases, ['manifest.json','wire.json']],
  [c15, 'pool C15', releases, ['wasm','wire.ts','wire.codec.mjs']],
  [v5, 'receiver V5', receiver, ['manifest.json','wasm','wire.runtime.mjs','wire.codec.mjs','wire.ts']],
]) {
  for (const suffix of suffixes) {
    test('rejects altered '+label+' '+suffix, async t => {
      let replaced = false;
      t.mock.method(fs, 'readFile', async file => {
        const data = await read(file);
        if (file === prefix+suffix) {
          replaced = true;
          data[0] ^= 1;
        }
        return data;
      });
      await assert.rejects(load(), /changed digest/);
      assert.equal(replaced, true);
    });
  }
}

test('a relocated archive is refused even when the other outputs match', async t => {
  t.mock.method(fs, 'realpath', file =>
    file === v7+'source-archive.json.gz' ? v5+'source-archive.json.gz' : realpath(file));
  await assert.rejects(releases(), /unexpected release path/);
});
