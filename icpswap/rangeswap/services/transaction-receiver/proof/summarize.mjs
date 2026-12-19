// Read-only local report summarizer. Keep the final checked directory and
// the pinned artifacts together. This does not execute any report commands.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const read=file=>readFileSync(file,'utf8');
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const dir='target/checked/';
const report=JSON.parse(read(dir+'report.json'));
assert.equal(report.status,'checks-passed');
assert.equal(report.skipped.length,0);
for(const [path,expected] of Object.entries(report.inputs)) assert.equal(digest(path),expected,path);
for(const line of read('proof/dependencies.sha256').trimEnd().split('\n')) {
  const [expected,path]=line.split('  ');
  assert.equal(digest(path),expected,path);
}
const checks=report.checks.map(({name,status,distinctStates,witnesses})=>({
  name,status,distinctStates,witnesses,
}));
assert.equal(checks.filter(c=>c.status==='fault-detected').length,9);
assert.match(read(dir+'receiver.log'),/pass 14\b/);

function local(name,version) {
  const test=JSON.parse(read(dir+name+'.json'));
  assert.equal(test.status,'PASS');
  const stage=test.stages?.[0];
  const manifestSha256=digest('../../target/'+version+'/rangeswap.manifest.json');
  const wasmSha256=digest('../../target/'+version+'/rangeswap.wasm');
  assert.equal(stage?.verified??test.assertionsPassed,true);
  assert.equal((stage?.candidate??test.artifact).sha256,manifestSha256);
  assert.equal(stage?.preflight.candidate.wasm_sha256??test.installedWasmSha256,wasmSha256);
  assert.equal(test.scenario.sha256,report.inputs[stage?'upgrade.mjs':'scenario.mjs']);
  if(stage) {
    assert.equal(stage.preflight.baseline.wasm_sha256,digest('../../target/candidate12/rangeswap.wasm'));
    assert.equal(test.baseline.sha256,digest('../../target/candidate12/rangeswap.manifest.json'));
  }
  const lines=read(dir+name+'.log').split('\n');
  const {fixture,measurements}=JSON.parse(lines.find(line=>line.startsWith('{"fixture":')));
  assert.equal(fixture,stage?'KEEP':'fresh');
  const first=measurements.findIndex(m=>m.method==='delete_synced_data');
  const pull=measurements[first-1],ack=measurements[first];
  assert.equal(pull.method,'read_transactions');
  assert.equal(pull.count,100);
  assert.equal(ack.count,100);
  const retry=measurements.find((m,i)=>i>first && m.method===ack.method);
  assert.equal(retry.count,100);
  assert.equal(retry.request,ack.request);
  const idle=measurements.find(m=>m.method===pull.method && m.count===1);
  assert.ok(idle);
  return {version,manifestSha256,wasmSha256,baselineSha256:stage?.preflight.baseline.wasm_sha256,
    reportSha256:digest(dir+name+'.json'),logSha256:digest(dir+name+'.log'),
    pocketIcSha256:test.pocketIc.sha256,ticks:test.ticks,
    pullAndFirstAckCycles:pull.cycles+ack.cycles,pull,ack,retry,idle};
}

console.log(JSON.stringify({
  scope:'Local PocketIC only. Private receiver, 107 rows on each fixture, two controller identities, dropped ACK reply, unchanged financial snapshot.',
  limits:'Finite model and sampled implementation runs. Honest authenticated host and source, private durable storage and no external rollback. No remote deployment, universal correspondence or throughput claim.',
  samples:'Pool balance deltas in cycles. Count is rows, request and reply are Wire bytes. The retry repeats the 100-row ACK. The idle poll overlaps one saved row.',
  tools:{node:process.versions.node,sqlite:process.versions.sqlite,cliSha256:report.cliSha256,
    tlcJarSha256:digest(process.env.TLC_JAR)},
  proof:{status:report.status,implementation:report.implementation,qualified:report.qualified,
    reportSha256:digest(dir+'report.json'),checks},
  fresh:local('installed','candidate13'),upgrade:local('upgraded','upgrade1213'),
  inputs:report.inputs,
},null,2));
