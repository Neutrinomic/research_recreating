// The original controller prepares a partially scanned V1 pool with two
// ingested fills. Only the delegated principal ever signs worker calls.
import {Assert} from 'node:assert';
import {alice,bob,intent,named,waitFor} from '../../../../test/rehearse.mjs';
import {bytes,digest} from '../../../registry/test/wallet.mjs';
import {createCatalogSync} from '../operator.mjs';
export {args,seed} from '../../continuity/scenario.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const worker = named('catalog14-maintainer'), watcher = named('catalog14-watcher');
const v1 = 'ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2';
const v2 = '4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161';

function instrument(ctx) {
  const {pic,canisterId,current,state:s} = ctx;
  const catalog = bytes(canisterId), operator = bytes(worker), registry = bytes(s.registry.canisterId);
  const {id,ledger0,ledger1,tier,creation} = s.f.found;
  const entry = {id,ledger0,ledger1,tier,creation};
  const catalogWire = current.wire, poolWire = s.f.wire;
  const reads = [], writes = [], errors = [], visits = [];
  assert.notDeepEqual(operator,bytes(ctx.sender));
  assert.deepEqual(id,s.pool);

  // Assert outside the transport too, since the worker catches transport
  // errors. A method, target or payload violation must always fail this test.
  const transport = (write,after) => async (target,method,arg) => {
    let response;
    try {
      const local = Buffer.from(target).equals(catalog);
      if (!local) assert.deepEqual(target,s.pool);
      const wire = local ? catalogWire : poolWire;
      if (write) {
        assert.ok(local && ['refresh','ingest'].includes(method));
        writes.push(method);
      } else {
        const allowed = local ? ['metadata','fill_capacity','service_info','get_admins']
          : ['metadata','pool_terms','activity_status'];
        assert.ok(allowed.includes(method));
        reads.push((local?'catalog.':'pool.')+method);
      }
      const args = write ? [s.pool,8] : local && ['metadata','fill_capacity'].includes(method) ? [s.pool] : [];
      assert.deepEqual(arg,wire[method].encodeRequest(args));
      const req = {sender:worker,canisterId:local?canisterId:s.f.id,method,arg};
      response = await (write ? pic.updateCall(req) : pic.queryCall(req));
      if (write) assert.equal(wire[method].decodeResponse(response),true);
    } catch (e) {
      errors.push(String(e));
      throw e;
    }
    if (after) await after(method);
    return response;
  };
  const create = ({after,...options}={}) => createCatalogSync({catalog,registry,operator,
    adminRevision:2n,entries:[entry],catalogWire,poolWire,query:transport(false),
    update:transport(true,after),...options});
  async function check(name,job,refresh,ingest,updates=[]) {
    const r = await job.step();
    assert.deepEqual(errors,[],name);
    assert.deepEqual(r,{pool:s.pool,index:0,next:0,refresh,ingest},name);
    assert.equal(job.next,0);
    assert.deepEqual(writes,updates,name);
    assert.ok(reads.length>0,name);
    if (name==='preview') assert.deepEqual(new Set(reads),new Set(['catalog.metadata','catalog.fill_capacity',
      'catalog.get_admins','catalog.service_info','pool.metadata','pool.pool_terms','pool.activity_status']));
    visits.push({name,refresh:r.refresh,ingest:r.ingest,queries:reads.length,updates:writes.splice(0)});
    reads.length = 0;
  }
  return {create,check,entry,visits};
}

async function source(s) {
  const {user,admin,f} = s;
  return [await user(alice)('balances'),await user(bob)('balances'),await admin('metadata'),
    await admin('activity_status'),await admin('transaction_archive',0,null),
    await f.bank.balance(f.id),await f.token.balance(f.id),await f.govern('metadata')];
}

async function snapshot(read,pool) {
  const display = (await read('metadata',pool)).some;
  const positions = async p => (await read('positions',pool,bytes(p),display.published.some,0n,32)).some;
  return {display,holdings:[await positions(alice),await positions(bob)],
    lists:await Promise.all([alice,bob,watcher].map(p=>read('get_user_pools',bytes(p)))),
    admins:await read('get_admins'),changes:await read('admin_changes',0n,8),
    revision:(await read('service_info')).admin_revision,totals:(await read('totals',pool)).some,
    pending:await read('pending',pool,null),activity:await read('activity',pool,0n,100),
    capacity:(await read('fill_capacity',pool)).some};
}

async function published(s,read,authority,fills,revision) {
  const state = await snapshot(read,s.pool);
  assert.deepEqual(await snapshot(s.old,s.pool),state);
  const {display,holdings,totals,capacity} = state;
  const records = authority[2].records, count = BigInt(fills.length);
  assert.deepEqual([state.admins,state.revision,state.lists],[[bytes(worker)],revision,s.saved.lists]);
  assert.deepEqual([display.published.some,display.records,display.cursor,display.dirty],[records,records,0n,false]);
  assert.deepEqual(holdings.map(rows=>rows.map(r=>[r.id,r.owner])),[[[2n,bytes(alice)]],[[1n,bytes(bob)]]]);
  assert.deepEqual(state.activity,fills);
  assert.deepEqual(state.pending,fills.slice(1));
  assert.deepEqual([totals.count,totals.observed_count,totals.saved,capacity.catalog_count,
    capacity.observed_backlog],[count,count,1n,count,0n]);
  for (const [i,direction] of [true,false].entries()) {
    const sum = (field,zero) => fills.reduce((n,{fill})=>n+(fill.zero_for_one===zero ? fill[field] : 0n),0n);
    assert.deepEqual([totals['input'+i],totals['output'+i],totals['fees'+i]],
      [[sum('effective',direction),0n],[sum('gross',!direction),0n],[sum('swap_fee',direction),0n]]);
  }
  assert.deepEqual(await source(s),authority);
  return state;
}

async function nextFill(ctx,s) {
  const desk = s.user(alice), amount = 100n;
  const q = await desk('quote',false,amount);
  assert.ok(q.gross>0n);
  const req = intent(9n,0,amount,{...s.fees,zero_for_one:false,minimum:q.gross});
  assert.equal(await desk('submit',req),0);
  const row = await waitFor(ctx.pic,desk,req.id);
  assert.deepEqual([row.decision,row.used,row.gross,row.fee],[2,amount,q.gross,q.fee]);
  const fill = {zero_for_one:false,requested:amount,effective:amount,minimum:q.gross,
    swap_fee:q.fee,residual:0n,gross:q.gross};
  assert.deepEqual((await desk('activity_record',4n)).some,fill);
  return {sequence:4n,fill};
}

export async function verify(ctx) {
  const {state:s,current} = ctx;
  assert.deepEqual([digest(ctx.baseline.wasm),digest(current.wasm)],[v1,v2]);
  const {saved,old,pool} = s;
  const read = (...args) => ctx.call(current,...args);
  const inherited = {...saved,capacity:{...saved.capacity,catalog_limit:5161536n}};
  for (const call of [old,read]) assert.deepEqual(await snapshot(call,pool),inherited);
  const {create,check,entry,visits} = instrument(ctx);
  const preview = create(), live = create({dispatch:true});
  await check('preview',preview,'planned','planned');
  await check('wrong creation',create({dispatch:true,entries:[{...entry,creation:entry.creation+1n}]}),
    'identity','identity');
  assert.deepEqual(await snapshot(read,pool),inherited);
  await check('resume',live,'published','caught-up',['refresh','ingest']);
  const first = await published(s,read,s.source,s.fills,2n);
  assert.deepEqual(first.changes,saved.changes);
  await check('clean',live,'idle','idle');
  assert.deepEqual(await snapshot(old,pool),first);

  // Another trade advances both the source revision and the public feed.
  // A stale local grant must not work even if the same signer is restored.
  const fills = [...s.fills,await nextFill(ctx,s)], latest = await source(s);
  assert.ok(latest[2].records>first.display.records);
  assert.deepEqual([latest[4].state.completed,latest[4].state.acknowledged],[9,0]);
  await check('stale preview',preview,'planned','planned');
  assert.equal(await old('set_admins',2n,[]),0);
  await check('revoked',live,'grant','grant');
  assert.equal(await read('set_admins',3n,[bytes(worker)]),0);
  await check('superseded',live,'grant','grant');
  assert.deepEqual((await snapshot(read,pool)).display,first.display);

  // The controller intervenes after a successful refresh, before the next
  // permission check. Only an operator bound to the new revision may ingest.
  const fresh = create({dispatch:true,adminRevision:4n,after:async method=>{
    if (method==='refresh') assert.equal(await old('set_admins',4n,[]),0);
  }});
  await check('revoke between actions',fresh,'published','grant',['refresh']);
  const partial = await snapshot(old,pool);
  assert.deepEqual([partial.display.published.some,partial.revision,partial.admins],[latest[2].records,5n,[]]);
  assert.deepEqual([partial.pending,partial.activity],[first.pending,first.activity]);
  assert.equal(await read('set_admins',5n,[bytes(worker)]),0);
  await check('second regrant',fresh,'idle','grant');
  const losing = create({dispatch:true,adminRevision:6n,after:()=>{
    throw Error('Simulated loss of an accepted ingest reply');
  }});
  await check('lost ingest reply',losing,'idle','uncertain',['ingest']);
  const done = await published(s,read,latest,fills,6n);
  await check('restart',create({dispatch:true,adminRevision:6n}),'idle','idle');
  assert.deepEqual(await snapshot(read,pool),done);
  assert.deepEqual(await source(s),latest);
  assert.deepEqual(done.changes.map(r=>r.admins),[...saved.changes.map(r=>r.admins),
    [],[bytes(worker)],[],[bytes(worker)]]);
  console.log('CATALOG14_SYNC',JSON.stringify({creation:entry.creation,
    published:[saved.display.published.some,first.display.published.some,done.display.published.some],
    pending:done.pending.map(row=>row.sequence),saved:done.totals.saved,visits},
    (_,value)=>typeof value==='bigint'?String(value):value));
  return 'The operator resumed both tasks, respected revocation and recovered an accepted ingest without replay.';
}
