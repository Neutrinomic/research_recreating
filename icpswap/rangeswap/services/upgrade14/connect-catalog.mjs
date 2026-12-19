// One local V2 catalog, one registered source, no delegated maintenance or
// visibility overrides. The catalog is a public projection, never a ledger.
import {Assert} from 'node:assert';
import {readFile, realpath} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {bytes, digest, install} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
export const V2 = '4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161';
const manifestV2 = '86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a';
const manifestV1 = '841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62';
const issued = new WeakMap();
const hex = raw => Buffer.from(raw).toString('hex');
const id = raw => Principal.fromUint8Array(raw).toText();
const raw = text => bytes(Principal.fromText(text));
const prefix = 32768n, shared = 967232n, limit = prefix + shared;

async function checked(path, expected) {
  assert.equal(await realpath(path), path, 'unexpected catalog path');
  const data = await readFile(path);
  assert.equal(digest(data), expected, 'catalog digest mismatch for ' + path);
  return data;
}

async function image() {
  const base = version => fileURLToPath(new URL(
    '../../target/index/catalog-growth-v' + version + '/build/catalog.', import.meta.url));
  const path = base(1) + 'manifest.json';
  const before = await checked(path, manifestV1);
  const manifest = JSON.parse(await checked(base(2) + 'manifest.json', manifestV2));
  assert.deepEqual(manifest.canonicalBuild.compatibility.upgrade_from,
    {path, bytes:before.length, sha256:manifestV1});
  assert.deepEqual(manifest.canonicalBuild.features, []);
  assert.deepEqual(manifest.canonicalBuild.feature_options, []);
  assert.equal(manifest.wasmSha256, V2);
  // Verify every generated client dependency before the first module import.
  // As with the pool release loader these files stay immutable during use.
  const files = {};
  for (const suffix of ['wasm','wire.json','wire.runtime.mjs','wire.codec.mjs','wire.ts']) {
    const file = base(2) + suffix;
    const matches = manifest.outputs.filter(item => item.path === file);
    assert.equal(matches.length, 1, 'missing or duplicated catalog output');
    files[suffix] = await checked(file, matches[0].sha256);
    assert.equal(files[suffix].length, matches[0].bytes);
  }
  assert.equal(digest(files.wasm), V2);
  const {createPayloadCodec} = await import(pathToFileURL(base(2) + 'wire.runtime.mjs'));
  const methods = await import(pathToFileURL(base(2) + 'wire.ts'));
  const {constructor:init, types} = JSON.parse(files['wire.json']);
  const arg = createPayloadCodec({schema:init.request, bytes:init.requestBytes,
    allocation:init.requestAllocation, depth:init.requestDepth, nodes:init.requestNodes}, types).encode([null]);
  assert.deepEqual([...arg],[0]);
  assert.equal(methods.owner_pools_page.mode,'query');
  const wire = new Map(Object.entries(methods).map(([name,m]) => [name,{...m}]));
  return {wasm:files.wasm, arg, wire};
}

function checkStatus(status, controller, version) {
  assert.ok(version>0n && version<1n<<64n, 'invalid catalog version');
  assert.deepEqual(status,{version:String(version), digest:V2, state:'running',
    controllers:[controller]}, 'catalog authority or image changed');
}

export function assertCatalog(ctx, catalog) {
  pocket(ctx);
  const pin = issued.get(catalog);
  assert.ok(pin && pin.pic === ctx.pic, 'unrecognized local catalog');
  assert.equal(pin.instance, ctx.pic.client.instancePath);
  assert.equal(pin.server, ctx.pic.client.serverClient.baseUrl);
  assert.equal(pin.sender, ctx.sender.toText());
  assert.equal(pin.registry, ctx.canisterId.toText());
  assert.equal(pin.catalog, catalog.id.toText());
  return true;
}

export async function installCatalog(ctx) {
  const management = pocket(ctx);
  const {pic,sender,canisterId} = ctx;
  assert.ok(!sender.isAnonymous() && bytes(sender).length, 'authenticated controller required');
  const {wasm,arg,wire} = await image();
  const catalog = (await install(ctx, wasm, arg)).toText();
  const pin = {pic, sender:sender.toText(), registry:canisterId.toText(), catalog,
    instance:pic.client.instancePath, server:pic.client.serverClient.baseUrl};
  assert.equal(new Set([pin.sender,pin.registry,catalog]).size,3);
  const actor = (who, queriesOnly) => {
    const principal = Principal.fromText(who.toText());
    return async (name,...args) => {
      assertCatalog(ctx, handle);
      const method = wire.get(name);
      assert.equal(method?.methodName, name, 'unknown catalog binding');
      if (queriesOnly) assert.equal(method.mode,'query','catalog inventory permits only queries');
      const request = {sender:principal, canisterId:Principal.fromText(catalog),
        method:name, arg:method.encodeRequest(args)};
      const reply = await (method.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request));
      return method.decodeResponse(reply);
    };
  };
  const handle = Object.freeze({get id() { return Principal.fromText(catalog); },
    controller:actor(sender,false), as:who => actor(who,false)});
  const read = actor(sender,true);
  issued.set(handle,{...pin,read});
  const service = await read('service_info');
  assert.equal(id(service.catalog),catalog);
  checkStatus(await management.status(catalog),pin.sender,service.ic_version);
  return handle;
}

function people(t) {
  const owners = [...t.owners,...t.roles].map(bytes);
  owners.push(t.entry.creator);
  return [...new Map(owners.map(p => [hex(p),p])).values()];
}

async function ownerSnapshot(read, pool, revision, owner) {
  const pools = await read('get_user_pools',owner);
  assert.deepEqual(await read('owner_pools_page',owner,null,1),
    {some:{owner,pools,examined:1,next:null}}, 'catalog owner visibility');
  const positions = [];
  let after = 0n;
  for (;;) {
    const rows = (await read('positions',pool,owner,revision,after,32))?.some;
    assert.ok(rows && rows.length<=32 && positions.length+rows.length<=10000, 'catalog position page');
    for (const row of rows) {
      assert.ok(row.id>after && hex(row.owner)===hex(owner), 'catalog position order or owner');
      positions.push(row);
      after = row.id;
    }
    if (rows.length<32) return {owner,pools,positions};
  }
}

// This also works while the source pool is stopped. All reads are from
// the catalog and its management status. No refresh or acknowledgement.
export async function inspectCatalog(ctx,catalog,t) {
  assertCatalog(ctx,catalog);
  const pin = issued.get(catalog);
  const {read} = pin;
  const management = pocket(ctx);
  const status = await management.status(pin.catalog);
  const {cycles,...service} = await read('service_info');
  checkStatus(status,pin.sender,service.ic_version);
  assert.equal(id(service.catalog),pin.catalog);
  const admins = await read('get_admins'), changes = await read('admin_changes',0n,32);
  const pool = bytes(t.id);
  assert.deepEqual(await read('pools',null,64),[pool],'expected one registered catalog source');
  const display = (await read('metadata',pool))?.some;
  assert.ok(display?.published?.some,'missing catalog publication');
  assert.equal(id(display.registry),pin.registry);
  assert.deepEqual((await read('get_pool',t.entry.ledger1,t.entry.ledger0,t.entry.tier))?.some,
    display,'catalog lookup changed generation');
  const owners = [];
  for (const owner of people(t)) owners.push(await ownerSnapshot(read,pool,display.published.some,owner));
  const totals = (await read('totals',pool))?.some;
  const capacity = (await read('fill_capacity',pool))?.some;
  assert.ok(capacity && totals && totals.count<=limit,'catalog feed unavailable');
  const activity = [];
  for (;;) {
    const offset = BigInt(activity.length);
    const page = await read('activity',pool,offset,100);
    assert.equal(page.length,Math.min(100,Number(totals.count-offset)),'incomplete catalog activity');
    activity.push(...page);
    if (page.length<100) break;
  }
  // pending() exposes only the first unsaved page. The full suffix is
  // derived from saved and the complete, sequence-checked activity window.
  const pending = await read('pending',pool,null);
  const {cycles:remaining,...after} = await read('service_info');
  assert.deepEqual(after,service,'catalog changed during inventory');
  assert.deepEqual(await management.status(pin.catalog),status,'catalog authority changed during inventory');
  return {catalog:raw(pin.catalog), controller:raw(pin.sender), registry:raw(pin.registry),
    service, admins, changes, status, display, owners, totals, capacity, activity, pending};
}

function verifyFeed(snapshot,business) {
  const {activity,pending,totals,capacity} = snapshot;
  const {count,observed_count,observed_at,saved} = totals;
  assert.ok(!business.activity.consumer && saved>=0n && saved<=count && count<=observed_count &&
    observed_count<=limit, 'catalog prefix bounds');
  assert.equal(observed_count,BigInt(business.activity.count));
  assert.equal(observed_count,BigInt(business.fills.length));
  assert.equal(count,BigInt(activity.length));
  assert.ok(observed_at>=snapshot.display.labels_at || (!observed_at && !observed_count),
    'catalog observation predates registration');
  const sums = {input0:0n,input1:0n,output0:0n,output1:0n,fees0:0n,fees1:0n};
  for (const [i,row] of activity.entries()) {
    const source = business.fills[i];
    const fill = {zero_for_one:source.zero_for_one};
    for (const key of ['requested','effective','minimum','swap_fee','residual','gross']) {
      fill[key] = BigInt(source[key]);
    }
    assert.deepEqual(row,{sequence:BigInt(i+1),fill},'catalog fill differs from public activity');
    assert.ok(fill.effective + fill.residual === fill.requested && fill.effective>fill.swap_fee &&
      fill.gross>0n && fill.gross>=fill.minimum,'invalid catalog fill');
    const input = Number(!fill.zero_for_one);
    sums['input'+input] += fill.effective;
    sums['output'+(1-input)] += fill.gross;
    sums['fees'+input] += fill.swap_fee;
  }
  const limbs = Object.fromEntries(Object.entries(sums).map(([k,v]) => [k,[BigInt.asUintN(64,v),v>>64n]]));
  assert.deepEqual(totals,{count,observed_count,observed_at,saved,...limbs},'catalog directional totals');
  assert.deepEqual(pending,activity.slice(Number(saved),Number(saved)+100),'catalog pending prefix');
  assert.deepEqual(capacity,{count, observed_count, observed_at, observed_backlog:observed_count-count,
    pool_limit:limit, reserved_prefix:prefix, reserved_remaining:count<prefix ? prefix-count : 0n,
    shared_limit:shared, shared_remaining:count>prefix ? limit-count : shared, remaining:limit-count,
    catalog_limit:128n*prefix+shared, catalog_count:count},'catalog V2 capacity');
}

function publishedRow(p,owner) {
  return {id:BigInt(p.id),owner,lower:p.lower,upper:p.upper,
    liquidity_low:BigInt(p.liquidity[0]),liquidity_high:BigInt(p.liquidity[1]),
    principal0:BigInt(p.principal0),principal1:BigInt(p.principal1),
    income0:BigInt(p.income0),income1:BigInt(p.income1),order:BigInt(p.order),state:p.state};
}

// The coordinator compares the complete snapshot across KEEP. While
// fenced, only the live mode and Rechain revision may lead this publication.
export function validateCatalog(snapshot,t,view,initial=false) {
  const {catalog,controller,registry,service,status,admins,changes,display,owners} = snapshot;
  checkStatus(status,id(controller),service.ic_version);
  assert.deepEqual(service,{catalog, version:'0.1.0', ic_version:service.ic_version, admin_revision:0n});
  assert.deepEqual([admins,changes],[[],[]],'unexpected catalog grant');
  const {metadata:m,terms,lp,pool} = view.business;
  const {entry} = t;
  assert.equal(entry.phase,3);
  assert.equal(entry.creation,t.creation);
  assert.deepEqual(entry.id,bytes(t.id));
  assert.deepEqual([hex(entry.id),hex(registry),String(entry.creation),hex(entry.creator),
    hex(entry.ledger0),hex(entry.ledger1),entry.tier,entry.spacing,terms.retired],
    [pool,terms.registry,terms.creation,terms.creator,m.ledger0,m.ledger1,terms.fee_ppm,terms.spacing,false],
    'catalog source differs from registered pool');
  const {mode,records,labels_at,observed_at,published_at} = display;
  assert.ok(records>0n && records<=BigInt(view.records) && [0,1,2].includes(mode),'catalog publication');
  assert.ok(labels_at>0n && labels_at<=published_at && published_at===observed_at,'catalog timestamps');
  if (initial) assert.deepEqual([records,mode],[BigInt(view.records),view.mode],'stale catalog publication');
  const token = id => ({id,name:'RangeSwap test token',symbol:'TEST',decimals:8});
  assert.deepEqual(display,{pool:entry.id,registry,creation:t.creation,creator:entry.creator,
    token0:token(entry.ledger0),token1:token(entry.ledger1),fee_ppm:entry.tier,spacing:entry.spacing,
    tick:m.tick,sqrt:m.sqrt.map(BigInt),active:terms.active.map(BigInt),fee0:BigInt(m.fee0),fee1:BigInt(m.fee1),
    mode,orders:terms.orders,retired:false,records,high_water:records,labels_at,observed_at,
    published:{some:records},published_at,positions:BigInt(lp.positions.length),cursor:0n,dirty:false},
    'incomplete or inconsistent catalog publication');
  const expected = people(t).map(owner => {
    const positions = lp.positions.filter(p => p.owner===hex(owner)).map(p => publishedRow(p,owner));
    return {owner,pools:positions.length ? [entry.id] : [],positions};
  });
  assert.equal(expected.reduce((n,o) => n+o.positions.length,0),lp.positions.length,'missing catalog owner');
  assert.deepEqual(owners,expected,'published catalog positions or visibility');
  verifyFeed(snapshot,view.business);
  return true;
}
