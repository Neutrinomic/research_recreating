// Sweep actual paid listings across the V4 page boundary with the receiver.
import assert from 'node:assert/strict';
import {createMarket} from './capacity-keep.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {call,baseline}=ctx;
  const {create,govern,bank,registry,registryWire}=await createMarket(ctx);
  const fees=(method,...args)=>call(baseline,method,...args);
  async function sync(size,used=size) {
    const rows=await govern('pools',3,0n,32);
    if(rows.length===32) rows.push(...await govern('pools',3,rows.at(-1).creation,32));
    assert.equal(rows.length,size);
    assert.deepEqual(await govern('pools',3,rows.at(-1).creation,1),[]);
    assert.equal(await fees('start',false),true);
    assert.equal(await fees('advance'),true);
    const status=await fees('status');
    assert.equal(status.phase,1);
    assert.equal(await fees('recover_worker',status.generation,1,0n,true),true);
    const capacity=await fees('route_capacity');
    assert.deepEqual([capacity.limit,capacity.used,capacity.remaining,capacity.listed,
      capacity.ready,capacity.failed,capacity.last_sync_code.some],[128,used,128-used,size,true,false,0]);
    const routes=await fees('routes');
    assert.deepEqual(routes.filter(r=>r.listed).map(r=>[r.pool,r.token0,r.token1,r.fee_ppm,r.listed,r.active]),
      rows.map(r=>[r.id,r.ledger0,r.ledger1,r.tier,true,true]));
    assert.equal((await fees('tokens')).length,size+1);
    return {rows,routes,capacity};
  }
  let full;
  for(let size=1;size<=32;size++) {
    if(size>1) await create();
    full=await sync(size);
  }
  const last=full.rows.at(-1).creation;
  const extra=await create();
  assert.deepEqual(await govern('pools',3,0n,32),full.rows);
  assert.deepEqual((await govern('pools',3,last,1)).map(r=>r.creation),[extra]);
  const larger=await sync(33);
  assert.deepEqual(larger.routes.slice(0,32),full.routes);
  assert.equal(await govern('retire',extra),true);
  const restored=await sync(32,33);
  assert.deepEqual(restored.routes.slice(0,32),full.routes);
  assert.deepEqual({...restored.routes[32]},{...larger.routes[32],listed:false});
  const revenue=(await govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await bank.balance(registry)],[99n,13n,0n,112n]);
  console.log('J19_CAPACITY',JSON.stringify({syncedThrough:33,bytes:registryWire.pools.encodeResponse(full.rows).length,
    retained:restored.capacity.used,listed:restored.capacity.listed,earned:String(revenue.earned)}));
}
