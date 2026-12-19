// Local PocketIC. Exact releases with the same deterministic, read-only WAT peers.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {sourceFactory} from '../../index/test/growth.mjs';
import {alice,bob,named} from '../../../test/rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

const {CATALOG_VERSION:version,PROFILE_OUTPUT:dest}=process.env;
const count=Number(process.env.POOLS),traced=process.env.TRACE==='1';
const hash={
  v1:'ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2',
  v2:'4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161',
}[version];
const json=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v);
const save=(ext,data)=>writeFile(dest+'.'+ext,data,{flag:'wx'});
async function snapshot({pic,sender,canisterId}) {
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const schema=IDL.Record({cycles:IDL.Nat,memory_metrics:metrics,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))});
  const reply=await pic.updateCall({canisterId:Principal.managementCanister(),sender,method:'canister_status',
    targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
  const [s]=IDL.decode([schema],reply);
  assert.equal(Buffer.from(s.module_hash[0]).toString('hex'),hash);
  return {cycles:s.cycles,...s.memory_metrics};
}

function profiler({pic,canisterId}) {
  const port=Number(process.env.POCKET_IC_MEMORY_ACCESS_VIEWER_PORT);
  assert.ok(Number.isInteger(port) && port>1024 && port<65536);
  const api='http://127.0.0.1:'+port+'/api'+pic.client.instancePath+'/canisters/'+canisterId.toText();
  return async (suffix,body)=>{
    const res=await fetch(api+suffix,{redirect:'error',...(body && {
      method:'POST',headers:{'Content-Type':'application/json'},body:json(body)})});
    assert.ok(res.ok,'local profiler status '+res.status);
    return res.json();
  };
}

async function capture(ctx,read,name,debit) {
  const {pic,canisterId}=ctx;
  const summary=await read('/summary?top=64');
  const raw=await pic.client.post('/read/get_memory_access_trace',{
    canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64')});
  await save(name+'.summary.json',json(summary));
  await save(name+'.trace.json.gz',gzipSync(json(raw)));
  assert.equal(raw.truncated||raw.dropped_instructions_incomplete,false);
  assert.equal(BigInt(raw.dropped_executions)+BigInt(raw.dropped_instructions),0n);
  assert.equal(Number(summary.executions),raw.executions.length);
  assert.ok(raw.executions.length>0 && raw.executions.every(e=>e.module_hash===hash &&
    !e.detail_truncated && e.attempt.instructions_available));
  const totals=raw.runtime_cost_totals.filter(x=>x.unit==='cycles');
  const billed=totals.reduce((a,x)=>a+(x.kind==='refund'?-1n:1n)*BigInt(x.amount),0n);
  assert.equal(billed,debit,name+' charge mismatch');
  // Clear only the exported local trace. Never append a previous phase.
  await read('/clear',{expected_server_generation:raw.server_generation,
    trace_generation:String(raw.trace_generation),last_sequence_number:String(raw.executions.at(-1).sequence_number)});
  return {executions:summary.executions,instructions:summary.instructions.total,billed};
}

async function timed(ctx,test,i) {
  const {pic,canisterId,baseline}=ctx;
  const {method,parameters,width=1}=test;
  const m=baseline.wire[method],arg=m.encodeRequest(parameters(i));
  // A repeated caller and payload may be served from the query cache, leaving
  // no execution to profile. These public queries name the same owner.
  const sender=m.mode==='query'?named('profile/'+test.name+'/'+i):(test.sender??ctx.sender);
  const request={canisterId,sender,method:m.methodName,arg};
  const start=performance.now();
  let reply,bytes=arg.length;
  if(width===1) {
    const raw=await (m.mode==='query'?pic.queryCall(request):pic.updateCall(request));
    reply=m.decodeResponse(raw);
    if(test.walk) {
      const next=m.encodeRequest([reply.some.owner,reply.some.next,64]);
      bytes+=next.length;
      const end=m.decodeResponse(await pic.queryCall({...request,arg:next}));
      reply=[reply,end];
    }
  } else {
    const tickets=[];
    for(let n=0;n<width;n++) tickets.push(await pic.client.submitCall({
      canisterId,sender,method:m.methodName,payload:arg}));
    reply=[];
    for(const ticket of tickets) {
      const r=await pic.client.awaitCall(ticket);
      reply.push(m.decodeResponse(new Uint8Array(r.body)));
    }
  }
  const elapsedMs=performance.now()-start;
  test.check(reply,i);
  return {elapsedMs,bytes};
}

export async function seed(ctx) {
  const {baseline,call,callAs}=ctx;
  assert.equal(baseline.wasmSha256,hash);
  assert.ok(count===64 || (count===128 && version==='v2'));
  assert.equal(baseline.wire.populate_for_measurement,undefined);
  assert.equal(!!baseline.wire.owner_pools_page,version==='v2');
  const read=(name,...args)=>call(baseline,name,...args);
  const register=await sourceFactory(ctx);
  for(let i=0;i<count;i++) await register();
  const first=await read('pools',null,64);
  const cursor={some:first.at(-1)};
  const second=await read('pools',cursor,64);
  assert.deepEqual([first.length,second.length],[64,count-64]);
  const head=first[0],last=second.at(-1)??first.at(-1);
  const owner=alice.toUint8Array();
  assert.equal(await callAs(alice,baseline,'follow',last,true),true);
  assert.equal(await callAs(bob,baseline,'follow',head,true),true);
  assert.equal(await read('ingest',head,8),true);

  const tests=[
    {name:'owner',method:'get_user_pools',n:24,parameters:()=>[owner],
      check:x=>assert.deepEqual(x,[last])},
    {name:'capacity',method:'fill_capacity',n:24,parameters:()=>[head],
      check:(x,i)=>assert.deepEqual([x.some.count,x.some.catalog_count,x.some.observed_count],
        [i?24n:8n,i?24n:8n,1_000_000n])},
    {name:'follow',method:'follow',n:20,sender:bob,parameters:i=>[head,!!(i%2)],
      check:x=>assert.equal(x,true)},
    {name:'ingest',method:'ingest',n:8,parameters:()=>[head,8],check:x=>assert.equal(x,true)},
    {name:'pair',method:'ingest',width:2,n:4,parameters:()=>[head,8],
      check:x=>assert.deepEqual(x.sort(),[false,true])},
  ];
  if(version==='v2') {
    const page=(name,after,visible,next)=>({name,method:'owner_pools_page',n:24,
      parameters:()=>[owner,after,64],check:x=>assert.deepEqual(
        [x.some.owner,x.some.examined,x.some.pools,x.some.next],[owner,64,visible,next])});
    if(count===128) {
      const start=page('empty',null,[],cursor),end=page('latest',cursor,[last],null);
      tests.push(start,{...start,name:'walk',walk:true,check:([a,b])=>{start.check(a);end.check(b)}});
    }
    tests.push(page('latest',count===128?cursor:null,[last],null));
  }

  const viewer=traced && profiler(ctx);
  const results={};
  for(const test of tests) {
    const {name,method,width=1}=test;
    const probe=await snapshot(ctx),before=await snapshot(ctx);
    if(traced)assert.equal((await viewer('/start',{max_executions:48})).tracing,true);
    let sample;
    try {
      sample=await timed(ctx,test,0);
    } finally {
      if(traced)await viewer('/stop',{});
    }
    const after=await snapshot(ctx);
    const rawDebit=before.cycles-after.cycles,probeDebit=probe.cycles-before.cycles;
    const debit=rawDebit-probeDebit;
    const trace=traced?await capture(ctx,viewer,name,debit):null;
    const mode=baseline.wire[method].mode;
    assert.ok(mode==='query'?debit===0n:debit>0n);
    results[name]={method,mode,width,payloadBytes:sample.bytes,probe,before,after,rawDebit,probeDebit,
      debit,trace,elapsedMs:[sample.elapsedMs]};
  }
  // Do not perturb matched first-call state with extra timing samples.
  if(!traced)for(const test of tests) {
    for(let i=1;i<test.n;i++) {
      const sample=await timed(ctx,test,i);
      assert.equal(sample.bytes,results[test.name].payloadBytes);
      results[test.name].elapsedMs.push(sample.elapsedMs);
    }
  }
  assert.deepEqual(await read('get_user_pools',owner),[last]);
  assert.deepEqual(await read('get_user_pools',bob.toUint8Array()),traced?[]:[head]);
  const t=(await read('totals',head)).some;
  const rows=traced?24n:104n;
  assert.deepEqual([t.count,t.saved,t.input0,t.output1,t.fees0],
    [rows,0n,[7n*rows,0n],[5n*rows,0n],[rows,0n]]);
  const answer=json({version,count,traced,hash,rows,head:[...head],last:[...last],results});
  await save('measure.json',answer);
  console.log('CATALOG14_COST '+answer);
}
