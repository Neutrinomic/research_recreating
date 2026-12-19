import assert from 'node:assert/strict';
import {getHeapStatistics} from 'node:v8';
import {generated} from '../../retirement-stream/fixture.mjs';
import {inspectOwner} from './inventory.mjs';

assert.ok(getHeapStatistics().heap_size_limit<=40*1024*1024,'Use --max-old-space-size=32 --max-semi-space-size=2');
const f=generated({owners:4096,operations:1_075_536,positions:10_000});
// Only the very last item prevents this owner's refund. Earlier positions
// belong to a different registered owner and keep their original IDs.
const last=Uint8Array.of(0,2,1);
const page=f.sources.retirement_inventory;
f.sources.retirement_inventory=(...args)=>{
  const reply=page(...args);
  for(const p of reply.some.positions) p.owner=p.id===10_000n?last:Uint8Array.of(0,1,1);
  return reply;
};
let chunks=1;
const slip=await inspectOwner(f.scope,f.client,last,{maxPages:2048,progress:()=>{++chunks;}});
assert.equal(slip.complete,true);
assert.equal(slip.canClear,false);
assert.equal(slip.held,true);
assert.equal(slip.positions,1);
assert.equal(slip.orders,0);
assert.deepEqual([slip.unsettled,slip.funding,slip.returns,slip.canExit],[0,0,0,true]);
assert.deepEqual(slip.dust,[2n,0n]);
assert.deepEqual(slip.pages,{inventory:68102,obligations:1,returns:5});
assert.equal(slip.consumed,1_089_632);
assert.equal(f.stats.lastStart,1_089_616);
assert.equal(f.stats.lastPosition,10_000n);
assert.equal(f.stats.terminal,1);
console.log('Generated owner inventory verified',slip.consumed,'rows',slip.pages.inventory,
  'pages',chunks,'chunks, final position',f.stats.lastPosition,'heap limit',getHeapStatistics().heap_size_limit);
