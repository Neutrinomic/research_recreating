// Recompute the published comparison using the stored measurements only.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

assert.equal(import.meta.dirname,process.cwd());
const labels=process.argv.slice(2);
if(!labels.length)labels.push('a','b');
assert.equal(labels.length,2);
assert.notEqual(...labels);
for(const label of labels)assert.match(label,/^[a-z0-9-]+$/);
const read=path=>readFile(path,'utf8');
const digest=text=>createHash('sha256').update(text).digest('hex');
const runner=digest(await read('measure.mjs'));
const prior=await read('../../../evidence/idle13.json');
const archive=await read('../archive.json');
assert.equal(digest(prior),'e085f8f0b7897755d2d0eefc3174e737499af418fe11e2b2df2d5b4f6108ff48');
assert.equal(digest(archive),'6a48ccd1823b08792e7436de154f9d49e9547ac523f4af3ab1a612b8aed1e12a');
const idle=JSON.parse(prior);
const origins=JSON.parse(archive);
assert.equal(origins.candidate.wasm,origins.keep.wasm);
const measured={};
const sources={runner,priorIdle13:digest(prior),archive:digest(archive)};
const sum=(values,k)=>values.reduce((n,r)=>n+Number(r[k]),0);
for(const build of [13,14])for(const label of labels){
  const prefix='c'+build+'-'+label;
  const observed=await read(prefix+'/observed.json'),summary=await read(prefix+'/summary.json');
  sources[prefix]={observed:digest(observed),summary:digest(summary)};
  const {summarySha256,...obs}=JSON.parse(observed),s=JSON.parse(summary);
  const pin=build===13?origins.baseline:origins.candidate;
  assert.equal(obs.inputs['target/candidate'+build+'/rangeswap.manifest.json'],pin.manifest);
  assert.equal(obs.artifact.wasm,pin.wasm);
  assert.equal(obs.artifact.policies,origins.policySha256);
  assert.equal(obs.binaryHash,idle.pocket);
  assert.equal(obs.ledger,idle.ledger);
  assert.equal(obs.runner,runner);
  assert.equal(obs.build,build);
  assert.equal(summarySha256,digest(summary));
  assert.equal(s.canister_id,obs.pool);
  assert.equal(s.truncated,false);
  assert.equal(s.dropped_executions,'0');
  assert.equal(s.dropped_instructions,'0');
  assert.equal(s.dropped_instructions_incomplete,false);
  assert.equal(s.instructions.detail_complete,true);
  assert.equal(s.instructions.available_executions,s.executions);
  assert.equal(s.pages.detail_complete,true);
  assert.deepEqual(s.runtime_cost_totals,[]);
  assert.equal(obs.settledAfterProbe,true);
  assert.deepEqual(obs.memory.opened,obs.memory.seeded);
  assert.deepEqual(obs.memory.after,obs.memory.seeded);
  const calls=s.most_expensive_executions.toSorted((x,y)=>x.sequence_number-y.sequence_number);
  assert.equal(calls.length,Number(s.executions));
  assert.equal(calls.length,build===13?5:7);
  assert.equal(calls.length,Object.keys(obs.observations).length);
  assert.equal(sum(calls,'instructions'),Number(s.instructions.total));
  assert.equal(sum(calls,'page_access_instructions'),Number(s.instructions.page_access_total));
  const rows={};
  for(const [i,[key,m]] of Object.entries(obs.observations).entries()){
    const x=calls[i];
    assert.equal(x.outcome,'reply');
    assert.equal(x.api_type,'non replicated query');
    assert.equal(x.function,'canister_query '+m.method);
    assert.equal(Number(x.sequence_number),i);
    rows[key]={calls:1,request:m.request,reply:m.reply,wireBytes:m.request+m.reply,
      instructions:Number(x.instructions),pageAccessInstructions:Number(x.page_access_instructions),
      accessedPages:Number(x.accessed_pages)};
  }
  if(measured[build])assert.deepEqual({obs,rows},measured[build]);
  else measured[build]={obs,rows};
}
const {13:base,14:next}=measured;
for(const field of ['registry','ledger','pool','fees','records','start','balances','ticks'])
  assert.deepEqual(base.obs[field],next.obs[field]);
for(const [k,v] of Object.entries(base.obs.observations))assert.deepEqual(v,next.obs.observations[k]);
const totals=(rows,n)=>Object.fromEntries(Object.keys(rows.history).map(k=>
  [k,sum(Object.values(rows).slice(0,n),k)]));
const rollup=({obs,rows})=>{
  const a=obs.artifact,{parts,bytes,idle_cycles_burned_per_day}=obs.memory.seeded;
  assert.equal(Number(parts.wasm_binary_size),a.inspect.bytes);
  return {wasmBytes:a.inspect.bytes,staticSpan:a.static_span,heapBase:a.heap_base,resetBytes:a.startup_reset_bytes,
    initialBytes:a.initial_memory_bytes,heapBytes:Number(parts.wasm_memory_size),
    stableBytes:Number(parts.stable_memory_size),customBytes:Number(parts.custom_sections_size),
    canisterHistoryBytes:Number(parts.canister_history_size),memoryBytes:Number(bytes),
    idleCyclesPerDay:Number(idle_cycles_burned_per_day),rows,three:totals(rows,3),five:totals(rows,5)};
};
const c13=rollup(base),c14=rollup(next);
const diff=(a,b)=>Object.fromEntries(Object.keys(a).filter(k=>typeof a[k]==='number').map(k=>[k,b[k]-a[k]]));
const memoryDelta=diff(c13,c14);
assert.equal(memoryDelta.memoryBytes,memoryDelta.wasmBytes+memoryDelta.customBytes);
const historical=idle.stages.candidate.active;
assert.equal(idle.widths[64],base.obs.artifact.wasm);
assert.equal(historical.heap,c13.heapBytes);
assert.equal(c13.memoryBytes-historical.memory,c13.canisterHistoryBytes-historical.parts.canister_history_size);
const percent=(a,b)=>Number((100*(b-a)/a).toFixed(3));
const change=(a,b)=>({...diff(a,b),instructionsPct:percent(a.instructions,b.instructions),
  wirePct:percent(a.wireBytes,b.wireBytes)});
console.log(JSON.stringify({
  scope:'Local PocketIC non-replicated queries, sums include page charges. No query billing data. RSX payloads exclude envelopes.',
  workload:'One owner, 32 ordinary operations, two unsettled, one pending deposit, 42 committed records. Two fresh runs per build.',
  sources,c13,c14,memoryDelta,
  priorIdle13:{memoryBytes:historical.memory,canisterHistoryBytes:historical.parts.canister_history_size,
    heapBytes:historical.heap,idleCyclesPerDay:historical.idle},
  changesFromC13:{
    historyToHistory:change(c13.rows.history,c14.rows.history),
    historyToFull:change(c13.rows.history,c14.rows.all),
    threeToFull:change(c13.three,c14.rows.all),
    fiveToFull:change(c13.five,c14.rows.all),
    historyToUnsettled:change(c13.rows.history,c14.rows.unsettled)
  }
},null,2));
