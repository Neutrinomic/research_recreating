// One registered market, two real LPs, three fills and two generations.
// The old catalog client stays in use for reads and updates after KEEP.
import {Assert} from 'node:assert';
import {alice,bob,deadline,install,intent,named,waitFor} from '../../../test/rehearse.mjs';
import {active,loadPool} from '../../registry/test/rehearse.mjs';
import {bytes,client,digest} from '../../registry/test/wallet.mjs';
import {image,liquidity} from '../../index/test/rehearse.mjs';
import {adapter} from '../../index/test/consent.mjs';
export {args} from '../../../test/chunked.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const worker = named('catalog14-maintainer'), watcher = named('catalog14-watcher');
const catalog = (ctx,release,who=ctx.sender) => (...args) => ctx.callAs(who,release,...args);
const owners = [alice,bob,watcher];
const limit = n => BigInt(n)*32768n+967232n;
const C14 = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const V5 = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';

async function setup(ctx) {
  const baseline = await image('registry',process.env.RANGESWAP_REGISTRY_DIR);
  const release = await loadPool();
  assert.equal(digest(baseline.wasm),V5);
  assert.equal(digest(release.wasm),C14);
  const canisterId = await install(ctx,baseline.wasm,baseline.constructor.encode([null]));
  const registry = {...ctx,canisterId,baseline};
  const f = await active(registry,release);
  const admin = client(ctx.pic,f.id,f.wire,f.gov);
  const user = p => client(ctx.pic,f.id,f.wire,p);
  assert.equal(await admin('set_mode',0),true);
  const desk = user(alice), {fee0,fee1} = await desk('metadata');
  const expires = await deadline(ctx.pic), fees = {fee0,fee1,expires};
  const ledgers = [f.bank,f.token].sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  for (const [i,t] of ledgers.entries()) {
    const amount = 20000n;
    await t.mint(alice,amount+2n*t.fee);
    const approval = await t.as(alice).icrc2_approve({
      spender:{owner:f.id,subaccount:[]},amount:amount+t.fee,expected_allowance:[0n],
      expires_at:[],from_subaccount:[],fee:[t.fee],memo:[],created_at_time:[],
    });
    assert.ok('Ok' in approval);
    const req = intent(i+1,4,amount,{...fees,zero_for_one:i===0});
    assert.equal(await desk('submit',req),0);
    assert.equal((await waitFor(ctx.pic,desk,req.id)).decision,5);
    assert.equal(await t.balance(f.id),amount);
  }
  const command = (who,id,op,args) => liquidity({pic:ctx.pic,desk:user(who),expires},id,op,{...fees,...args});
  for (const id of [3n,4n]) {
    await command(alice,id,1,{lower:-60,upper:60,desired0:3000n,desired1:3000n});
  }
  return {f,registry,release,admin,user,command,fees,pool:bytes(f.id)};
}

async function trade(ctx,s,id,amount,direction) {
  const desk = s.user(alice);
  const q = await desk('quote',direction,amount);
  assert.ok(q.gross>0n);
  const req = intent(id,0,amount,{...s.fees,zero_for_one:direction,partial:true,minimum:q.gross});
  assert.equal(await desk('submit',req),0);
  const row = await waitFor(ctx.pic,desk,id);
  assert.deepEqual([row.decision,row.used,row.gross,row.fee],[2,q.used,q.gross,q.fee]);
  const sequence = id-4n;
  const fill = {zero_for_one:direction,requested:amount,effective:q.used,minimum:q.gross,
    swap_fee:q.fee,residual:amount-q.used,gross:q.gross};
  assert.deepEqual((await desk('activity_record',sequence)).some,fill);
  return {sequence,fill};
}

async function state(call,pool) {
  const display = (await call('metadata',pool)).some;
  const holdings = async owner => (await call('positions',pool,bytes(owner),display.published.some,0n,32)).some;
  return {
    display, holdings:[await holdings(alice),await holdings(bob)],
    lists:await Promise.all(owners.map(p=>call('get_user_pools',bytes(p)))),
    admins:await call('get_admins'),changes:await call('admin_changes',0n,8),
    revision:(await call('service_info')).admin_revision,
    totals:(await call('totals',pool)).some, pending:await call('pending',pool,null),
    activity:await call('activity',pool,0n,100), capacity:(await call('fill_capacity',pool)).some,
  };
}

async function authority(s) {
  const {f,user,admin} = s;
  return [await user(alice)('balances'),await user(bob)('balances'),await admin('metadata'),
    await admin('activity_status'),await admin('transaction_archive',0,null),
    await f.bank.balance(f.id),await f.token.balance(f.id),await f.govern('metadata')];
}

async function comparePositions(s,holdings) {
  for (const [i,rows] of holdings.entries()) {
    for (const row of rows) {
      const {id,owner,lower,upper,liquidity,principal0,principal1,income0,income1,order,state}
        = await s.admin('position',row.id);
      assert.deepEqual(owner,bytes(owners[i]));
      assert.deepEqual(row,{id,owner,lower,upper,liquidity_low:liquidity[0],liquidity_high:liquidity[1],
        principal0,principal1,income0,income1,order,state});
    }
  }
}

async function previews(ctx,s,release) {
  const app = adapter({...ctx,baseline:release});
  const show = ['follow',s.pool,true], remove = ['remove_if_empty',s.pool];
  const hidden = await app.fields(bob,show);
  assert.deepEqual([hidden.Catalog,hidden.Pool,hidden.Registry,hidden['Creation number'],hidden.Account,
    hidden['Currently listed']],[ctx.canisterId.toText(),s.f.id.toText(),s.registry.canisterId.toText(),
    String(s.f.creation),bob.toText(),'No']);
  const checked = await app.fields(watcher,remove);
  assert.equal(checked['Currently listed'],'Yes');
  assert.match(checked.Effect,/confirmed empty/);
  for (const p of [alice,bob]) assert.ok((await app.call(p,remove)).Err.ConsentMessageUnavailable);
  return {hidden,checked,show:app.encode(show),remove:app.encode(remove)};
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wire.owner_pools_page,undefined);
  const s = await setup(ctx), {pool} = s;
  const old = catalog(ctx,ctx.baseline), operator = catalog(ctx,ctx.baseline,worker);
  assert.equal(await old('register',pool,bytes(s.registry.canisterId)),true);
  assert.equal(await old('set_admins',0n,[bytes(worker),bytes(bob)]),0);
  assert.equal(await old('set_admins',1n,[bytes(worker)]),0);
  assert.equal(await operator('refresh',pool,8),true);
  const published = (await old('metadata',pool)).some.published.some;
  await comparePositions(s,(await state(old,pool)).holdings);
  assert.equal(await catalog(ctx,ctx.baseline,bob)('follow',pool,false),true);
  assert.equal(await catalog(ctx,ctx.baseline,watcher)('follow',pool,true),true);
  // Alice owns both positions. A failed removal still starts the cooldown.
  const remove = ['remove_if_empty',pool];
  assert.equal((await adapter(ctx).fields(alice,remove)).Account,alice.toText());
  assert.equal(await catalog(ctx,ctx.baseline,alice)(...remove),false);

  s.fills = [await trade(ctx,s,5n,12000n,true),await trade(ctx,s,6n,500n,false),await trade(ctx,s,7n,100n,true)];
  assert.ok(s.fills[0].fill.residual>0n);
  await s.command(alice,8n,6,{position:1n,other:bytes(bob)});
  assert.equal(await operator('ingest',pool,2),true);
  assert.equal(await old('acknowledge',pool,1n),true);
  assert.equal(await operator('refresh',pool,1),true);
  const saved = await state(old,pool);
  const {display,totals,capacity} = saved;
  assert.deepEqual([display.cursor,display.dirty,display.published.some],[1n,true,published]);
  assert.ok(display.records>published);
  assert.deepEqual(saved.holdings.map(rows=>rows.map(r=>r.id)),[[1n,2n],[]]);
  assert.deepEqual((await s.admin('position',1n)).owner,bytes(bob));
  assert.deepEqual(saved.lists,[[pool],[],[pool]]);
  assert.deepEqual([saved.revision,saved.admins,saved.changes.map(r=>r.admins)],
    [2n,[bytes(worker)],[[bytes(worker),bytes(bob)],[bytes(worker)]]]);
  assert.deepEqual(saved.activity,s.fills.slice(0,2));
  assert.deepEqual(saved.pending,[s.fills[1]]);
  assert.deepEqual([totals.count,totals.saved,totals.observed_count],[2n,1n,3n]);
  assert.deepEqual([capacity.catalog_limit,capacity.catalog_count,capacity.observed_backlog],[limit(64),2n,1n]);
  const source = await authority(s);
  assert.deepEqual([source[4].state.completed,source[4].state.acknowledged],[8,0]);
  const consent = await previews(ctx,s,ctx.baseline);
  assert.deepEqual(await state(old,pool),saved);
  return {...s,old,operator,saved,consent,source};
}

async function finishScan(s,read) {
  const {pool,saved,operator,old} = s;
  assert.equal(await operator('refresh',pool,1),true);
  const second = await state(read,pool);
  assert.equal(second.display.cursor,2n);
  assert.deepEqual(second.holdings,saved.holdings);
  // An exact page multiple needs an empty final page to publish.
  assert.equal(await read('refresh',pool,1),true);
  const published = await state(old,pool);
  const rev = published.display.published.some;
  assert.deepEqual([rev,published.display.cursor,published.display.dirty],[saved.display.records,0n,false]);
  assert.deepEqual(published.holdings.map(rows=>rows.map(r=>r.id)),[[2n],[1n]]);
  await comparePositions(s,published.holdings);
  assert.deepEqual(published.lists,saved.lists);
  assert.equal(await read('positions',pool,bytes(alice),saved.display.published.some,0n,1),null);
  assert.deepEqual((await read('owner_pools_page',bytes(bob),null,1)).some,
    {owner:bytes(bob),pools:[],examined:1,next:null});
  assert.deepEqual(await authority(s),s.source);
  return published;
}

async function exportFills(s,read) {
  const {pool,old,operator,fills} = s;
  assert.equal(await old('acknowledge',pool,1n),true);
  assert.equal(await read('acknowledge',pool,3n),false);
  assert.equal(await operator('ingest',pool,1),true);
  assert.equal(await read('ingest',pool,8),true);
  assert.equal(await old('acknowledge',pool,3n),false);
  assert.deepEqual(await read('pending',pool,null),fills.slice(1));
  assert.equal(await old('acknowledge',pool,2n),true);
  assert.equal(await read('acknowledge',pool,2n),true);
  assert.deepEqual(await old('pending',pool,null),[fills[2]]);
  assert.equal(await read('acknowledge',pool,3n),true);
  const {totals,capacity,pending,activity} = await state(old,pool);
  assert.deepEqual([pending,activity,totals.count,totals.saved],[[],fills,3n,3n]);
  assert.deepEqual([capacity.catalog_count,capacity.observed_backlog,capacity.reserved_remaining],[3n,0n,32765n]);
  const [a,b,c] = fills.map(r=>r.fill);
  const sums = [a.effective+c.effective,b.effective,b.gross,a.gross+c.gross,a.swap_fee+c.swap_fee,b.swap_fee];
  assert.deepEqual([totals.input0,totals.input1,totals.output0,totals.output1,totals.fees0,totals.fees1],
    sums.map(value=>[value,0n]));
  assert.deepEqual(await authority(s),s.source);
}

async function restart(s,read,published) {
  const {pool,operator,old} = s;
  assert.equal(await operator('refresh',pool,1),true);
  await s.command(bob,1n,6,{position:1n,other:bytes(alice)});
  await s.command(alice,9n,6,{position:2n,other:bytes(bob)});
  for (const cursor of [1n,2n]) {
    assert.equal(await operator('refresh',pool,1),true);
    const partial = await state(read,pool);
    assert.deepEqual([partial.display.cursor,partial.display.dirty,partial.holdings],[cursor,true,published.holdings]);
    assert.ok(partial.display.records>published.display.records);
  }
  assert.equal(await old('refresh',pool,1),true);
  const done = await state(read,pool);
  assert.deepEqual(done.holdings.map(rows=>rows.map(r=>r.id)),[[1n],[2n]]);
  await comparePositions(s,done.holdings);
  assert.deepEqual([done.display.dirty,done.display.positions,done.lists],[false,2n,published.lists]);
  return done;
}

async function replacement(ctx,s,read) {
  const {registry,release,f,pool,old} = s;
  const {bank,token,gov,govern,creation,found} = f;
  assert.equal(await govern('retire',creation),true);
  const id = await install(ctx,release.wasm,release.arg);
  const reg = bytes(registry.canisterId), next = bytes(id);
  assert.equal(await client(ctx.pic,id,release.wire,ctx.sender)('authorize_registry',reg),true);
  await ctx.pic.updateCanisterSettings({canisterId:id,sender:ctx.sender,controllers:[gov,registry.canisterId]});
  assert.equal(await govern('queue_pool',next),0);
  const creator = named('catalog14-next'), create = client(ctx.pic,registry.canisterId,registry.baseline.wire,creator);
  const expires = await deadline(ctx.pic);
  await bank.mint(creator,12n);
  await bank.approve(creator,10n);
  assert.equal((await create('move_funds',1n,2,8n,2n,expires)).state,2);
  const ticket = await create('issue',2n,bytes(bank.id),bytes(token.id),3000,3n,expires);
  assert.equal(ticket.state,4);
  const made = await create('create_pool',3n,ticket.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(made.state,2);
  assert.ok(made.creation>creation);
  const key = ['get_pool',found.ledger1,found.ledger0,found.tier];
  assert.equal((await govern(...key)).some.creation,made.creation);
  assert.equal((await old(...key)).some.creation,creation);
  assert.equal(await read('register',next,reg),false);
  assert.equal(await old('refresh',pool,8),true);
  assert.equal(await read(...key),null);
  assert.equal(await old('register',next,reg),true);
  assert.equal(await read('refresh',next,1),true);
  const archived = await state(old,pool);
  assert.deepEqual([archived.display.retired,archived.display.creation,archived.totals.saved],[true,creation,3n]);
  assert.deepEqual(archived.holdings.map(rows=>rows.map(r=>r.id)),[[1n],[2n]]);
  await comparePositions(s,archived.holdings);
  assert.deepEqual(archived.activity,s.fills);
  const latest = (await old(...key)).some;
  assert.deepEqual([latest.pool,latest.creation,latest.positions,latest.retired],[next,made.creation,0n,false]);
  const cap = (await read('fill_capacity',next)).some;
  assert.deepEqual([cap.count,cap.catalog_count,cap.reserved_remaining],[0n,3n,32768n]);
  assert.equal(await catalog(ctx,ctx.baseline,bob)('follow',next,true),true);
  const ids = await old('pools',null,64);
  assert.equal(ids.length,2);
  const users = [[alice,pool],[bob,next]];
  for (const [p,visible] of users) {
    const owner = bytes(p);
    assert.deepEqual(await old('get_user_pools',owner),[visible]);
    const first = (await read('owner_pools_page',owner,null,1)).some;
    const last = (await read('owner_pools_page',owner,first.next,1)).some;
    const shown = x=>Buffer.from(x).equals(visible)?[x]:[];
    assert.deepEqual(first,{owner,pools:shown(ids[0]),examined:1,next:{some:ids[0]}});
    assert.deepEqual(last,{owner,pools:shown(ids[1]),examined:1,next:null});
    assert.deepEqual([...first.pools,...last.pools],[visible]);
  }
  return made.creation;
}

export async function verify(ctx) {
  const {current,state:s} = ctx;
  const {old,pool,saved,operator} = s;
  assert.equal(current.wire.owner_pools_page.mode,'query');
  const read = catalog(ctx,current);
  const expected = {...saved,capacity:{...saved.capacity,catalog_limit:limit(128)}};
  for (const call of [old,read]) assert.deepEqual(await state(call,pool),expected);
  for (const wire of [ctx.baseline,current]) {
    assert.deepEqual(await previews(ctx,s,wire),s.consent);
    await assert.rejects(catalog(ctx,wire,bob)('refresh',pool,1),/controller required/);
    await assert.rejects(catalog(ctx,wire,worker)('acknowledge',pool,2n),/controller required/);
  }
  assert.equal(await old('set_admins',1n,[]),2);
  assert.deepEqual(await state(read,pool),expected);
  const published = await finishScan(s,read);
  await exportFills(s,read);
  const done = await restart(s,read,published);
  assert.equal(await old('set_admins',2n,[]),0);
  await assert.rejects(operator('ingest',pool,8),/controller required/);
  assert.deepEqual(await read('get_admins'),[]);
  assert.deepEqual((await old('admin_changes',0n,8)).slice(0,2),saved.changes);
  assert.equal((await read('service_info')).admin_revision,3n);
  await ctx.pic.advanceTime(61000);
  await ctx.pic.tick(1);
  const remove = ['remove_if_empty',pool];
  assert.equal((await adapter(ctx).fields(alice,remove)).Account,alice.toText());
  assert.equal(await catalog(ctx,current,alice)(...remove),false);
  assert.equal(await catalog(ctx,ctx.baseline,watcher)(...remove),true);
  assert.deepEqual(await read('get_user_pools',bytes(watcher)),[]);
  const second = await replacement(ctx,s,read);
  console.log('CATALOG14_CONTINUITY',JSON.stringify({
    registry:V5,pool:C14,creations:[s.f.creation,second],limits:[saved.capacity.catalog_limit,limit(128)],
    revisions:[saved.display.published.some,published.display.published.some,done.display.published.some],
    initial:[saved.totals.saved,saved.totals.count,saved.totals.observed_count],
    saved:done.totals.saved,adminChanges:3,
  },(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Both catalog clients retained ownership, consent and grants. Scans resumed and restarted, three fills exported once and replacement preserved the retired LPs.';
}
