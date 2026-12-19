// Real local registry turns between pages of a paid 33-pool listing.
import assert from 'node:assert/strict';
import {bytes} from '../../../services/registry/test/wallet.mjs';
import {createMarket} from '../../fees-v4/test/capacity-keep.mjs';
export {args} from '../../../test/chunked.mjs';

const REGISTRY='be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const POOL='ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const LEDGER='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';

// PocketIC can finish a same-subnet scan in a single tick. Use a synthetic
// local application range for the registry, pools and fixture ledgers. The
// RSX runner's original receiver stays on its own subnet throughout.
async function separateMarket(ctx) {
  const {pic,canisterId}=ctx;
  const local=Object.create(pic);
  let subnet;
  local.createCanister=async options=>{
    if(subnet) return pic.createCanister({...options,targetSubnetId:subnet});
    const targetCanisterId=canisterId.constructor.fromUint8Array(Uint8Array.of(0,0,0,0,1,0,1,100,1,1));
    const id=await pic.createCanister({...options,targetCanisterId});
    subnet=await pic.getCanisterSubnetId(id);
    assert.notEqual(subnet.toText(),(await pic.getCanisterSubnetId(canisterId)).toText());
    return id;
  };
  local.installCode=options=>pic.installCode({...options,targetSubnetId:subnet});
  const market=await createMarket({...ctx,pic:local});
  assert.equal((await pic.getCanisterSubnetId(market.registry)).toText(),subnet.toText());
  assert.deepEqual([market.registryHash,Buffer.from(market.found.hash).toString('hex'),market.bank.hash],
    [REGISTRY,POOL,LEDGER]);
  return market;
}

export async function seed(ctx) {
  const {pic,call,baseline,canisterId,sender}=ctx;
  const {registry,registryWire,gov,govern,bank,found,create}=await separateMarket(ctx);
  const fees=(...args)=>call(baseline,...args);
  const height=async()=>(await govern('growth_capacity')).records;
  const version=async()=>(await govern('service_info')).ic_version;
  const page=(after=0n)=>govern('pools',3,after,32);
  const submit=(id,caller,m,...args)=>pic.client.submitCall({
    canisterId:id,sender:caller,method:m.methodName,payload:m.encodeRequest(args),
  });
  const answer=async(m,ticket)=>m.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));

  // Stop before claims. A recovery request for an older generation cannot
  // cancel a new refresh, even though its phase and active command match.
  async function publish(entries,priorGeneration) {
    assert.equal(await fees('start',true),true);
    const start=await fees('status');
    assert.equal(start.phase,6);
    if(priorGeneration!==undefined) {
      assert.ok(start.generation>priorGeneration);
      assert.equal(await fees('recover_worker',priorGeneration,6,0n,true),false);
      assert.deepEqual(await fees('status'),start);
    }
    assert.equal(await fees('advance'),true);
    const s=await fees('status');
    assert.deepEqual([s.phase,s.active.id,s.completed],[1,0n,0n]);
    assert.equal(await fees('recover_worker',s.generation,1,0n,true),true);
    const cap=await fees('route_capacity'),routes=await fees('routes');
    assert.deepEqual([cap.limit,cap.used,cap.listed,cap.remaining,cap.ready,cap.failed,cap.last_sync_code.some],
      [128,entries.length,entries.length,128-entries.length,true,false,0]);
    assert.deepEqual(routes.map(r=>[r.pool,r.token0,r.token1,r.fee_ppm,r.listed,r.active]),
      entries.map(r=>[r.id,r.ledger0,r.ledger1,r.tier,true,true]));
    assert.equal((await fees('tokens')).length,entries.length+1);
    return {cap,routes};
  }

  for(let size=1;size<31;size++) await create();
  const first=await page();
  assert.equal(first.length,31);
  const old=await publish(first);
  await create();
  const extra=await create();
  const head=await page(),tail=await page(head.at(-1).creation);
  assert.deepEqual([head.length,tail.map(row=>row.creation)],[32,[extra]]);
  assert.deepEqual(head.slice(0,31),first);
  const all=[...head,...tail];
  assert.ok(all.every(row=>Buffer.from(row.hash).toString('hex')===POOL));
  assert.deepEqual(await page(extra),[]);

  async function race(snapshot,retire) {
    await pic.tick(8);
    const before=await height(),initial=await govern('metadata');
    assert.equal(await fees('start',true),true);
    const base=await version();
    const pending=await submit(canisterId,sender,baseline.wire.advance);
    // Each replicated registry read advances ic_version. The registry's
    // journal height stays fixed. The first page is the preliminary probe.
    // Queue retirement early because it first awaits canister_status.
    const target=base+(retire?1n:3n);
    for(let i=0;i<16 && await version()<target;i++) await pic.tick(1);
    assert.equal(await version(),target);
    const flight=await fees('status');
    assert.ok(flight.phase===6 && flight.lease>0n);
    assert.equal(await height(),before);
    assert.deepEqual(await fees('routes'),snapshot.routes);
    assert.deepEqual(await fees('tokens'),[]);
    const method=retire?registryWire.retire:registryWire.approve_hash;
    const update=await submit(registry,gov,method,retire?found.creation:found.hash);
    if(retire) {
      // The versioned first page still includes the pool. Neither the
      // governance edit count nor the admission count detects its removal.
      await pic.tick(1);
      await pic.tick(1);
      assert.equal(await height(),before);
      assert.deepEqual(await page(),head);
      assert.ok(await version()>=base+4n);
    }
    await pic.tick(1);
    const after=await height();
    assert.equal(after,before+(retire?2n:1n));
    assert.equal(await answer(method,update),retire?true:0);
    assert.equal(await answer(baseline.wire.advance,pending),false);
    const cap=await fees('route_capacity'),status=await fees('status');
    assert.deepEqual([cap.failed,cap.ready,cap.last_sync_code.some],[true,false,10]);
    assert.deepEqual([cap.used,cap.listed,cap.remaining,cap.last_success],
      [snapshot.cap.used,snapshot.cap.listed,snapshot.cap.remaining,snapshot.cap.last_success]);
    assert.deepEqual([status.generation,status.phase,status.lease,status.sync_failed,status.completed,status.active.id],
      [flight.generation,0,0n,true,0n,0n]);
    assert.deepEqual(await fees('routes'),snapshot.routes);
    assert.deepEqual(await fees('tokens'),[]);
    assert.equal(await fees('request',1n,2,0,0,0n,2,0n,bytes(gov)),false);
    assert.deepEqual(await fees('logs',0n,32),[]);
    if(retire) assert.deepEqual(await govern('metadata'),initial);
    else {
      assert.deepEqual(await page(),head);
      assert.deepEqual(await page(head.at(-1).creation),tail);
    }
    console.log('J19_SCAN_CONFLICT',JSON.stringify({update:method.methodName,before:String(before),
      after:String(after),retained:cap.used,code:cap.last_sync_code.some,ready:cap.ready}));
    return flight.generation;
  }

  // First a real journal write with identical membership, then removal of
  // a first-page entry after its data has already been read.
  const full=await publish(all,await race(old,false));
  assert.deepEqual(full.routes.slice(0,31),old.routes);
  const generation=await race(full,true);
  assert.deepEqual(await page(),all.slice(1));
  assert.deepEqual(await page(extra),[]);
  assert.equal((await govern('pool_by_creation',found.creation)).some.phase,5);
  assert.equal(await fees('start',true),true);
  assert.equal(await fees('recover_worker',generation,6,0n,true),false);
  assert.equal(await fees('advance'),true);
  const live=await fees('status');
  assert.equal(live.phase,1);
  assert.equal(await fees('recover_worker',live.generation,1,0n,true),true);
  const cap=await fees('route_capacity'),routes=await fees('routes');
  assert.deepEqual([cap.used,cap.listed,cap.remaining,cap.ready,cap.failed,cap.last_sync_code.some],
    [33,32,95,true,false,0]);
  assert.equal(routes[0].listed,false);
  assert.deepEqual({...routes[0],listed:true},{...full.routes[0]});
  assert.deepEqual(routes.slice(1),full.routes.slice(1));
  assert.equal((await fees('tokens')).length,33);
  const audit=await fees('debug_log',0n,32);
  assert.deepEqual(audit.filter(row=>row.event===7).map(row=>row.code),[0,10,0,10,0]);
  const revenue=(await govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await bank.balance(registry)],
    [99n,13n,0n,112n]);
  console.log('J19_SCAN_RETRY',JSON.stringify({paid:33,used:cap.used,listed:cap.listed,earned:String(revenue.earned)}));
}
