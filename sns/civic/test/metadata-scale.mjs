// Local load-test only. All profile calls use the public governance API.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {readLargeTrace} from './trace-reader.mjs';
import {join} from 'node:path';
import {setup,DAY} from './harness.mjs';
import {submitBatch} from './launch.mjs';
import {asPatch,commitment} from '../examples/metadata.mjs';
import {logo} from './metadata.mjs';
export {args} from './harness.mjs';

export async function seed(ctx){
  const count=Number(process.env.CIVIC_SNS_COUNT);
  const dir=process.env.CIVIC_SNS_SCALE_DIR;
  const image=ctx.baseline;
  assert.ok([1000,10000].includes(count) && dir && image.wire.seed_neurons);
  const env=await setup(ctx,{count,profile:true});
  const {pic,buyers,call,outsider,canisterId,advance}=env;
  const read=(...args)=>call('governance',outsider,...args);
  const first=await read('get_metadata');
  const huge=asPatch(0n,{name:'n'.repeat(255),description:'d'.repeat(2000),
      url:'https://ab/'+'x'.repeat(501),logo:logo(255984)});
  const title='P'.repeat(256);
  const total=count/4;
  const widths=values=>{
    const v=[...values].sort((a,b)=>a-b);
    return {samples:v.length,p50:v[Math.ceil(v.length*.5)-1],p95:v[Math.ceil(v.length*.95)-1],max:v.at(-1)};
  };
  const roll=[],submit=[],polls=[];
  for(let i=1;i<=16;i++){
    const before=performance.now();
    const id=await call('governance',buyers[i-1],'propose_metadata',BigInt(i),title,huge);
    submit.push(performance.now()-before);
    polls.push(id);
    for(let start=0;start<count;start+=128){
      const before=performance.now();
      const cursor=await read('continue_roll',id,BigInt(start));
      roll.push(performance.now()-before);
      assert.equal(cursor,BigInt(Math.min(count,start+128)));
    }
  }
  assert.equal((await read('stats')).open,16n);
  const digest=commitment(polls[0],huge);
  assert.deepEqual(Array.from((await read('decision',polls[0])).some.action.value.digest),digest);
  const start=performance.now();
  const wire=image.wire.vote_metadata;
  for(let i=0;i<total;i+=100){
    const reqs=buyers.slice(i+1,Math.min(i+101,1+total)).map((sender,j)=>({
      canisterId,sender,method:wire.methodName,payload:wire.encodeRequest([polls[0],BigInt(i+j+2),digest,true])}));
    for(const bytes of await submitBatch(pic,reqs)){
      const answer=wire.decodeResponse(bytes);
      assert.ok('ok' in answer,answer.err);
    }
  }
  const elapsedMs=performance.now()-start;
  await advance(6n*DAY);
  for(const id of polls)assert.equal(await read('finalize',id),id===1n?'Adopted':'Rejected');
  assert.deepEqual(await read('get_metadata'),first);
  await advance(DAY);
  const post=(path,params={})=>pic.client.post(path,{
    canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64'),...params});
  await post('/update/start_instruction_profiling',{max_executions:1,read_mask:false,write_mask:false});
  try {await read('execute_metadata',1n,digest)}
  finally {await post('/update/stop_memory_access_tracing')}
  const trace=await readLargeTrace(env,join(dir,count+'-trace.json.gz'));
  const charges=trace.executions.filter(e=>e.function.endsWith(' '+image.wire.execute_metadata.methodName));
  assert.equal(charges.length,1);
  const e=charges[0];
  assert.ok(e.instruction_profile && e.attempt.instructions_available && !e.detail_truncated && !trace.truncated);
  assert.ok(!Number(trace.dropped_instructions) && !Number(trace.dropped_executions));
  assert.ok(!Object.values(trace.modules).some(m=>m.origin_map_truncated));
  const result={count,proposals:16,submitMs:widths(submit),rollMs:widths(roll),votes:total,elapsedMs,
    perSecond:total*1000/elapsedMs,executionInstructions:Number(e.instructions),profiler:trace.server_binary_hash};
  assert.ok(result.executionInstructions>0);
  assert.equal((await read('get_metadata')).logo.some,huge.logo.some);
  assert.equal((await read('history_capacity',1)).some.reserved,0n);
  assert.equal((await read('stats')).open,0n);
  const save=(file,data)=>writeFile(join(dir,count+file),data);
  await save('-summary.json',JSON.stringify(result,null,2));
  console.log('Profile proposal load',JSON.stringify(result));
  return result;
}
