import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import {inspectRelease} from './inspection.mjs';

const sum = bytes => createHash('sha256').update(bytes).digest();
const [registry,governance,controller,target,validator,admin] =
  [1,2,3,4,5,6].map(n=>Principal.fromUint8Array(Uint8Array.of(n,1)));
const registryWasm = 'a'.repeat(64), network = 'b'.repeat(64);
const data = new Uint8Array(524289);
data[data.length-1] = 2;
const hash = sum(data), poolWasm = hash.toString('hex');
const hashes = [sum(data.subarray(0,524288)),sum(data.subarray(524288))];
const config = {registry, governance, caller:governance, controllers:[controller], target,
  registryWasm, poolWasm, network, role:'installer', clock:()=>1000, maxAgeMs:100,
  release:1n, jobId:1n};
function fixture(overrides={}) {
  const values = {
    metadata:{governance, ready:true, hash},
    service_info:{registry,ic_version:8n,version:'0.1.0',cycles:200n,release:1n,release_active:true},
    get_admins:[[admin],[validator]], validate_admins:0,
    release_status:{some:{size:data.length,version:1n,hash,hashes:[...hashes]}},
    provision_status:{some:{id:1n,version:1n,target,phase:5,next:2,before:3n,after:5n,hash,
      cycles:22n,...overrides}},
  };
  const host={id:registry.toText(),version:8n,cycles:200n,wasm:registryWasm,controllers:[controller]};
  const pool={id:target.toText(),version:7n,cycles:100n,wasm:poolWasm,controllers:[registry,governance]};
  const client={network,canisterId:registry,principal:governance,role:'installer',
    query:async name=>({id:host.id,caller:client.principal,at:1000,value:values[name]}),
    status:async id=>({at:1000,running:true,idleCyclesPerDay:1n,...(id===host.id?host:pool)})};
  return {values,host,pool,client};
}
const inspect = (f,patch={},bytes=data)=>inspectRelease({...config,...patch},f.client,bytes,{includeBytes:true});

test('withhold bytes for in-flight create, upload and install even after the module appears',async()=>{
  for (const [phase,stage] of [[1,'creationUncertain'],[2,'uploading'],[3,'uploadUncertain'],[4,'installUncertain']]) {
    const f=fixture({phase,before:phase===4?3n:0n,after:0n,next:phase===1?0:phase===4?2:1,
      target:phase===1?Principal.anonymous():target});
    if (phase<4) f.pool.wasm=null;
    const r=await inspect(f,phase===1?{target:null}:{});
    assert.equal(r.phase,stage,r.reason);
    assert.equal(r.verifiedBytes,null);
  }
  for(const patch of [{phase:5,next:1},{phase:4,after:0n,before:7n},{after:3n},{after:8n},{next:3}]) {
    assert.equal((await inspect(fixture(patch))).state,'unknown');
  }
});

test('match every ordered digest and return an independent opt-in copy',async()=>{
  const f=fixture();
  assert.equal((await inspectRelease(config,f.client,data)).verifiedBytes,null);
  const local=data.slice();
  const reading=inspect(f,{},local);
  local[0]=255;
  const r=await reading;
  assert.equal(r.phase,'installed');
  assert.deepEqual(r.verifiedBytes,data);
  assert.equal((await inspect(f,{},local)).reason,'digest');
  f.values.release_status.some.hashes.reverse();
  assert.equal((await inspect(f)).reason,'parts');
  f.values.release_status.some.hashes=[];
  assert.equal((await inspect(f)).reason,'parts');
  f.values.release_status.some.hashes=hashes;
  f.values.service_info.release_active=false;
  assert.equal((await inspect(f)).reason,'release');
});

test('separate controller, installer, validator and batch roles, including hidden rosters',async()=>{
  for (const [caller,role,outcome] of [[controller,'installer','observed'],[admin,'installer','unknown'],
    [validator,'installer','unknown'],[validator,'validator','observed'],[admin,'validator','unknown']]) {
    const f=fixture();
    f.client.principal=caller;
    f.client.role=role;
    const r=await inspect(f,{caller,role});
    assert.equal(r.state,outcome);
    if (caller!==controller) assert.equal(r.verifiedBytes,null);
  }
  const f=fixture();
  f.values.get_admins=[[],[]];
  f.values.validate_admins=3;
  assert.equal((await inspect(f)).reason,'authority');
  f.values.validate_admins=0;
  assert.deepEqual((await inspect(f)).validators,[]);
});

test('discard stale or mixed evidence and suppress raw transport errors',async()=>{
  for(const patch of [{version:7n},{wasm:poolWasm},{controllers:[controller,admin]},
    {running:false},{at:999},{at:1001},{cycles:201n},{idleCyclesPerDay:-1n}]) {
    const f=fixture();
    Object.assign(f.host,patch);
    const report=await inspect(f);
    assert.equal(report.state,'unknown');
    assert.equal(report.verifiedBytes,null);
  }
  const f=fixture();
  const times=[1000,1101];
  assert.equal((await inspect(f,{clock:()=>times.shift()})).reason,'stale');
  f.client.status=async()=>{ throw new Error('confidential'); };
  assert.deepEqual(await inspect(f),{state:'unknown',reason:'unavailable',verifiedBytes:null});
});
