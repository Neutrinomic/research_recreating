// Read-only corroboration. Do not execute artifacts or load code from paths
// contained in a receipt. The approved files are fixed independently here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {versions} from './checks.mjs';

const read=path=>readFile(path);
const parse=async path=>JSON.parse(await read(path));
const hash=async path=>createHash('sha256').update(await read(path)).digest('hex');
const forbidden=['batchSetPoolIcrc28TrustedOrigins','batchAddPoolControllers','batchRemovePoolControllers',
  'setIcrc28TrustedOrigins','icrc28_trusted_origins'];
const manifests={};
for(const [kind,base] of [
  ['pool','../../target/candidate13/rangeswap'],
  ['v3','../../target/reg12-strict/final/build/registry'],
  ['v4','../../target/reg13-strict/final/build/registry']
]) {
  const manifest=await parse(base+'.manifest.json');
  manifests[kind]=await hash(base+'.manifest.json');
  assert.equal(manifest.wasmSha256,versions[kind]);
  assert.deepEqual(manifest.canonicalBuild.features,[]);
  for(const suffix of ['.wasm','.inspect.json','.wire.json','.wire.ts','.wire.runtime.mjs','.wire.codec.mjs']) {
    const path=base+suffix;
    const matches=manifest.outputs.filter(item=>item.path.endsWith('/'+path.split('/').at(-1)));
    assert.equal(matches.length,1);
    assert.equal(await hash(path),matches[0].sha256);
  }
  assert.equal(await hash(base+'.wasm'),versions[kind]);
  const {raw_methods}=await parse(base+'.inspect.json');
  const {methods}=await parse(base+'.wire.json');
  assert.equal(raw_methods.icrc10_supported_standards,'query');
  assert.equal(raw_methods.icrc21_canister_call_consent_message,'update');
  const exported=new Set([...Object.keys(raw_methods),...methods.map(m=>m.name)]);
  for (const absent of forbidden) assert.ok(!exported.has(absent),kind+' '+absent);
  assert.ok(exported.has(kind==='pool'?'submit':'execute_batch'));
}
assert.equal(manifests.pool,versions.poolManifest);
const dir=process.argv[2];
const scenario=await hash('scenario.mjs');
const host='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4';
for (const name of ['fresh','keep']) {
  const result=await parse(join(dir,name+'.json'));
  assert.equal(result.status,'PASS');
  assert.equal(result.pocketIc.sha256,host);
  assert.equal(result.scenario.sha256,scenario);
  if(name==='fresh') {
    assert.equal(result.artifact.sha256,manifests.v4);
    assert.equal(result.installedWasmSha256,versions.v4);
    assert.equal(result.assertionsPassed,true);
  } else {
    assert.equal(result.baseline.sha256,manifests.v3);
    assert.equal(result.stages.length,1);
    const [stage]=result.stages;
    assert.equal(stage.candidate.sha256,manifests.v4);
    assert.equal(stage.preflight.baseline.wasm_sha256,versions.v3);
    assert.equal(stage.preflight.candidate.wasm_sha256,versions.v4);
    assert.equal(stage.preflight.status,'compiler-policy-match');
    assert.equal(stage.verified,true);
    assert.equal(stage.rejection,undefined);
    assert.match(stage.check,/One gross withdrawal of 100 with fee [23] paid once at block [0-9]+\.$/);
  }
  const lines=(await read(join(dir,name+'.log'))).toString('utf8').split('\n');
  const rows=lines.filter(x=>x.startsWith('BOUNDARY ')).map(x=>JSON.parse(x.slice(9)));
  const registries=name==='fresh'?[versions.v4]:[versions.v3,versions.v4];
  assert.deepEqual(rows,registries.map(registry=>({registry,pool:versions.pool,tiers:[3000,500],
    calls:16,direct:12,getters:6,unsupportedConsent:6,ownerGross:100,unchanged:true})));
  assert.equal(lines.filter(x=>/^EXIT .*paid once at block [0-9]+\.$/.test(x)).length,1);
}
console.log('Pinned clients and raw methods checked. Both local reports and three observation groups matched.');
