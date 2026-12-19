// Local J20/J21. Leave distinct Reactor, catalog import and export cursors
// across a registered KEEP. Only the trader can settle the held withdrawal.
import {Assert} from 'node:assert';
import {closeSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deadline, intent, waitFor} from '../../test/rehearse.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {releases, V5} from './images.mjs';
import {local, selection} from './local.mjs';
import {orderFixture} from './order-exit.mjs';
import {installCatalog} from './connect-catalog.mjs';
import {connect} from './connect.mjs';
export {args} from './fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const V2 = '4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161';
const json = x => JSON.stringify(x, (_,v) => typeof v === 'bigint' ? String(v) : v);
const balances = (t, owner) => Promise.all(t.ledgers.map(l => l.balance(owner)));
const heights = t => Promise.all(t.ledgers.map(async l => (await l.admin.icrc3_get_blocks([])).log_length));

async function temporary(run) {
  const dir = mkdtempSync(join(tmpdir(), 'rangeswap-connected-'));
  try { return await run(dir); }
  finally { rmSync(dir, {recursive:true, force:true}); }
}

// All swaps stay in the original range with liquidity 1,001,550. Two
// right inputs put the tick at 3. Subsequent pairs alternate 1 and 3.
async function trade(pic, old, fills) {
  const n = fills.length + 1, left = n > 1 && n % 2 === 1;
  const gross = left ? 99n : 98n, tick = n % 2 === 1 ? 1 : 3;
  const req = intent(n + 3, 0, 100n, {zero_for_one:left, minimum:gross,
    fee0:3n, fee1:2n, expires:await deadline(pic)});
  assert.equal(await old('submit', req), 0);
  const op = await waitFor(pic, old, req.id);
  assert.deepEqual([op.decision, op.used, op.gross, op.fee, op.tick], [2, 100n, gross, 1n, tick]);
  assert.equal(await old('submit', req), 0);
  const fill = {zero_for_one:left, requested:100n, effective:100n, minimum:gross,
    swap_fee:1n, residual:0n, gross};
  assert.deepEqual(await old('activity_record', BigInt(n)), {some:fill});
  fills.push(fill);
}

async function poll(pic, {pool, peer}, ready) {
  for (let i = 0; i < 64; i++) {
    await pic.tick(3);
    const producer = await pool('activity_status'), consumer = await peer('activity_status');
    if (ready(producer, consumer)) return {producer, consumer};
  }
  assert.fail('Reactor did not reach expected prefix');
}

export async function drain(pic, connection, confirmed) {
  const n = BigInt(confirmed);
  return poll(pic, connection, (a,b) => a.confirmed === n && !a.pending && b.count === n &&
    a.incoming === 0n && a.outgoing === 0n && b.incoming === 0n && b.outgoing === 0n);
}

async function prefix(s, confirmed, pending = false) {
  const {connection:{pool,peer},fills} = s;
  const a = await pool('activity_status'), b = await peer('activity_status');
  const count = BigInt(fills.length);
  assert.deepEqual([a.configured,a.consumer,a.count,a.confirmed,a.pending,a.incoming,a.outgoing],
    [true,false,count,confirmed,pending,0n,0n]);
  assert.deepEqual([b.configured,b.consumer,b.count,b.confirmed,b.pending,b.incoming,b.outgoing],
    [true,true,confirmed,0n,false,pending ? 1n : 0n,0n]);
  for (const [read,limit] of [[pool,count],[peer,confirmed]]) {
    for (let i = 0n; i < limit; i++)
      assert.deepEqual(await read('activity_record', i + 1n), {some:fills[Number(i)]});
    assert.equal(await read('activity_record', limit + 1n), null);
  }
  s.reactor.push({count:a.count,confirmed:a.confirmed,received:b.count,incoming:b.incoming,
    outgoing:a.outgoing,pending:a.pending});
}

async function projection(s, imported, saved) {
  const {catalog:{controller:read},t,fills} = s, id = bytes(t.id);
  const expected = fills.slice(0, imported).map((fill,i) => ({sequence:BigInt(i+1),fill}));
  assert.deepEqual(await read('activity', id, 0n, 100), expected);
  assert.deepEqual(await read('pending', id, null), expected.slice(saved));
  const totals = (await read('totals', id)).some;
  const cap = (await read('fill_capacity', id)).some;
  const n = BigInt(imported), high = BigInt(fills.length);
  assert.deepEqual([totals.observed_count,totals.count,totals.saved,cap.catalog_count,cap.observed_backlog],
    [high,n,BigInt(saved),n,high-n]);
  const sums = {input:[],output:[],fees:[]};
  for (const asset of [0,1]) {
    const sum = (field,left) => expected.reduce((v,r) => v + (r.fill.zero_for_one === left ? r.fill[field] : 0n), 0n);
    for (const [key,field,left] of [['input','effective',!asset],['output','gross',!!asset],['fees','swap_fee',!asset]]) {
      const value = sum(field,left);
      assert.deepEqual(totals[key+asset], [value,0n]);
      sums[key].push(value);
    }
  }
  s.cursors.push({observed:totals.observed_count,imported:totals.count,saved:totals.saved});
  return sums;
}

// The temporary exporter keeps its own source-bound records. A cursor
// alone cannot establish that the receiver saved the corresponding fill.
async function exportRow(ctx, s, directory, sequence, replay = false) {
  const {catalog, t, fills} = s, id = bytes(t.id);
  const rows = await catalog.controller('activity', id, sequence - 1n, 1);
  const fill = fills[Number(sequence - 1n)];
  assert.deepEqual(rows, [{sequence,fill}]);
  const receipt = json({registry:ctx.canisterId.toText(), pool:t.id.toText(), creation:t.creation,
    catalog:catalog.id.toText(),sequence,fill});
  const file = join(directory, 'fill-' + sequence + '.json');
  if (!replay) {
    writeFileSync(file, receipt, {flag:'wx',mode:0o600,flush:true});
    const parent = openSync(directory, 'r');
    try { fsyncSync(parent); } finally { closeSync(parent); }
  }
  assert.equal(readFileSync(file, 'utf8'), receipt);
  assert.equal(await catalog.controller('acknowledge', id, sequence), true);
}

async function publication(ctx, s) {
  const {t, old, catalog:{controller:read}} = s;
  const id = bytes(t.id), [left,right] = t.ledgers.map(l => bytes(l.id));
  const m = (await read('metadata', id)).some, records = (await old('metadata')).records;
  assert.deepEqual([m.pool,m.registry,m.creation,m.token0.id,m.token1.id,m.fee_ppm,m.spacing],
    [id,bytes(ctx.canisterId),t.creation,left,right,3000,60]);
  assert.deepEqual([m.published,m.records,m.dirty,m.cursor,m.positions,m.mode],
    [{some:records},records,false,0n,3n,0]);
  assert.deepEqual(await read('get_pool', right, left, 3000), {some:m});
  const rows = (await read('positions', id, bytes(t.lp), records, 0n, 32)).some;
  assert.deepEqual(rows.map(p => [p.id,p.order,p.state]), [[1n,0n,0],[2n,1n,1],[3n,2n,1]]);
  for (const row of rows) {
    const current = await old('position', row.id);
    for (const key of ['owner','principal0','principal1','income0','income1','order','state'])
      assert.deepEqual(row[key], current[key]);
  }
  return m;
}

async function funds(s, paid) {
  const {t, old, fills, connection:{pool}} = s;
  const finalTrade = fills.length === 10;
  const amount = paid ? 100n : 0n;
  const available = finalTrade ? [188n,7784n] : [90n,7884n];
  const inventory = finalTrade ? [8812n,3204n] : [8910n,3104n];
  const m = await old('metadata'), b = await old('balances');
  const vault = await balances(t,t.id), wallet = await balances(t,t.trader);
  const height = await heights(t);
  assert.deepEqual([m.inventory0,m.inventory1], inventory);
  assert.deepEqual([b.available0,b.available1,b.reserved0,b.reserved1,b.high],
    [...available,0n,100n-amount,BigInt(fills.length+3)]);
  assert.deepEqual(vault, [9000n,11088n-amount]);
  assert.deepEqual(wallet, [0n,paid ? 98n : 0n]);
  assert.deepEqual(height, [4n,paid ? 12n : 11n]);
  assert.deepEqual(await old('operation', 2n), paid ?? t.pending);
  const state = await pool('get_swap_record_state');
  const complete = 10 + fills.length + Number(!!paid);
  assert.deepEqual([state.completed,state.pending,state.acknowledged], [complete,complete,0]);
  return {inventory,available,held:b.reserved1,vault,heights:height,wallet,privateAck:state.acknowledged};
}

export async function prepare(ctx, images, directory) {
  if (!directory) return temporary(dir => prepare(ctx, images, dir));
  const management = pocket(ctx);
  const f = await orderFixture(ctx, images), [t] = f.targets;
  const catalog = await installCatalog(ctx);
  const connection = await connect(ctx, images, f, t, catalog);
  const {pic} = ctx, id = bytes(t.id), old = client(pic,t.id,images.source.wire,t.trader);
  const host = local(ctx,images,f);
  const s = {f,t,connection,catalog,host,old,fills:[],reactor:[],cursors:[],refused:[]};
  const {pool,peer} = connection, read = catalog.controller;
  const watch = connection.id.toText(), target = t.id.toText();
  assert.equal((await management.status(watch)).digest, images.source.wasmSha256);
  assert.equal((await management.status(catalog.id.toText())).digest, V2);
  assert.equal(await peer('activity_batch_limit'), 4);
  assert.equal(await pool('activity_batch_limit'), 0);
  for (let n = 0; n < 9; n++) await trade(pic, old, s.fills);
  assert.deepEqual(s.fills[0], s.fills[1]);
  assert.equal(await read('register', id, bytes(ctx.canisterId)), true);
  assert.equal(await read('refresh', id, 8), true);
  assert.equal(await read('ingest', id, 3), true);
  assert.equal(await read('acknowledge', id, 2n), false);
  await assert.rejects(catalog.as(t.trader)('acknowledge', id, 1n), /controller required/);
  await exportRow(ctx,s,directory,1n);
  await projection(s,3,1);
  s.published = await publication(ctx,s);
  s.before = await funds(s,null);
  const review = () => coordinator(directory,host,()=>null).review('connected',selection(f,images.source));
  const refusal = async (label,expected) => {
    await assert.rejects(review(),expected);
    assert.deepEqual(await host.backups(target), []);
    assert.equal(await host.mode(target), 0);
    assert.equal(await host.dispatchPaused(target,false), false);
    assert.equal((await f.govern('metadata')).changes, f.revision);
    s.refused.push(label);
  };
  await assert.rejects(old('flush_activity_batch',2), /controller required/);
  assert.equal((await peer('set_dispatch_paused',true)).paused,true);
  assert.equal(await pool('flush_activity_batch',2),2);
  await poll(pic,connection,(a,b) => a.pending && a.outgoing === 0n && b.incoming === 1n);
  await prefix(s,0n,true);
  assert.equal(await pool('flush_activity_batch',4),0);
  assert.equal(await old('flush_activity'),false);
  await refusal('pending',/Reactor/);
  await peer('set_dispatch_paused',false);
  await drain(pic,connection,2n);
  await prefix(s,2n);
  await management.stop(watch);
  try { await refusal('unavailable',/consumer unavailable/); }
  finally { await management.start(watch); }
  await drain(pic,connection,2n);
  return s;
}

async function upgrade(ctx, images, s, directory) {
  const {host,f,t,connection,refused} = s;
  const id = 'connected', pool = t.id.toText(), items = selection(f,images.source);
  let approval, registerCalls = 0;
  const stages = [];
  const open = () => coordinator(directory, {
    ...host,
    async record(target, creation, revision) {
      assert.equal(++registerCalls,1);
      assert.deepEqual([target,creation,revision],[pool,String(t.creation),f.revision]);
      const method = ctx.baseline.wire.record_pool_upgrade;
      const payload = method.encodeRequest([t.creation,bytes(t.id),images.source.hash,images.destination.hash,revision]);
      await ctx.pic.client.submitCall({canisterId:ctx.canisterId,sender:f.gov,method:method.methodName,payload});
      await ctx.pic.tick(12);
      throw Error('registration response lost');
    },
  }, key => key === id ? approval : null);
  approval = await open().review(id,items);
  assert.equal(await connection.pool('flush_activity_batch',3),3);
  await drain(ctx.pic,connection,5n);
  await prefix(s,5n);
  await assert.rejects(open().admit(id), /approved plan is stale/);
  assert.deepEqual(open().read(),[]);
  refused.push('stale');
  const updated = await open().review(id,items);
  assert.notEqual(updated.targets[0].initial.business,approval.targets[0].initial.business);
  approval = updated;
  await open().admit(id);
  const blocked = async (result,reason) => {
    assert.deepEqual(result,open().status(id));
    const [task] = result.tasks;
    assert.deepEqual([result.confirmed,task.stage,task.action,task.possibleOpen],
      [0,'Confirming','observeRegistration',false]);
    assert.match(task.error,reason);
    assert.equal((await f.govern('metadata')).changes,f.revision+1);
    assert.equal(await host.mode(pool),2);
    assert.equal(await host.dispatchPaused(pool,true),true);
    assert.equal((await host.backups(pool)).length,1);
    stages.push(task.stage);
    return task.id;
  };
  const task = await blocked(await open().run(id),/registration response lost/);
  approval = null;
  await blocked(await open().retry(id,task),/approval changed or missing/);
  refused.push('approval');
  approval = updated;
  const result = await open().retry(id,task);
  assert.deepEqual(result, open().status(id));
  const [done] = result.tasks;
  assert.deepEqual([done.stage,done.attempts,done.revision,result.confirmed,registerCalls],
    ['Done',3,f.revision+1,1,1],json(result));
  stages.push(done.stage);
  assert.deepEqual(await host.backups(pool),[]);
  assert.equal(await host.mode(pool),0);
  assert.equal(await host.dispatchPaused(pool,true),false);
  assert.equal((await host.profile(pool,String(t.creation))).digest,images.destination.wasmSha256);
  assert.deepEqual((await s.catalog.controller('metadata',bytes(t.id))).some,s.published);
  await prefix(s,5n);
  await projection(s,3,1);
  assert.deepEqual(await funds(s,null),s.before);
  return {registerCalls,stages};
}

async function finish(ctx, images, s, directory) {
  const {pic} = ctx, {f,t,connection,catalog,old,fills,host} = s;
  const {pool} = connection, read = catalog.controller, id = bytes(t.id);
  const current = client(pic,t.id,images.destination.wire,t.trader);
  const open = async () => (await current('owner_activity',[],32,true)).some.rows.map(r => r.operation.status);
  assert.deepEqual(await open(),[t.pending]);
  await trade(pic,old,fills);
  assert.equal(await read('ingest',id,8),true);
  await projection(s,10,1);
  await exportRow(ctx,s,directory,1n,true);
  assert.equal(await read('acknowledge',id,3n),false);
  for (let n = 2n; n <= 10n; n++) await exportRow(ctx,s,directory,n);
  await exportRow(ctx,s,directory,10n,true);
  const sums = await projection(s,10,10);
  assert.deepEqual(sums,{input:[400n,600n],output:[588n,396n],fees:[4n,6n]});
  // Neither catalog polling nor acknowledgement advances Reactor or the
  // owner's private archive. Only explicit pushes deliver the suffix.
  await prefix(s,5n);
  const held = await funds(s,null);
  assert.equal(await pool('flush_activity_batch',4),4);
  await drain(pic,connection,9n);
  await prefix(s,9n);
  assert.equal(await pool('flush_activity_batch',4),0);
  assert.equal(await old('flush_activity'),true);
  await drain(pic,connection,10n);
  assert.equal(await old('flush_activity'),false);
  await prefix(s,10n);
  assert.deepEqual(await funds(s,null),held);
  assert.deepEqual(await open(),[t.pending]);
  assert.equal(await pool('resume',2n),false);
  assert.equal(await old('resume',2n),true);
  const paid = await waitFor(pic,current,2n);
  const {state,gross,fee,block} = paid.output;
  assert.deepEqual([state,gross,fee,block],[4,100n,2n,{some:11n}]);
  for (const call of [old,current]) {
    assert.equal(await call('verify_receipt',2n,1,11n),true);
    assert.equal(await call('submit',t.hold),0);
    assert.equal(await call('resume',2n),false);
  }
  await pic.tick(12);
  assert.deepEqual(await open(),[]);
  const after = await funds(s,paid);
  assert.equal(await read('refresh',id,8),true);
  const fresh = await publication(ctx,s);
  assert.ok(fresh.records > s.published.records);
  assert.equal(await read('positions',id,bytes(t.lp),s.published.published.some,0n,32),null);
  assert.deepEqual(await projection(s,10,10),sums);
  const target = t.id.toText();
  assert.deepEqual(await host.observe(target,true),await host.observe(target,false));
  const end = (await f.govern('metadata')).changes;
  assert.equal(end,f.revision+1);
  const metrics = key => [s.before[key],held[key],after[key]];
  return {end,fills:sums,orders:fresh.positions-1n,
    inventory:metrics('inventory'),available:metrics('available'),held:metrics('held'),
    vault:metrics('vault'),heights:metrics('heights'),wallet:metrics('wallet'),privateAck:metrics('privateAck'),
    withdrawal:{gross,fee,net:after.wallet[1],block:block.some}};
}

export async function seed(ctx) {
  pocket(ctx);
  const images = await releases('direct');
  return temporary(async directory => {
    const s = await prepare(ctx,images,directory);
    const {f,t,connection,catalog,refused,reactor,cursors} = s;
    const result = await upgrade(ctx,images,s,directory);
    const totals = await finish(ctx,images,s,directory);
    console.log('UPGRADE14_CONNECTED',json({registry:V5,from:images.source.wasmSha256,
      to:images.destination.wasmSha256,catalogImage:V2,registryId:ctx.canisterId.toText(),
      pool:t.id.toText(),creation:t.creation,consumer:connection.id.toText(),catalog:catalog.id.toText(),
      ledgers:t.ledgers.map(l=>l.id.toText()),start:f.revision,...result,refused,reactor,cursors,...totals}));
    return 'Verified registered KEEP with distinct delivery and export cursors, two resting orders and one owner withdrawal.';
  });
}
