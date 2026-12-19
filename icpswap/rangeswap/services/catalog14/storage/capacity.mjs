// Local PocketIC only. Build the prefix on a disposable measurement fixture.
// The installed release itself must import both final short pages after KEEP.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {sourceFactory} from '../../index/test/growth.mjs';
import {alice} from '../../../test/rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

const POOLS=128, PREFIX=32_768n, SOURCE=1_000_000n;
const SHARED=SOURCE-PREFIX, LIMIT=BigInt(POOLS)*PREFIX+SHARED;
const OUTPUT=(name,data)=>console.log('STORAGE14_'+name,
  JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v));
const key=pool=>Buffer.from(pool).toString('hex');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const expectedFill={zero_for_one:true,requested:8n,effective:7n,minimum:4n,swap_fee:1n,residual:1n,gross:5n};

async function measure({pic,sender,canisterId},image,phase,pools,rows) {
  const request=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply=await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),arg:request});
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,idle_cycles_burned_per_day:IDL.Nat,
    memory_size:IDL.Nat,memory_metrics:metrics,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply);
  const module=key(s.module_hash[0]);
  assert.equal(module,image.wasmSha256);
  OUTPUT('POINT',{phase,pools,rows,module,cycles:s.cycles,idle:s.idle_cycles_burned_per_day,
    heap:s.memory_metrics.wasm_memory_size,stable:s.memory_metrics.stable_memory_size,bytes:s.memory_size});
}

async function list(read,pools) {
  const first=await read('pools',null,64);
  assert.equal(first.length,64);
  const second=await read('pools',{some:first.at(-1)},64);
  assert.equal(second.length,64);
  assert.deepEqual(await read('pools',{some:second.at(-1)},64),[]);
  const ordered=[...first,...second].map(key);
  assert.equal(new Set(ordered).size,POOLS);
  assert.deepEqual([...ordered].sort(),pools.map(key).sort());
  // An owner with no indexed positions gets two empty pages. The first
  // cursor must still advance across the entire first half of the catalog.
  const owner=alice.toUint8Array();
  const page=(await read('owner_pools_page',owner,null,64)).some;
  assert.deepEqual([page.owner,page.examined,page.pools,page.next.some],[owner,64,[],first.at(-1)]);
  const end=(await read('owner_pools_page',owner,page.next,64)).some;
  assert.deepEqual([end.owner,end.examined,end.pools,end.next],[owner,64,[],null]);
  assert.deepEqual(await read('get_user_pools',owner),[]);
  return ordered;
}

async function audit(read,pools,full) {
  const ordered=await list(read,pools);
  const rows=[];
  let sum=0n;
  for(const [index,pool] of pools.entries()) {
    const expected=(index===0?SOURCE:PREFIX)-(!full && [0,POOLS-1].includes(index)?3n:0n);
    const cap=(await read('fill_capacity',pool)).some;
    const t=(await read('totals',pool)).some;
    const reserved=expected<PREFIX?PREFIX-expected:0n;
    const shared=full?0n:3n;
    assert.deepEqual([cap.count,cap.observed_count,cap.observed_backlog,cap.pool_limit],
      [expected,SOURCE,SOURCE-expected,SOURCE]);
    assert.deepEqual([cap.reserved_prefix,cap.reserved_remaining,cap.shared_limit,cap.shared_remaining,
      cap.remaining,cap.catalog_limit,cap.catalog_count],
      [PREFIX,reserved,SHARED,shared,reserved+shared,LIMIT,full?LIMIT:LIMIT-6n]);
    assert.deepEqual([t.count,t.observed_at,t.observed_count,t.saved],
      [expected,cap.observed_at,SOURCE,index===0?(full?2n:1n):0n]);
    assert.deepEqual([t.input0,t.input1,t.output0,t.output1,t.fees0,t.fees1],
      [7n*expected,0n,0n,5n*expected,expected,0n].map(v=>[v,0n]));
    const tail=await read('activity',pool,expected-1n,8);
    assert.deepEqual(tail.map(x=>x.sequence),[expected]);
    assert.deepEqual({...tail[0].fill},expectedFill);
    rows.push({pool:key(pool),cap,t});
    sum+=expected;
  }
  assert.equal(sum,full?LIMIT:LIMIT-6n);
  return {ordered,rows};
}

export async function seed(ctx) {
  const {baseline,call,callAs}=ctx;
  assert.equal(baseline.wasmSha256,process.env.STORAGE14_FIXTURE);
  assert.ok(baseline.wire.populate_for_measurement);
  const read=(name,...args)=>call(baseline,name,...args);
  const register=await sourceFactory(ctx);
  const pools=[];
  let rows=0n;
  await measure(ctx,baseline,'empty',0,rows);
  for(let n=1;n<=POOLS;n++) {
    const pool=await register();
    pools.push(pool);
    assert.equal(await read('ingest',pool,8),true);
    if(n===1) {
      assert.equal((await read('fill_capacity',pool)).some.catalog_limit,LIMIT);
      await assert.rejects(callAs(alice,baseline,'populate_for_measurement',pool,9n),/controller required/);
      assert.equal((await read('totals',pool)).some.count,8n);
    }
    const points=n===1?[PREFIX,65_536n,250_000n,500_000n,SOURCE-3n]:[n===POOLS?PREFIX-3n:PREFIX];
    let count=8n;
    rows+=8n;
    for(const point of points) {
      while(count<point) {
        const end=count+8192n>point?point:count+8192n;
        assert.equal(await read('populate_for_measurement',pool,end),end);
        rows+=end-count;
        count=end;
      }
      const cap=(await read('fill_capacity',pool)).some;
      assert.deepEqual([cap.count,cap.catalog_count],[count,rows]);
      if(n===1 || n%16===0) await measure(ctx,baseline,'seed',n,rows);
    }
  }
  assert.equal(rows,LIMIT-6n);
  assert.equal(await read('acknowledge',pools[0],1n),true);
  const retained=await audit(read,pools,false);
  const extra=await register(SOURCE,false);
  OUTPUT('PREFIX',{pools:pools.length,rows,order:digest(retained.ordered.join(','))});
  return {pools,retained,extra};
}

export async function verify(ctx) {
  const {current,call,state:{pools,retained,extra}}=ctx;
  assert.equal(current.wasmSha256,process.env.STORAGE14_RELEASE);
  assert.equal(current.wire.populate_for_measurement,undefined);
  const read=(name,...args)=>call(current,name,...args);
  await measure(ctx,current,'restored',POOLS,LIMIT-6n);
  assert.deepEqual(await audit(read,pools,false),retained);
  const busy=pools[0],other=pools[1],last=pools.at(-1);
  const metadata=(await read('metadata',last)).some;
  assert.deepEqual(metadata.pool,last);
  assert.deepEqual((await read('get_pool',metadata.token1.id,metadata.token0.id,metadata.fee_ppm)).some,metadata);
  assert.equal((await read('pending',busy,null))[0].sequence,2n);
  assert.deepEqual((await read('activity',busy,PREFIX-2n,4)).map(x=>x.sequence),
    [PREFIX-1n,PREFIX,PREFIX+1n,PREFIX+2n]);

  // Shared space runs out while the last pool still has three protected slots.
  assert.equal(await read('ingest',busy,8),true);
  const room=(await read('fill_capacity',last)).some;
  assert.deepEqual([room.shared_remaining,room.reserved_remaining,room.remaining,room.catalog_count],
    [0n,3n,3n,LIMIT-3n]);
  const before=await read('totals',other);
  assert.equal(await read('ingest',other,8),false);
  assert.deepEqual(await read('totals',other),before);
  await measure(ctx,current,'shared-spent',POOLS,LIMIT-3n);
  assert.equal(await read('ingest',last,8),true);
  const exhausted=await read('totals',last);
  assert.equal(await read('ingest',last,8),false);
  assert.deepEqual(await read('totals',last),exhausted);
  assert.equal(await read('ingest',busy,8),true); // Already caught up.
  assert.equal(await read('acknowledge',busy,3n),false);
  assert.equal(await read('acknowledge',busy,2n),true);
  assert.equal(await read('acknowledge',busy,2n),true);
  assert.equal((await read('pending',busy,null))[0].sequence,3n);
  assert.equal(await read('register',extra,Principal.anonymous().toUint8Array()),false);
  assert.equal(await read('metadata',extra),null);
  const full=await audit(read,pools,true);
  assert.deepEqual(full.ordered,retained.ordered);
  await measure(ctx,current,'full',POOLS,LIMIT);
  OUTPUT('FULL',{pools:full.rows.length,order:digest(full.ordered.join(',')),
    counts:full.rows.map(x=>x.cap.count),backlog:full.rows.at(-1).cap.observed_backlog,
    saved:full.rows[0].t.saved,remaining:full.rows.at(-1).cap.remaining});
  return 'V2 preserved all 128 feed totals across KEEP, filled both short pages, refused exhausted growth and retained acknowledgement order.';
}
