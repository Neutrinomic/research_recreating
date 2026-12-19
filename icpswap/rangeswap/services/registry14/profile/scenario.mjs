// Local PocketIC. Measure only the registry call after staging the actual KEEP.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {prepare} from '../test/rotation14.mjs';
import {continuity} from '../test/continuity14.mjs';
import {complete} from '../../registry/test/rotation11.mjs';
import {digest} from '../../registry/test/wallet.mjs';
export {args} from '../test/rotation14.mjs';

const V5='be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const {ROUTE:path,WIDTH,TRACE,PROFILE_OUTPUT:dest}=process.env;
const width=Number(WIDTH);
const json=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v);
const save=(ext,data)=>writeFile(dest+'.'+ext,data,{flag:'wx'});

async function snapshot({pic,sender,canisterId}) {
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const schema=IDL.Record({cycles:IDL.Nat,memory_metrics:metrics,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))});
  const reply=await pic.updateCall({canisterId:Principal.managementCanister(),sender,method:'canister_status',
    targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
  const [s]=IDL.decode([schema],reply);
  assert.equal(Buffer.from(s.module_hash[0]).toString('hex'),V5);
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

async function measure(ctx,gov,payload,n,phase) {
  const {pic,canisterId,baseline}=ctx;
  const m=baseline.wire.record_pool_upgrade;
  const probe=await snapshot(ctx),before=await snapshot(ctx);
  // PocketIC appends to a stopped trace when restarted. Capture just one
  // phase per fixture, preserving the actual pair before each measured retry.
  const traced=TRACE===phase;
  const read=traced && profiler(ctx);
  if(traced) assert.equal((await read('/start',{max_executions:32})).tracing,true);
  const replies=[],tickets=[];
  const start=performance.now();
  let elapsedMs;
  try {
    for(let i=0;i<n;i++) tickets.push(await pic.client.submitCall({canisterId,sender:gov,method:m.methodName,payload}));
    for(const ticket of tickets) {
      const result=await pic.client.awaitCall(ticket);
      replies.push(m.decodeResponse(new Uint8Array(result.body)));
    }
    elapsedMs=performance.now()-start;
  } finally {
    if(traced) await read('/stop',{});
  }
  const after=await snapshot(ctx);
  assert.deepEqual(replies,n===1?[0]:[2,2]);
  const probeDebit=probe.cycles-before.cycles;
  const rawDebit=before.cycles-after.cycles;
  const debit=rawDebit-probeDebit;
  const row={phase,replies,elapsedMs,probe,before,after,probeDebit,rawDebit,debit};
  if(traced) {
    const summary=await read('/summary?top=64');
    const raw=await pic.client.post('/read/get_memory_access_trace',{
      canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64')});
    await save('summary.json',json(summary));
    await save('trace.json.gz',gzipSync(json(raw)));
    assert.equal(raw.truncated||raw.dropped_instructions_incomplete,false);
    assert.equal(BigInt(raw.dropped_executions)+BigInt(raw.dropped_instructions),0n);
    assert.equal(Number(summary.executions),raw.executions.length);
    assert.ok(raw.executions.every(e=>e.module_hash===V5 && !e.detail_truncated && e.attempt.instructions_available));
    const totals=raw.runtime_cost_totals.filter(x=>x.unit==='cycles');
    const billed=totals.reduce((a,x)=>a+(x.kind==='refund'?-1n:1n)*BigInt(x.amount),0n);
    assert.equal(billed,debit);
    Object.assign(row,{executions:summary.executions,instructions:summary.instructions.total,billed});
  }
  return row;
}

export async function seed(ctx) {
  assert.ok(['direct','chain'].includes(path) && [1,2].includes(width));
  assert.ok((width===1?['0','single']:['0','pair','retry']).includes(TRACE));
  assert.equal(ctx.baseline.wasmSha256,V5);
  const state=await prepare(ctx,path,false);
  const {f,method,revision,previous,next,count,pin}=state;
  const {gov,govern,creation}=f;
  const payload=ctx.baseline.wire.record_pool_upgrade.encodeRequest([...method.slice(1),revision]);
  const samples=[await measure(ctx,gov,payload,width,width===1?'single':'pair')];
  if(width===2) {
    // Only observed conflicts are retried. Never replay an uncertain response.
    assert.deepEqual((await govern('pool_by_creation',creation)).some,pin);
    assert.equal((await govern('metadata')).changes,revision);
    assert.equal(await govern('pool_profile',creation),null);
    samples.push(await measure(ctx,gov,payload,1,'retry'));
  }
  assert.deepEqual([...(await govern('pool_by_creation',creation)).some.hash],next.hash);
  assert.deepEqual([...(await govern('pool_profile',creation)).some.hash],next.hash);
  assert.equal(await govern(...method,revision),2);
  assert.equal(await govern(...method,revision+1),2);
  assert.equal((await govern('metadata')).changes,revision+1);
  // All parity and settlement checks run outside the measured intervals.
  await continuity(ctx,state,govern,false);
  await complete(ctx.pic,state,next,previous);
  await continuity(ctx,state,govern,true);
  const output=json({path,count,width,trace:TRACE,registry:ctx.canisterId.toText(),wasm:V5,revision,
    from:digest(previous.wasm),to:digest(next.wasm),payloadBytes:payload.length,samples});
  await save('measure.json',output);
  console.log('REGISTRY14_PROFILE '+output);
}
