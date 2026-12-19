// All scale assertions concern the reader, independent of installed throughput.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {getHeapStatistics} from 'node:v8';
import {sample,U64} from './fixture.mjs';
import {reviewChunk,MAX_CHECKPOINT} from './stream.mjs';

const owners=4096,attempts=16;
const heapLimitBytes=getHeapStatistics().heap_size_limit;
assert.ok(heapLimitBytes<=56*1024*1024,'Use --max-old-space-size=48 --max-semi-space-size=2');
for (const positions of [0,10000]) {
  const members=positions?4095:4096;
  const f=sample({owners,members,positions,before:1_010_000,attempts});
  const total=owners+f.operations+positions;
  const start=performance.now(),key=randomBytes(32);
  let checkpoint=null,maxCheckpoint=0,steps=0,peakSample=0,observations=0;
  const query=f.client.query;
  f.client.query=async(method,...args)=>{
    if(++observations%256===0) peakSample=Math.max(peakSample,process.memoryUsage().heapUsed);
    return query(method,...args);
  };
  for (;;) {
    const chunks=Math.ceil(total/16);
    const remaining=chunks-f.stats.pages;
    const maxPages=remaining>1?Math.min(4096,remaining-1):remaining===1?1:16;
    const r=await reviewChunk(f.scope,f.client,{key,checkpoint,maxPages});
    ++steps;
    assert.equal(r.canClear,false);
    if (r.state==='paused') {
      checkpoint=r.checkpoint;
      assert.ok(checkpoint.length<=MAX_CHECKPOINT);
      assert.ok(!('ownerSlip' in r));
      maxCheckpoint=Math.max(maxCheckpoint,checkpoint.length);
      if (remaining===1) assert.equal(r.progress.phase,'obligations');
      continue;
    }
    assert.equal(r.state,'complete');
    assert.equal(r.progress.consumed,total);
    assert.deepEqual(r.progress.pages,{inventory:chunks,obligations:1,returns:5});
    assert.deepEqual([r.owners,r.operations,r.positions,r.orders],[owners,positions?1_206_560:1_206_608,positions,positions/2]);
    assert.deepEqual(f.stats,{pages:chunks,lastStart:total-16,lastSize:16,lastPosition:positions?10000n:null,terminal:1});
    assert.deepEqual(r.reserved,[8n,0n]);
    assert.deepEqual(r.netFunding,[65536n,65536n]);
    assert.deepEqual(r.available,[32760n,32768n]);
    assert.deepEqual(r.inventory,[32768n,32768n]);
    assert.deepEqual(r.owed,[BigInt(positions),0n]);
    assert.deepEqual(r.returns.pairedGross,[0n,77n]);
    assert.equal(r.pending,1);
    assert.equal(r.settled,f.operations-1);
    assert.equal(r.renewal.ordinary,f.ordinary);
    assert.equal(r.renewal.protected,16*members);
    assert.equal(r.renewal.shared,16*members);
    assert.equal(r.ownerSlip.high,U64);
    assert.deepEqual(r.ownerSlip.renewalHigh,[16n,16n]);
    assert.equal(r.ownerSlip.latest[0].cursor,f.operations-2*members+1);
    assert.deepEqual(r.obligations.rows[0].legs,[r.ownerSlip.latest[0]]);
    console.log(JSON.stringify({status:'PASS',source:'generated DTOs',node:process.version,owners,
      operations:f.operations,positions,total,steps,pages:r.progress.pages,tail:f.stats,maxCheckpoint,
      largestHeapSampleBytes:peakSample,heapLimitBytes,elapsedMs:Math.round(performance.now()-start),
      renewal:r.renewal,obligations:r.pending,returns:r.returns.open,canClear:r.canClear},
      (_,v)=>typeof v==='bigint'?String(v):v,2));
    break;
  }
}
