// Canonical evidence omits the per-run absolute paths and scheduler metrics.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync as read} from 'node:fs';
import {join} from 'node:path';

const sha = path => createHash('sha256').update(read(path)).digest('hex');
const dir = process.argv[2];
const file = name => join(dir, name);
const log = name => read(file(name + '.log'), 'utf8');
const pool = sha('target/candidate13/rangeswap.wasm');
const registry = sha('target/reg13-strict/final/build/registry.wasm');
const pocketIc = sha(process.env.POCKET_IC_BIN);
const reports = {};
for (const name of ['recovery', 'consent', 'retirement', 'wallet', 'replacement']) {
  const row = JSON.parse(read(file(name + '.json')));
  assert.equal(row.status, 'PASS');
  assert.equal(row.assertionsPassed, true);
  assert.equal(row.installedWasmSha256, name === 'replacement' ? registry : pool);
  assert.equal(row.scenario.sha256, sha(row.scenario.path));
  assert.equal(row.artifact.sha256, sha(row.artifact.path));
  assert.equal(row.pocketIc.sha256, pocketIc);
  reports[name] = row.scenario.sha256;
}
const matches = [...log('replacement').matchAll(/Verified both return blocks (\S+) (\d+)n (\d+)n net each (\d+)n/g)];
assert.equal(matches.length, 3);
assert.match(log('replacement'), /Verified V4 same-pair replacement with both generations funded/);
assert.equal(log('recovery').match(/Verified staged return at DFINITY ledger and archive block 3/g)?.length, 2);
assert.equal(log('wallet').match(/Wallet verified DFINITY block 3 before and after archive delegation/g)?.length, 2);
const transfers = matches.map(([,ledger,old,fresh,net], i) =>
  [i === 2 ? 'foreign' : 'pair' + i, ledger, +old, +fresh, +net]);
console.log(JSON.stringify({
  scope:'J5 and J22, local PocketIC fresh installs', status:'PASS', pool, registry, pocketIc,
  fixture:sha('target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'),
  dfinity:sha('target/official/2026-03-09-ic-icrc1-ledger.wasm.gz'),
  inputs:sha(new URL('./inputs.sha256', import.meta.url)), scenarioSha256:reports,
  replacement:'Six lost replies reconciled. Each pool rejected the other pool’s block. Dust remained staged.',
  columns:'asset, local ledger, retired block, fresh block, net per 100 gross',
  transfers,
}, null, 2));
