import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {releases, verified} from '../../../test/official/release.mjs';

const root = new URL('../../../', import.meta.url);
const dir = 'services/receipts/registered/';
const read = file => readFile(new URL(file, root));
const hash = data => createHash('sha256').update(data).digest('hex');
async function ref(file) {
  const blob = await read(file);
  return {bytes:blob.length,sha256:hash(blob),path:fileURLToPath(new URL(file,root))};
}
async function image(name, pin) {
  const reference = await ref(name + '.manifest.json');
  assert.equal(reference.sha256, pin);
  const manifest = JSON.parse(await readFile(reference.path));
  const wasm = hash(await read(name + '.wasm'));
  assert.equal(wasm, manifest.wasmSha256);
  for (const ext of ['wire.ts','wire.runtime.mjs','wire.codec.mjs','wire.json']) {
    const item = await ref(name + '.' + ext);
    const found = manifest.outputs.find(out=>out.path===item.path);
    assert.equal(found.sha256, item.sha256);
    assert.equal(found.bytes, item.bytes);
  }
  return {wasm, reference};
}
const pool = await image('target/candidate11/rangeswap',
  'd4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64');
const registry = await image('target/reg11-strict/release/build/registry',
  '32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739');
const fixture = hash(await read('target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'));
assert.equal(fixture,'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b');
const ledgerHashes = [];
for (const release of releases) {
  const {wasm,archiveHash} = await verified(release);
  ledgerHashes.push({tag:release.tag, ledger:hash(wasm),archiveHash});
}
const inputs = {};
for (const file of [
  'test/official/release.mjs','test/rehearse.mjs','test/chunked.mjs','peers/ledger/idl.mjs',
  'services/fees/test/registry.mjs','services/registry/test/rehearse.mjs',
  'services/registry/test/wallet.mjs','services/standard-review/review.mjs',
  'services/receipts/certified.mjs','services/receipts/client.mjs','services/receipts/package-lock.json',
  'services/registry/test/package-lock.json','services/fees/test/package-lock.json',
  'services/standard-review/package-lock.json','test/package-lock.json','tools/registered_ledgers.py',
]) inputs[file] = hash(await read(file));
const tests = {};
for (const name of ['official','receipts','route']) {
  const prefix = dir+'target/'+name;
  const report = await read(prefix+'.json');
  const log = await read(prefix+'.log');
  const row = JSON.parse(report);
  const source = await ref(dir+name+'.mjs');
  const expected = name==='route' ? registry : pool;
  assert.equal(row.status,'PASS');
  assert.equal(row.assertionsPassed,true);
  assert.equal(row.pocketIc.sha256,'9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4');
  assert.deepEqual(row.scenario,source);
  assert.deepEqual(row.artifact, expected.reference);
  assert.equal(row.installedWasmSha256,expected.wasm);
  const entry = label => {
    const lines = log.toString().split('\n').filter(line=>line.startsWith(label+' '));
    assert.equal(lines.length,1);
    return JSON.parse(lines[0].slice(label.length + 1));
  };
  const joined = {pool:pool.wasm,registry:registry.wasm,creation:'9'};
  if (name==='route') {
    assert.deepEqual(entry('STANDARD'),{...joined,ledger:releases[0].ledger,stagingCredit:98,pullCredit:100,
      newAllowance:102,wallet:9794,vault:198,reservedOther:70,admissionCalls:3,retries:0});
  } else {
    assert.deepEqual(entry('REGISTERED_ICRC'),{...joined,priceLedger:fixture});
    assert.deepEqual(entry('Official ICRC ledgers'),{pool:pool.wasm,releases,ledgerBlocks:[14,4],heldAfterForeignReceipt:198});
    if (name==='receipts') {
      assert.deepEqual(entry('Certified recovery'),{pool:pool.wasm,index:5,credit:100,replay:false,controls:22,archivedA:10});
      assert.ok(log.toString().includes('Verified February archive '+ledgerHashes[1].archiveHash));
    }
  }
  tests[name]={report:hash(report),log:hash(log),scenario:source.sha256,submittedTicks:row.ticks.submitted};
}
console.log(JSON.stringify({pool:pool.wasm,registry:registry.wasm,fixture,ledgerHashes,inputs,tests},null,2));
