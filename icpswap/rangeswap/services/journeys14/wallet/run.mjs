// Local PocketIC replay. Copy the reviewed inputs before changing image
// references. Historical tests, clients and wallet journals stay in place.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const label = process.argv[2];
assert.match(label ?? '', /^[a-z0-9][a-z0-9-]{0,40}$/, 'Supply a new local run name');
const out = join(here, 'target', label), work = join(out, 'fixture');
const sha = data => createHash('sha256').update(data).digest('hex');
const digest = file => sha(readFileSync(file));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const save = (path, data) => writeFileSync(path, data, {flag: 'wx'});
const encode = item => JSON.stringify(item, null, 2) + '\n';
const lock = join(here, 'inputs.json');
const inputs = json(lock);
assert.equal(digest(lock), '92081d74235011fd2a66d3fe518b71a178da398132728c8594ac6c9fc79b7304');
const pool = 'target/candidate14/rangeswap';
const registry = 'target/reg14-strict/final/build/registry';
const ledger = 'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm';
const poolHash = inputs[pool + '.wasm'], registryHash = inputs[registry + '.wasm'];
const poolManifest = inputs[pool + '.manifest.json'];
const suites = ['liquidity-client', 'creator', 'creator/growth', 'creator/exit12'];
const cases = {
  handoff: 'creator/candidate9/handoff.mjs',
  funding: 'liquidity-client/scenario.mjs',
  positions: 'liquidity-client/positions-scenario.mjs',
  replacement: 'liquidity-client/replacement-scenario.mjs',
  creator: 'creator/entry13.mjs',
  authorization: 'creator/candidate9/entry13.mjs',
  indexed: 'creator/growth/entry13.mjs',
  recovery: 'creator/exit12/entry13.mjs',
  consent: 'registry/test/consent.mjs',
};

assert.ok(process.env.POCKET_IC_BIN, 'Use the reviewed local PocketIC executable');
const env = {...process.env, RANGESWAP_POOL_DIR: dirname(join(root, pool)) + '/', TMPDIR: join(out, 'tmp')};
mkdirSync(join(here, 'target'), {recursive: true});
mkdirSync(out);
mkdirSync(env.TMPDIR);
function command(name, program, args) {
  const result = spawnSync(program, args, {cwd: here, env, encoding: 'utf8', maxBuffer: 8 << 20});
  const log = join(out, name + '.log');
  save(log, (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Inspect ' + log);
  return result.stdout;
}

for (const [file, hash] of Object.entries(inputs)) {
  const bytes = readFileSync(join(root, file));
  assert.equal(sha(bytes), hash, file);
  mkdirSync(dirname(join(work, file)), {recursive: true});
  save(join(work, file), bytes);
}
for (const folder of ['test', 'services/registry/test', 'services/liquidity-client', 'services/creator']) {
  const directory = join(root, folder, 'node_modules');
  const versions = json(join(work, folder, 'package.json')).dependencies;
  for (const [pkg, version] of Object.entries(versions)) {
    assert.equal(json(join(directory, pkg, 'package.json')).version, version, folder + '/' + pkg);
  }
  symlinkSync(directory, join(work, folder, 'node_modules'), 'dir');
}
mkdirSync(join(work, 'services/liquidity-client/target'));
const cli = command('cli', 'cdk-rsx', ['--version']).trim();
assert.equal(cli, 'cdk-rsx-cli 0.1.5');
// The C14 compiler root has been restored to C13. Check the original
// C14 verification and all archived bytes without editing that root.
const ownerActivity = join(root, 'services/owner-activity');
const audit = join(ownerActivity, 'verify_archive.py');
assert.equal(digest(audit), 'bb66544144e5ede5e420fdfbd8cfcd450c2ceef11088f47a39c690757c60a18c');
const archive = command('pool-archive', 'python3', ['-I', '-B', audit, '--archive-only',
  '--logs', join(ownerActivity, 'target/build-a663kpx2')]);
assert.equal(sha(archive), '6a48ccd1823b08792e7436de154f9d49e9547ac523f4af3ab1a612b8aed1e12a');
assert.equal(JSON.parse(archive).candidate.manifest, poolManifest);
assert.equal(JSON.parse(archive).candidate.wasm, poolHash);
for (const [key, file] of Object.entries({registry})) {
  const manifest = join(root, file + '.manifest.json');
  const check = JSON.parse(command(key, 'cdk-rsx', ['verify', manifest]));
  assert.equal(check.wasm_sha256, inputs[file + '.wasm']);
  assert.equal(check.manifest, manifest);
}

// Each edit identifies one reviewed literal. Preserve the client code and
// the sequence of assertions, including the independent creator byte checks.
const creator = join(work, 'services/creator');
function adapt(input, output, replacements) {
  let text = readFileSync(join(creator, input), 'utf8');
  const assertions = text.match(/assert\.[a-zA-Z]+/g);
  for (const [from, to] of replacements) {
    assert.equal(text.split(from).length, 2, input + ' pin ' + from);
    text = text.replace(from, to);
  }
  assert.deepEqual(text.match(/assert\.[a-zA-Z]+/g), assertions);
  save(join(creator, output), text);
}
adapt('scenario.mjs', 'entry13.mjs', [
  ['0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b', poolHash],
  ['4ec430e8d6c8e2e1707836be1cddde4a3d0abd4e042d56dfaebbafa79d91a826', registryHash],
  ['b8fe213c43e466f603d19b3b67a7f4d9b714ad8667ab67ba80a52f6fbde39e12', poolManifest],
  ["fileURLToPath(new URL('../../target/candidate8/',import.meta.url))", 'process.env.RANGESWAP_POOL_DIR'],
]);
adapt('growth/scenario.mjs', 'growth/entry13.mjs', [
  ['562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1', poolHash],
  ['2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5', poolManifest],
  ['2030b9d5e6ec589c4276354910983f7c1dee665570ed647bdb52870ae83d1730', registryHash],
]);
adapt('exit12/scenario.mjs', 'exit12/entry13.mjs', [
  ['14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a', poolHash],
  ['617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb', registryHash],
]);
const locations = [
  ['target/candidate9/', 'target/candidate14/'],
  ['target/registry/main9/build/', 'target/reg14-strict/final/build/'],
];
const pins = {};
for (const [name, old] of Object.entries(json(join(creator, 'candidate9/pins.json')))) {
  const updated = locations.reduce((s, [a, b]) => s.replace(a, b), name);
  const path = join('services/creator/candidate9', updated);
  if (name === updated && path !== 'services/registry/test/rehearse.mjs') assert.equal(inputs[path], old, path);
  assert.ok(inputs[path], path);
  pins[updated] = inputs[path];
}
save(join(creator, 'candidate9/pins13.json'), encode(pins));
adapt('candidate9/verify.mjs', 'candidate9/verify13.mjs', [...locations, ['./pins.json', './pins13.json']]);
adapt('candidate9/scenario.mjs', 'candidate9/entry13.mjs', [
  ['./verify.mjs', './verify13.mjs'],
  ["fileURLToPath(new URL('../../../target/candidate9/',import.meta.url))", 'process.env.RANGESWAP_POOL_DIR'],
  ['Candidate9 and main9', 'Candidate14 and registry V5'],
]);

save(join(creator, 'candidate9/handoff.mjs'), readFileSync(join(here, 'handoff.mjs')));
const summary = {status: 'PASS', pool: poolHash, registry: registryHash, ledger: inputs[ledger],
  node: process.version, cli, pocketIC: digest(env.POCKET_IC_BIN),
  driver: digest(fileURLToPath(import.meta.url)), inputs: digest(lock), unit: {}, installed: {}};
for (const suite of suites) {
  const log = command('unit-' + suite.replace('/', '-'), process.execPath,
    ['--test', '--test-reporter=tap', join(work, 'services', suite, 'client.test.mjs')]);
  const tests = Number(log.match(/^# tests (\d+)$/m)?.[1]);
  assert.ok(tests > 0 && log.includes('# pass ' + tests + '\n'));
  summary.unit[suite] = tests;
}
for (const [name, scenario] of Object.entries(cases)) {
  const script = join(work, 'services', scenario);
  const file = join(out, name + '.json');
  const log = command(name, 'cdk-rsx', ['test', '--artifact', join(root, registry + '.manifest.json'),
    '--scenario', script, '--output', file]);
  const report = json(file);
  assert.equal(report.status, 'PASS');
  assert.equal(report.assertionsPassed, true);
  assert.equal(report.pocketIc.sha256, summary.pocketIC);
  assert.equal(report.installedWasmSha256, registryHash);
  assert.equal(report.artifact.sha256, inputs[registry + '.manifest.json']);
  assert.equal(report.scenario.sha256, digest(script));
  summary.installed[name] = report.scenario.sha256;
  if (['handoff', 'funding', 'positions', 'replacement'].includes(name)) {
    const line = log.split('\n').find(s => s.startsWith('Wallet ') && s.includes('verified {'));
    const {poolWasm, ...facts} = JSON.parse(line.slice(line.indexOf('{')));
    assert.equal(poolWasm, poolHash);
    summary[name] = facts;
  }
  console.log('PASS', name);
}
save(join(out, 'evidence.json'), encode(summary));
console.log('Replayed all wallet scenarios in', out);
