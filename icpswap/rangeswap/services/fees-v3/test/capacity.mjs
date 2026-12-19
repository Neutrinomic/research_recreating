// Sweep actual paid listings across the V4 page boundary with the receiver.
import assert from 'node:assert/strict';
import {bytes} from '../../registry/test/wallet.mjs';
import {createMarket} from './capacity-keep.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {call,baseline}=ctx;
  const {create,govern,gov,bank,registry,registryWire}=await createMarket(ctx);
  const fees=(method,...args)=>call(baseline,method,...args);
  async function sync(size) {
    const rows=await govern('pools',3,0n,32);
    assert.equal(rows.length,size);
    assert.deepEqual(await govern('pools',3,rows.at(-1).creation,1),[]);
    assert.equal(await fees('start',false),true);
    assert.equal(await fees('advance'),true);
    const status=await fees('status');
    assert.equal(status.phase,1);
    assert.equal(await fees('recover_worker',status.generation,1,0n,true),true);
    const capacity=await fees('route_capacity');
    assert.deepEqual([capacity.limit,capacity.used,capacity.remaining,capacity.listed,
      capacity.ready,capacity.failed,capacity.last_sync_code.some],[32,size,32-size,size,true,false,0]);
    const routes=await fees('routes');
    assert.deepEqual(routes.map(r=>[r.pool,r.token0,r.token1,r.fee_ppm,r.listed,r.active]),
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
  assert.equal(await fees('start',false),true);
  assert.equal(await fees('advance'),false);
  const refused=await fees('route_capacity');
  assert.deepEqual([refused.failed,refused.ready,refused.last_sync_code.some,refused.last_success],
    [true,false,7,full.capacity.last_success]);
  assert.deepEqual(await fees('routes'),full.routes);
  assert.deepEqual(await fees('tokens'),[]);
  assert.equal((await fees('status')).phase,0);
  assert.equal(await fees('request',1n,2,0,0,0n,2,0n,bytes(gov)),false);
  assert.equal(await govern('retire',extra),true);
  const restored=await sync(32);
  assert.deepEqual(restored.routes,full.routes);
  const revenue=(await govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await bank.balance(registry)],[99n,13n,0n,112n]);
  console.log('J19_CAPACITY',JSON.stringify({syncedThrough:32,bytes:registryWire.pools.encodeResponse(full.rows).length,
    extra:33,code:refused.last_sync_code.some,restored:restored.capacity.used,earned:String(revenue.earned)}));
}
