// Start a dedicated PocketIC instance on loopback with fresh storage for each run.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile,mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {arch,cpus,homedir,platform,release} from 'node:os';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {PocketIc} from '@dfinity/pic';
import {Principal} from '@icp-sdk/core/principal';

const here=import.meta.dirname;
assert.equal(here,process.cwd());
const app=resolve(here,'../../..');
const [version,run,folder]=process.argv.slice(2);
assert.ok(['4','5'].includes(version));
assert.ok(['a','b','profile'].includes(run));
assert.match(folder,/^growth-[A-Za-z0-9_-]+$/);
const output=resolve(here,'../target',folder,'v'+version+'-'+run);
const dir=resolve(app,'services/fees-v'+version+'/target/exact/build');
const bin=resolve(homedir(),'.local/bin/pocket-ic');
const binaryHash='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4';
const hash=async p=>createHash('sha256').update(await readFile(p)).digest('hex');
assert.equal(await hash(bin),binaryHash);
assert.equal(await hash(process.execPath),'8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c');
const fixtures=['fixtures.sha256'];
if(version==='5') fixtures.push('v5.sha256');
for(const list of fixtures) {
  for(const entry of (await readFile(list,'utf8')).trim().split('\n')) {
    const [sha,file]=entry.split('  ');
    assert.equal(await hash(file),sha,file);
  }
}
process.env.RANGESWAP_POOL_DIR=resolve(app,'target/candidate14');
process.env.RANGESWAP_REGISTRY_DIR=resolve(app,'target/reg14-strict/final/build');
const {installSingleSubmissionTick}=await import('../../../target/routes14/cost/strict-tick.mjs');
const {args,benchmark}=await import('./market.mjs');
const {client}=await import('../../registry/test/wallet.mjs');
const {installPeer}=await import('../test/registry.mjs');
await mkdir(output,{mode:0o700});
const temp=await mkdtemp('/proc/'+process.pid+'/cwd/../target/'+folder+'/pic-');
const portFile=temp+'/port';
const serverArgs=['--ip-addr','127.0.0.1','--port-file',portFile];
let viewer=0;
if(run==='profile') {
  const local=createServer().listen(0,'127.0.0.1');
  await once(local,'listening');
  viewer=local.address().port;
  await new Promise(resolve=>local.close(resolve));
  serverArgs.push('--memory-access-viewer-port',String(viewer),
    '--instruction-profile-max-origin-ranges','1048576','--memory-access-trace-limit-mib','512');
}
const child=spawn(bin,serverArgs,{cwd:here,stdio:['ignore','ignore','inherit'],
  env:{LD_LIBRARY_PATH:'/run/current-system/sw/lib',TMPDIR:temp,TEMP:temp,TMP:temp,HOME:temp,XDG_CACHE_HOME:temp}});
const closed=new Promise(done=>child.once('close',done));
let pic;
try {
  let port;
  for(let i=0;i<600&&!port;i++){
    assert.equal(child.exitCode,null);
    port=Number(await readFile(portFile,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return ''}));
    if(!port)await delay(50);
  }
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  const local='http://127.0.0.1:'+port;
  pic=await PocketIc.create(local,{
    application:[{state:{type:'new'},enableDeterministicTimeSlicing:true,enableBenchmarkingInstructionLimits:false}],
    processingTimeoutMs:300000});
  const catalog=await (await fetch(local+'/computation_catalog',{redirect:'error'})).json();
  assert.equal(catalog.server_binary_sha256,binaryHash);
  let ticks=0;
  installSingleSubmissionTick(pic,e=>{if(e.kind==='tick-post')ticks++;});
  const sender=Principal.selfAuthenticating(Uint8Array.of(1));
  args({pic});
  const {id,wire,hash:wasmSha256}=await installPeer({pic,sender},'fees',dir);
  const fees=client(pic,id,wire,sender);
  const baseline={wire,wasmSha256};
  const startMs=await pic.getTime();
  const result=await benchmark({pic,sender,canisterId:id,baseline,fees,viewer,output,
    call:(which,...a)=>{assert.equal(which,baseline);return fees(...a);}});
  const endMs=await pic.getTime();
  assert.ok(endMs>=startMs && endMs-startMs<1000);
  const report={version:Number(version),run,receiver:id.toText(),binaryHash,ticks,
    manifest:await hash(resolve(dir,'fees.manifest.json')),wasmSha256,
    client:await hash(resolve(dir,'fees.wire.ts')),server:catalog.server_version,
    env:{platform:platform(),release:release(),arch:arch(),cpu:cpus()[0]?.model,node:process.version},
    startMs,endMs,scenario:await hash('market.mjs'),runner:await hash('run.mjs'),...result};
  await writeFile(output+'/report.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log('PASS',output);
} finally {
  try {await pic?.tearDown();} finally {child.kill();await closed;}
}
