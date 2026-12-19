// Offline cross-check for the two original receipts and the aligned build
// experiment. Run in this directory. Reads evidence only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';

const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const file = (base, suffix) => join(base, 'rangeswap.' + suffix);
const stage = 'target/frozen89';
const compiler = 'compiler/wasm64-unknown-unknown';
const scenario = sha('frozen.mjs');
const ledger = sha('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm');
const images = {};
const sources = root => {
  const paths = ['Cargo.toml', 'Cargo.lock', 'build.rs', 'rust-toolchain.toml'];
  for (const dir of ['src', 'design']) {
    for (const path of readdirSync(join(root, dir), {recursive: true, withFileTypes: true})) {
      if (path.isFile()) paths.push(join(path.parentPath, path.name).slice(root.length + 1));
      else assert.ok(path.isDirectory(), 'unexpected source entry');
    }
  }
  return Object.fromEntries(paths.sort().map(path => [path, sha(join(root, path))]));
};

for (const v of [8, 9]) {
  const original = '../../target/candidate' + v;
  const rebuilt = stage + '/rebuilt' + v;
  // Use the immutable source inventory from the original verified build.
  // An operator may be reproducing another release at the same build root.
  const frozen = json(file(original, 'manifest.json'));
  const root = resolve(frozen.canonicalBuild.manifest_path, '..') + '/';
  const recorded = Object.fromEntries(frozen.sources.filter(entry => entry.path.startsWith(root))
    .map(entry => [entry.path.slice(root.length), entry.sha256])
    .filter(([name]) => /^(src\/|design\/|Cargo\.(toml|lock)$|rust-toolchain\.toml$|build\.rs$)/.test(name)));
  const staged = sources(stage + (v === 8 ? '/input8' : '/source'));
  assert.deepEqual(Object.keys(recorded).sort(), Object.keys(staged));
  for (const [name, hash] of Object.entries(staged)) assert.equal(recorded[name], hash, name);
  for (const suffix of ['wire.ts','wire.json','wire.runtime.mjs','wire.runtime.mts','wire.codec.mjs','wire.codec.mts',
    'toolchain.txt','memory.json','inspect.json']) {
    assert.equal(sha(file(original, suffix)), sha(file(rebuilt, suffix)));
  }
  for (const [label, directory] of [['original' + v, original], ['rebuilt' + v, rebuilt]]) {
    const manifest = file(directory, 'manifest.json');
    const data = json(manifest);
    const build = data.canonicalBuild;
    const wasm = sha(file(directory, 'wasm'));
    const policies = json(file(directory, 'policies.json')).entries;
    const receipt = json(directory === original ? 'target/frozen-verify' + v + '.json' : stage + '/verify' + v + '.json');
    assert.equal(receipt.wasm_sha256, wasm);
    assert.equal(data.wasmSha256, wasm);
    assert.equal(build.target, 'wasm64-unknown-unknown');
    assert.deepEqual(build.features, []);
    assert.deepEqual(build.feature_options, []);
    for (const output of data.outputs) {
      assert.ok(output.path.startsWith(resolve(directory) + '/rangeswap.'));
      assert.equal(sha(output.path), output.sha256);
    }
    const selected = Object.fromEntries(policies.map(row => [row.scope, row.identity]));
    assert.equal(Object.keys(selected).length, 26);
    assert.equal(selected[compiler], receipt.compiler.identity);
    assert.equal(selected[compiler], receipt.compiler.raw);
    delete selected[compiler];
    images[label] = {wasm, manifest: sha(manifest), identity: receipt.compiler.identity,
      remaps: build.rustflags.filter(flag => flag.startsWith('--remap-path-prefix='))};
    const normal = build.rustflags.filter(flag => !flag.startsWith('--remap-path-prefix='));
    const reference = json(file('../../target/candidate8', 'manifest.json')).canonicalBuild;
    assert.deepEqual(normal, reference.rustflags.filter(flag => !flag.startsWith('--remap-path-prefix=')));
    const baseline = json(file('../../target/candidate8','policies.json')).entries;
    assert.deepEqual(selected, Object.fromEntries(baseline.filter(r => r.scope !== compiler).map(r => [r.scope, r.identity])));
    if (label === 'rebuilt9') assert.equal(build.compatibility.upgrade_from.sha256, images.rebuilt8.manifest);
  }
}
assert.equal(new Set(Object.values(images).map(x => x.wasm)).size, 4);
assert.notEqual(images.original8.identity, images.original9.identity);
assert.equal(images.rebuilt8.identity, images.rebuilt9.identity);
assert.deepEqual(images.rebuilt8.remaps, images.rebuilt9.remaps);
const checks = [];
for (const [name, old, next, rejection] of [
  ['same8b','original8','original8',false],
  ['same9b','original9','original9',false],
  ['rollback89','original8','original9',true],
  ['same-source8','original8','rebuilt8',true],
  ['original8-rebuilt9','original8','rebuilt9',true],
  ['aligned89','rebuilt8','rebuilt9',false],
]) {
  const path = join(stage, name + '.json');
  const report = json(path);
  const [row] = report.stages;
  assert.equal(report.status, 'PASS');
  assert.equal(report.stages.length, 1);
  assert.equal(row.verified, true);
  assert.equal(report.scenario.sha256, scenario);
  assert.equal(report.baseline.sha256, images[old].manifest);
  assert.equal(row.candidate.sha256, images[next].manifest);
  assert.equal(row.preflight.baseline.wasm_sha256, images[old].wasm);
  assert.equal(row.preflight.candidate.wasm_sha256, images[next].wasm);
  assert.equal(row.preflight.status, rejection ? 'compiler-policy-mismatch' : 'compiler-policy-match');
  assert.ok(row.check.includes('20 original Rechain blocks verified. Old-client withdrawal paid once.'));
  assert.ok(row.check.endsWith(ledger));
  if (rejection) {
    assert.match(row.rejection, /root catalog rejected/);
    assert.equal(row.stableUnchanged, true);
    assert.match(row.check, /^Rejection preserved old image and dispatch pause/);
  } else {
    assert.equal(row.rejection, undefined);
    assert.match(row.check, /^KEEP retained both client views/);
  }
  checks.push({name, old, next, result: rejection ? 'rejected-and-restored' : 'kept', receipt: sha(path)});
}
assert.equal(readFileSync(stage + '/against-original8.exit', 'utf8').trim(), '1');
assert.match(readFileSync(stage + '/against-original8.log', 'utf8'), /KEEP policy compiler\/wasm64-unknown-unknown did not match/);
assert.ok(!existsSync(file(stage + '/against-original8', 'manifest.json')));
console.log(JSON.stringify({scenario, ledger, images, checks}, null, 2));
