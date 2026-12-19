import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Read-only verification. This checks local report bindings, not a network attestation.
const base = fileURLToPath(new URL('../../../', import.meta.url));
const dir = 'services/receipts/build11/';
const text = path => readFileSync(resolve(base, path), 'utf8');
const json = path => JSON.parse(text(path));
const describe = path => {
  const b = readFileSync(resolve(base, path));
  return {path, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex')};
};
const pre = describe(dir + 'pre.sha256');
assert.equal(pre.sha256, '8df9ce37420bd1f58dd3e3eb13e40d1d2ee39e54fd3fe9b0eae2220a0dc45a35');
const inputs = {};
for (const line of text(pre.path).trim().split('\n')) {
  const [hash, path] = line.split('  ');
  assert.equal(describe(path).sha256, hash, path);
  inputs[path] = hash;
}
for (const file of ['scenario.mjs', 'certified.mjs', 'client.mjs']) {
  const src = 'services/receipts/' + file;
  assert.equal(describe(dir + 'current/' + src).sha256, inputs[src]);
}
const ledgers = ['2026-03-09', '2026-02-02'].map(tag => {
  const p = 'target/official/' + tag + '-';
  const lines = text(p + 'SHA256SUMS').trim().split('\n').map(l => l.split(/\s+/).reverse());
  const sums = Object.fromEntries(lines);
  for (const asset of ['ledger.did', 'ic-icrc1-ledger.wasm.gz']) assert.equal(sums[asset], inputs[p + asset]);
  return {tag, sums: inputs[p + 'SHA256SUMS'], ledger: inputs[p + 'ic-icrc1-ledger.wasm.gz'],
    archive: sums['ic-icrc1-archive.wasm.gz']};
});
const logObject = (log, key) => {
  const rows = log.split('\n').filter(l => l.startsWith(key + ' '));
  assert.equal(rows.length, 1);
  return JSON.parse(rows[0].slice(key.length + 1));
};
const rows = [];
for (const [run, expectedHash] of Object.entries({
  'fresh-official': '2f5c42f13385bc5204bbb124599669132a1507e236e7ceb52e0e6c7b8b81710b',
  'fresh-receipts': '68a774a2478ab06a3c26f594f5fcc5a1ccaf7340936c45868f436f3cb93f06c9',
  'seeded-official': '389a53e8968e2613890072f8c2f4ac374eb69ba676278c67cff41ddcb082029f',
  'seeded-receipts': '68fe620c949534ac0edc56d3facec002078473732fbc4e2b80d78e52dbfcb18a',
  'activated-official': '69d75a8d54872158f3e36887433440cd9773394566dd69ec318fe86393acd7fd',
  'activated-receipts': 'ecc81ec59ddb8da88384a9b5940d37cb76ce7a1c5f602294523e881744cc5294',
  'trial1-official': '536b8b89ef6a09260e811560a3b600aedfcd3db9a41f056e90b6bee97f52bb84',
})) {
  const trial = run.startsWith('trial1-'), activated = run.startsWith('activated-');
  const seeded = run.startsWith('seeded-'), receipts = run.endsWith('-receipts');
  const passed = seeded || activated;
  const file = dir + run;
  const report = describe(file + '.json');
  assert.equal(report.sha256, expectedHash);
  const r = json(report.path);
  assert.equal(r.status, passed ? 'PASS' : 'FAIL');
  assert.equal(r.assertionsPassed, passed);
  assert.equal(text(file + '.exit').trim(), passed ? '0' : '1');
  const artifact = seeded ? 'target/plan11-integrated/build/' : 'target/candidate11/';
  const manifest = describe(artifact + 'rangeswap.manifest.json');
  const wasm = describe(artifact + 'rangeswap.wasm');
  const m = json(manifest.path);
  assert.equal(m.wasmSha256, wasm.sha256);
  assert.equal(r.installedWasmSha256, wasm.sha256);
  assert.equal(m.sourceUnchangedDuringBuild, true);
  assert.deepEqual(m.features, seeded ? ['local-fixtures'] : []);
  assert.deepEqual(r.artifact, {...manifest, path: resolve(base, manifest.path)});
  const pocket = '/home/devbox/.local/bin/pocket-ic';
  assert.equal(r.pocketIc.path, pocket);
  assert.equal(r.pocketIc.sha256, inputs[pocket]);
  const scenario = describe(trial ? dir + 'trial1-source.mjs' : activated ? file + '.mjs' :
    receipts ? dir + 'current/services/receipts/scenario.mjs' : 'test/official/scenario.mjs');
  const recorded = trial ? dir + 'activated-official.mjs' : scenario.path;
  assert.deepEqual(r.scenario, {...scenario, path: resolve(base, recorded)});
  const log = text(file + '.log');
  const row = {run, status: r.status, report, scenario, manifest, wasm, features: m.features,
    log: describe(file + '.log'), submitted: r.ticks.submitted};
  if (!passed) {
    const expected = trial ? /1 !== 0/ : /does not export method configure/;
    assert.match(r.error, expected);
    assert.match(log, expected);
    row.note = trial ? 'Superseded harness passed a burn minimum to mint. Trial source retained separately.'
      : 'Original fixture-only configure method absent from the fresh image.';
  } else {
    const journey = logObject(log, 'Official ICRC ledgers');
    assert.equal(journey.pool, wasm.sha256);
    assert.deepEqual(journey.releases, ledgers.map(({archive, ...x}) => x));
    assert.deepEqual(journey.ledgerBlocks, [14, activated ? 4 : 3]);
    assert.equal(journey.heldAfterForeignReceipt, 198);
    row.journey = journey;
    if (activated) {
      row.start = logObject(log, 'Activated empty pool');
      assert.deepEqual(row.start.initialInventory, [0, 0]);
      assert.deepEqual(row.start.initialVaults, [0, 0]);
      assert.equal(row.start.pool, wasm.sha256);
    }
    if (receipts) {
      row.recovery = logObject(log, 'Certified recovery');
      assert.deepEqual(row.recovery, {pool: wasm.sha256, index: 5, credit: 100, replay: false, controls: 22, archivedA: 10});
      if (activated) assert.ok(log.includes('Verified February archive ' + ledgers[1].archive));
      const journal = activated ? 'target/checkpoint-RlrtOu/xi2pc-dl777-77777-aaaaq-cai-8-0'
        : 'current/services/receipts/target/checkpoint-3sbVx2/xbze6-vd777-77777-aaaba-cai-8-0';
      row.saved = describe(dir + journal);
      const saved = json(row.saved.path);
      assert.match(saved.key, /\/8\/0$/);
      assert.equal(saved.tip.index, '10');
      assert.deepEqual(saved.hints, ['5']);
    }
  }
  rows.push(row);
}
assert.match(text(dir + 'value-tests.log'), /pass 9\n.*fail 0/);
console.log(JSON.stringify({pre, inputs, ledgers, unitTests: describe(dir + 'value-tests.log'), rows}, null, 2));
