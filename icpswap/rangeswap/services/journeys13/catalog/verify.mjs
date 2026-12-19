// Read-only by default. --replay launches only the local RSX runner and PocketIC.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';

assert.ok(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--replay'),
  'Usage: node verify.mjs [--replay]');
const here=import.meta.dirname, root=resolve(here,'../../..');
const file=path=>readFileSync(path,'utf8');
const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=path=>sha(readFileSync(path));
const receipt=join(here,'evidence.json');
assert.equal(digest(receipt),'f36bff7573bb608e92ee8878322a11d8c6d644ed0c1e868b58f3d8fe735d5b27');
const evidence=JSON.parse(file(receipt));
const {artifacts:{pool,registry,catalog},ledger,tools,runs}=evidence;
const manifest=image=>join(root,image.path+'.manifest.json');
const scenarios={
  registry:'services/index/test/registry.mjs',
  discovery:'services/index/test/discovery.mjs',
  consent:'services/index/test/consent.mjs',
  reactor:'services/journeys13/catalog/reactor.mjs',
};
const tests=['test','services/index/test','services/registry/test'];
const inputs=[...Object.values(scenarios),'services/index/discovery.mjs','services/index/test/rehearse.mjs',
  'services/registry/test/rehearse.mjs','services/registry/test/wallet.mjs','test/rehearse.mjs',
  'test/chunked.mjs','peers/ledger/idl.mjs',...tests.flatMap(d=>[d+'/package.json',d+'/package-lock.json'])].sort();

function checkInputs() {
  const sources=Object.fromEntries(inputs.map(path=>[path,digest(join(root,path))]));
  assert.equal(sha(JSON.stringify(sources)),evidence.inputs,'source, scenario or dependency lock drift');
  assert.equal(digest(join(root,'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm')),ledger);
  for (const image of [pool,registry,catalog]) {
    const path=manifest(image);
    assert.equal(digest(path),image.manifest,path);
    const m=JSON.parse(file(path));
    assert.deepEqual(m.canonicalBuild.features,[]);
    assert.equal(m.wasmSha256,image.wasm);
    assert.equal(digest(join(root,image.path+'.wasm')),image.wasm);
    for (const output of m.outputs) {
      assert.equal(dirname(output.path),dirname(path));
      const data=readFileSync(output.path);
      assert.equal(data.length,output.bytes,output.path);
      assert.equal(sha(data),output.sha256,output.path);
    }
  }
}

function record(path) {
  const data=readFileSync(path);
  return {path,bytes:data.length,sha256:sha(data)};
}
function single(lines,prefix) {
  const matches=lines.filter(line=>line.startsWith(prefix));
  assert.equal(matches.length,1,prefix);
  return matches[0].slice(prefix.length);
}
function validate(name,report,log) {
  const keep=name==='reactor';
  assert.equal(report.status,'PASS');
  assert.deepEqual(report.scenario,record(join(root,scenarios[name])));
  assert.equal(report.pocketIc.sha256,tools.pocketIc);
  assert.ok(report.ticks.submitted>0 && report.ticks.asynchronous===report.ticks.completed);
  const primary=record(manifest(catalog));
  if (keep) {
    assert.deepEqual(report.baseline,primary);
    assert.equal(report.stages.length,1);
    const [stage]=report.stages;
    assert.equal(stage.step,1);
    assert.equal(stage.verified,true);
    assert.deepEqual(stage.candidate,primary);
    assert.equal(stage.preflight.status,'compiler-policy-match');
    for (const image of [stage.preflight.baseline,stage.preflight.candidate]) {
      assert.equal(image.manifest,primary.path);
      assert.equal(image.wasm_sha256,catalog.wasm);
    }
  } else {
    assert.deepEqual(report.artifact,primary);
    assert.equal(report.installedWasmSha256,catalog.wasm);
    assert.equal(report.assertionsPassed,true);
  }
  const lines=log.trim().split(/\r?\n/);
  assert.deepEqual(JSON.parse(single(lines,'CATALOG_PEERS ')),{registry:registry.wasm,ledger});
  const prefixes={
    registry:'Activation, competing callers, registry, authority, and retirement verified. ',
    discovery:'DISCOVERY_POOL_SHA256 ',consent:'CONSENT_POOL_SHA256 ',reactor:'CATALOG13_POOL_SHA256 ',
  };
  assert.equal(single(lines,prefixes[name]),pool.wasm);
  if (keep) assert.deepEqual(JSON.parse(single(lines,'CATALOG13_RESULT ')),evidence.result);
}

function checkReports(dir,original) {
  for (const name of Object.keys(scenarios)) {
    const base=join(dir,name);
    const report=JSON.parse(file(base+'.json')), log=file(base+'.log');
    if (original) {
      assert.equal(digest(base+'.json'),runs[name].report);
      assert.equal(digest(base+'.log'),runs[name].log);
      assert.equal(report.ticks.submitted,runs[name].submitted);
      assert.equal(runs[name].mode,name==='reactor'?'KEEP':'fresh');
    }
    validate(name,report,log);
    if (original && name==='reactor') {
      const bad=structuredClone(report);
      bad.stages[0].verified=false;
      assert.throws(()=>validate(name,bad,log),assert.AssertionError);
      for (const key of Object.keys(evidence.result)) {
        const changed=log.replace(/^CATALOG13_RESULT .+$/m,'CATALOG13_RESULT '+JSON.stringify({...evidence.result,[key]:null}));
        assert.throws(()=>validate(name,report,changed),assert.AssertionError);
      }
    }
  }
}
function replay() {
  const bin=resolve(process.env.POCKET_IC_BIN || join(homedir(),'.local/bin/pocket-ic'));
  assert.equal(digest(bin),tools.pocketIc);
  const cli=process.env.RSX_BIN || 'cdk-rsx';
  const env={...process.env,POCKET_IC_BIN:bin,RANGESWAP_POOL_DIR:dirname(manifest(pool)),
    RANGESWAP_REGISTRY_DIR:dirname(manifest(registry))};
  const run=args=>execFileSync(cli,args,{env,encoding:'utf8',cwd:join(root,'services/index'),stdio:['ignore','pipe','inherit']});
  assert.equal(run(['--version']).trim(),'cdk-rsx-cli '+tools.rsx);
  for (const image of [pool,registry,catalog]) run(['verify',manifest(image)]);
  for (const test of tests) {
    for (const [pkg,v] of [['@dfinity/pic','0.16.1'],['@icp-sdk/core','6.1.0']])
      assert.equal(JSON.parse(file(join(root,test,'node_modules',pkg,'package.json'))).version,v);
  }
  // The runner resolves its imports from the scenario directory.
  const link=join(here,'node_modules');
  if (!existsSync(link)) symlinkSync('../../index/test/node_modules',link,'dir');
  assert.equal(realpathSync(link),realpathSync(join(root,'services/index/test/node_modules')));
  const target=join(here,'target');
  mkdirSync(target,{recursive:true});
  assert.equal(realpathSync(target),target);
  const dir=mkdtempSync(join(target,'replay-'));
  console.log('Writing new local reports in',dir);
  for (const [name,source] of Object.entries(scenarios)) {
    const m=manifest(catalog);
    const args=name==='reactor'?['upgrade','rehearse','--baseline',m,'--candidate',m]:['test','--artifact',m];
    const out=join(dir,name);
    const log=run([...args,'--scenario',join(root,source),'--pocket-ic',bin,'--output',out+'.json']);
    writeFileSync(out+'.log',log,{flag:'wx'});
    validate(name,JSON.parse(file(out+'.json')),log);
    console.log('PASS',name);
  }
  checkInputs();
  checkReports(dir,false);
}

checkInputs();
checkReports(join(here,'reports'),true);
if (process.argv[2]==='--replay') replay();
console.log('PASS local catalog J1 J2 J12 J20',JSON.stringify(evidence.result));
