// A status response doesn't expose the other end of the Reactor channel.
// Keep the two successful one-time configurations in this local host.
import {Assert} from 'node:assert';
import {bytes,client,install} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {describePair,V5} from './images.mjs';
import {assertCatalog,inspectCatalog,validateCatalog} from './connect-catalog.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const enrolled = new WeakMap();
const hex = raw=>Buffer.from(raw).toString('hex');

function participants(ctx,t,gov,catalog,id) {
  const values = [ctx.canisterId,t.id,...t.ledgers.map(l=>l.id),catalog.id,id];
  const ids = values.map(p=>p.toText());
  assert.equal(new Set(ids).size,ids.length,'overlapping local services');
  return {ids,controller:ctx.sender.toText(),governance:gov.toText(),creation:t.creation};
}

export async function connect(ctx,images,f,t,catalog) {
  const control=pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const pkg=describePair(images);
  assert.equal(pkg.path,'direct','only the reviewed direct pair supports connected maintenance');
  assert.ok(f.targets.includes(t) && !('connection' in t),'expected fresh registered target');
  assertCatalog(ctx,catalog);
  const {gov}=f, {pic,canisterId,sender}=ctx;
  const {source}=images;
  const manage=pocket({pic,sender:gov,baseline:source});
  const generation=await client(pic,canisterId,ctx.baseline.wire,gov)('pool_by_creation',t.creation);
  assert.deepEqual(generation?.some,t.entry,'unregistered creation');
  assert.equal(hex(t.entry.id),hex(bytes(t.id)));
  assert.equal(t.entry.phase,3);
  assert.equal(hex(t.entry.hash),pkg.source.digest);
  const status=await manage.status(t.id.toText());
  assert.deepEqual(status,{version:status.version,state:'running',digest:pkg.source.digest,
    controllers:[gov.toText(),canisterId.toText()].sort()},'unexpected producer');
  const pool=client(pic,t.id,source.wire,gov);
  assert.equal((await pool('activity_status')).configured,false,'producer already enrolled');
  const id=await install(ctx,source.wasm,source.arg);
  const identity=participants(ctx,t,gov,catalog,id);
  const peer=client(pic,id,source.wire,sender);
  assert.equal(await peer('configure_activity',bytes(t.id),true),true,'consumer enrollment failed');
  assert.equal(await pool('configure_activity',bytes(id),false),true,'producer enrollment failed');
  const connection=Object.freeze({id,peer,pool,catalog});
  enrolled.set(connection,{ctx,pic,control,images,t,f,identity,pkg});
  Object.defineProperty(t,'connection',{value:connection});
  return connection;
}

function check(ctx,images,t) {
  const entry=enrolled.get(t.connection);
  assert.ok(entry && entry.ctx===ctx && entry.pic===ctx.pic && entry.t===t && entry.images===images,
    'missing enrollment for this local deployment');
  const {id,catalog}=t.connection;
  assert.deepEqual(describePair(images),entry.pkg);
  assert.deepEqual(participants(ctx,t,entry.f.gov,catalog,id),entry.identity,'enrollment changed');
  assertCatalog(ctx,catalog);
  return entry;
}

export async function inspectDelivery(ctx,images,t) {
  const {control,identity,pkg}=check(ctx,images,t);
  const {id,peer,catalog}=t.connection;
  const target=id.toText();
  const status=await control.status(target);
  assert.deepEqual(status,{version:status.version,state:'running',digest:pkg.source.digest,
    controllers:[identity.controller]},'consumer unavailable or changed');
  const limits=await peer('operator_limits');
  const health=await peer('operator_health');
  const activity=await peer('activity_status');
  assert.deepEqual([String(health.version),String(limits.version),health.dispatch_paused,
    health.retired,health.admissions,health.pending_operations,health.workflow_pending,
    health.logical_calls,health.physical_calls,health.reactor_outgoing,health.unconfirmed_fills,
    health.active_generation,limits.activity_configured,limits.activity_consumer,limits.forwarding_backlog],
    [status.version,status.version,false,false,0,0,0,0,0,0n,0n,0n,true,true,0n],'consumer not idle');
  assert.deepEqual([activity.configured,activity.consumer,activity.confirmed,activity.pending,
    activity.incoming,activity.outgoing],[true,true,0n,false,0n,0n],'pending consumer Reactor work');
  assert.ok(activity.count>0n && activity.count<=1000n,'expected a confirmed bounded prefix');
  const fills=[];
  for(let i=1n;i<=activity.count;i++) {
    const row=(await peer('activity_record',i))?.some;
    assert.ok(row,'incomplete receiver prefix');
    fills.push(row);
  }
  assert.equal(await peer('activity_record',activity.count+1n),null,'trailing receipt');
  assert.deepEqual(activity.last,{some:fills.at(-1)},'last receiver row');
  const snapshot=await inspectCatalog(ctx,catalog,t);
  assert.deepEqual(await peer('activity_status'),activity,'consumer changed during inventory');
  assert.deepEqual(await control.status(target),status,'consumer management changed');
  check(ctx,images,t);
  return {identity,status,activity,fills,catalog:snapshot};
}

export function validateDelivery(snapshot,t,view,initial) {
  const {activity,fills}=view.business;
  assert.equal(String(snapshot.activity.count),activity.confirmed,'unconfirmed receiver prefix');
  assert.deepEqual(view.custody.delivery.fills,fills.slice(0,snapshot.fills.length),
    'receiver and producer disagree');
  validateCatalog(snapshot.catalog,t,view,initial);
}
