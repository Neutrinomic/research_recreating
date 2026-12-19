// Streaming pressure test only. Uses lazy generated DTOs on Node, not
// installed throughput. The CLI constrains the old generation to 32 MiB.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {getHeapStatistics} from 'node:v8';
import {generated} from './fixture.mjs';
import {reviewChunk,MAX_CHECKPOINT} from './stream.mjs';

const owners=4096,operations=1_075_536,positions=10_000,total=owners+operations+positions;
const f=generated({owners,operations,positions});
assert.ok(getHeapStatistics().heap_size_limit<=40*1024*1024,'Run with --max-old-space-size=32 --max-semi-space-size=2');
const start=performance.now(),key=randomBytes(32);
let checkpoint=null,maxCheckpoint=0,steps=0,peakSample=0,observations=0;
const query=f.client.query;
f.client.query=async(method,...args)=>{
  if(++observations%256===0) peakSample=Math.max(peakSample,process.memoryUsage().heapUsed);
  return query(method,...args);
};
for (;;) {
  // Stop immediately before the final inventory page. Deserialize it from
  // a fresh API call. The last position and both independent indexes matter.
  const chunks=Math.ceil(total/16);
  const remaining=chunks-f.stats.pages;
  const maxPages=remaining>1?Math.min(2048,remaining-1):remaining===1?1:16;
  const r=await reviewChunk(f.scope,f.client,{key,checkpoint,maxPages});
  ++steps;
  assert.equal(r.canClear,false);
  if (r.state==='paused') {
    checkpoint=r.checkpoint;
    assert.ok(checkpoint.length<=MAX_CHECKPOINT);
    assert.ok(!('available' in r));
    maxCheckpoint=Math.max(maxCheckpoint,checkpoint.length);
    if (remaining===1) assert.equal(r.progress.phase,'obligations');
    continue;
  }
  assert.equal(r.state,'complete');
  assert.equal(r.progress.consumed,1_089_632);
  assert.deepEqual(r.progress.pages,{inventory:68_102,obligations:1,returns:5});
  assert.deepEqual([r.owners,r.operations,r.positions,r.orders],[owners,operations,positions,5000]);
  assert.deepEqual(f.stats,{pages:68_102,lastStart:1_089_616,lastSize:16,lastPosition:10000n,terminal:1});
  assert.deepEqual(r.reserved,[8n,0n]);
  assert.deepEqual(r.netFunding,[65536n,0n]);
  assert.deepEqual(r.dust,[8192n,0n]);
  assert.deepEqual(r.inventory,[57336n,0n]);
  assert.deepEqual(r.owed,[10000n,0n]);
  assert.deepEqual(r.returns.pairedGross,[0n,77n]);
  assert.equal(r.pending,1);
  assert.equal(r.settled,operations-1);
  console.log(JSON.stringify({status:'PASS',source:'generated DTOs',node:process.version,owners,operations,positions,
    total,steps,pages:r.progress.pages,tail:f.stats,maxCheckpoint,largestHeapSampleBytes:peakSample,
    heapLimitBytes:getHeapStatistics().heap_size_limit,elapsedMs:Math.round(performance.now()-start),
    obligations:r.pending,returns:r.returns.open,canClear:r.canClear},(_,v)=>typeof v==='bigint'?String(v):v,2));
  break;
}
