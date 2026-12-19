// Run only with the pinned local PocketIC runner. Fixture setup creates the
// controller pair, then every requested controller edit must be unavailable.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {active,loadPool} from '../registry/test/rehearse.mjs';
import {bytes,client,digest,install} from '../registry/test/wallet.mjs';
import {adapter} from '../registry/test/consent.mjs';
import {versions,absent,assertDiscovery,exactPair,assertReserved,assertDelivered,
  batches,noArg,getter,setter,directArg} from './checks.mjs';
export {args} from '../registry/test/wallet.mjs';

const named=name=>Principal.selfAuthenticating(new TextEncoder().encode('authority-checks/'+name));
const owner=named('owner'),admin=named('administrator'),maker=named('creator'),third=named('extra');
const text=p=>p.toText();
const amount=100n, anonymous=Principal.anonymous();
const descriptor=IDL.Vec(IDL.Record({name:IDL.Text,url:IDL.Text}));
const stateType=IDL.Record({version:IDL.Nat64,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
  settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
  status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})});
const registry=(ctx,image,caller)=>client(ctx.pic,ctx.canisterId,image.wire,caller);
const pool=(ctx,s,who,i=0)=>client(ctx.pic,s.ids[i],s.image.wire,who);
const height=async t=>(await t.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
const at=async pic=>(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;

async function management(pic,id,sender) {
  const raw=await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(id),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:id}])});
  const [m]=IDL.decode([stateType],raw);
  return {controllers:m.settings.controllers.map(text).sort(),running:'running' in m.status,
    wasm:Buffer.from(m.module_hash[0]).toString('hex'),version:m.version};
}
async function discovery(pic,canisterId) {
  const arg=noArg();
  const raw=await pic.queryCall({sender:anonymous,canisterId,method:'icrc10_supported_standards',arg});
  const [rows]=IDL.decode([descriptor],raw);
  assertDiscovery(rows);
  return rows;
}
async function missing(pic,sender,canisterId,method,arg,kind='updateCall') {
  await assert.rejects(pic[kind]({sender,canisterId,method,arg}),e=>{
    if (!absent(e,method,kind)) throw e;
    return true;
  });
}
async function settled(pic,user,id) {
  for (let i=0;i<100;i++) {
    const row=await user('operation',id);
    if (row.settled) return row;
    await pic.tick(2);
  }
  assert.fail('owner operation still pending');
}
async function setup(ctx) {
  const {baseline,canisterId,pic,sender}=ctx;
  const dir=fileURLToPath(new URL('../../target/candidate13/',import.meta.url));
  assert.equal(digest(await readFile(dir+'rangeswap.manifest.json')),versions.poolManifest);
  const image=await loadPool(dir);
  assert.equal(digest(image.wasm),versions.pool);
  assert.equal(image.wire.configure,undefined);
  const {gov,govern,creation,id,bank,token}=await active(ctx,image);
  assert.equal(bank.hash,versions.ledger);
  assert.equal(token.hash,versions.ledger);
  const second=await install(ctx,image.wasm,image.arg);
  const ids=[id,second];
  const principals=[gov,canisterId,sender,owner,admin,maker,third,...ids];
  assert.equal(new Set(principals.map(text)).size,principals.length);
  assert.equal(await client(pic,second,image.wire,sender)('authorize_registry',bytes(canisterId)),true);
  await pic.updateCanisterSettings({canisterId:second,sender,controllers:[gov,canisterId]});
  assert.equal(await govern('queue_pool',bytes(second)),0);
  const expires=await at(pic);
  const create=registry(ctx,baseline,maker);
  await bank.mint(maker,12n);
  await bank.approve(maker,10n);
  assert.equal((await create('move_funds',1n,2,8n,2n,expires)).state,2);
  const ticket=await create('issue',2n,bytes(bank.id),bytes(token.id),500,3n,expires);
  assert.equal(ticket.state,4);
  const actual=await create('create_pool',3n,ticket.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(actual.state,2);
  assert.deepEqual(actual.pool,bytes(second));
  assert.equal(await govern('set_admins',[bytes(admin)],[]),0);
  const [left,right]=[bank,token].sort((a,b)=>text(a.id)<text(b.id)?-1:1);
  const s={gov,ids,creations:[creation,actual.creation],image,left,right};
  // Give an unrelated owner one real deposit on the first market. Reopen
  // withdrawals only after funding so a new trade cannot use that credit.
  const control=pool(ctx,s,gov), user=pool(ctx,s,owner);
  assert.equal(await control('set_mode',0),true);
  await left.mint(owner,amount+2n*left.fee);
  const approval=await left.as(owner).icrc2_approve({spender:{owner:id,subaccount:[]},
    amount:amount+left.fee,expected_allowance:[0n],expires_at:[],from_subaccount:[],
    memo:[],fee:[left.fee],created_at_time:[]});
  assert.ok('Ok' in approval);
  s.deposit={id:1n,route:4,amount,zero_for_one:true,minimum:0n,partial:false,
    subaccount:[],expires,fee0:left.fee,fee1:right.fee};
  assert.equal(await user('submit',s.deposit),0);
  assert.equal((await settled(pic,user,1n)).funding.state,4);
  assert.equal(await control('set_mode',1),true);
  await pic.tick(20);
  assert.deepEqual([await left.balance(id),await left.balance(owner)],[amount,0n]);
  assert.equal((await user('balances')).available0,amount);
  return s;
}

async function targets(ctx,s) {
  const values=[];
  for(const id of s.ids) {
    const inspected=await management(ctx.pic,id,s.gov);
    exactPair(inspected,[text(ctx.canisterId),text(s.gov)]);
    values.push(inspected);
  }
  return values;
}
async function snapshot(ctx,s,image) {
  const {pic,canisterId}=ctx;
  const govern=registry(ctx,image,s.gov);
  const metadata=await govern('metadata');
  assert.deepEqual(metadata.governance,bytes(s.gov));
  const service=await govern('service_info');
  assert.deepEqual(service.registry,bytes(canisterId));
  const roles=await govern('get_admins');
  assert.deepEqual(roles,[[bytes(admin)],[]]);
  assert.deepEqual(await registry(ctx,image,owner)('get_admins'),[[],[]]);
  const pools=[];
  for(const [i,id] of s.ids.entries()) {
    const record=(await govern('pool_by_creation',s.creations[i])).some;
    assert.equal(record.phase,3);
    assert.deepEqual(record.id,bytes(id));
    assert.deepEqual([...record.hash],s.image.hash);
    const desk=pool(ctx,s,owner,i);
    const terms=await desk('pool_terms');
    assert.deepEqual(terms.registry,bytes(canisterId));
    assert.equal(terms.creation,s.creations[i]);
    const poolMetadata=await desk('metadata');
    const balance=await desk('balances');
    assert.deepEqual([poolMetadata.mode,balance.available0,balance.reserved0],[1,i?0n:amount,0n]);
    pools.push({record,terms,poolMetadata,balance,deposit:i?null:await desk('operation',1n),
      standards:await discovery(pic,id),left:await s.left.balance(id),right:await s.right.balance(id)});
  }
  const ledgers=[];
  for(const t of [s.left,s.right]) {
    ledgers.push([await height(t),await t.balance(owner),await t.balance(canisterId)]);
  }
  return {metadata,roles,pools,ledgers,management:await targets(ctx,s),
    revenue:await govern('revenue'),standards:await discovery(pic,canisterId)};
}
async function checkBoundaries(ctx,s,image) {
  const {pic,canisterId,sender}=ctx;
  const before=await snapshot(ctx,s,image);
  const mgmt=await management(pic,canisterId,sender);
  assert.equal(mgmt.wasm,image.wasmSha256);
  assert.deepEqual(mgmt.controllers,[text(sender)]);
  const requests=batches(s.ids,third,s.gov,canisterId);
  let attempts=0;
  for (const role of [s.gov,sender,admin,owner]) {
    for (const [method,arg] of requests) {
      await missing(pic,role,canisterId,method,arg);
      attempts++;
      // Observe both canisters after every rejected update. A one-sided
      // change trips this check before the next request can mask it.
      assert.deepEqual(await targets(ctx,s),before.management);
    }
    await missing(pic,role,canisterId,setter,directArg());
    for (const id of s.ids) await missing(pic,role,id,setter,directArg());
  }
  for(const id of [canisterId,...s.ids]) {
    await missing(pic,owner,id,getter,noArg(),'queryCall');
    await missing(pic,owner,id,getter,noArg());
  }
  await pic.tick(5);
  assert.deepEqual(await snapshot(ctx,s,image),before);
  assert.deepEqual(await management(pic,canisterId,sender),mgmt);

  // The actual consent preview uses an update and may increment the
  // management version. Its business projection must remain identical.
  const consent=adapter({...ctx,baseline:image});
  for (const [method,arg] of requests) {
    const reply=await consent.preview(s.gov,method,arg);
    assert.match(reply.Err?.UnsupportedCanisterCall?.description,/Unsupported method/);
  }
  for(const id of s.ids) {
    const reply=await adapter({...ctx,canisterId:id,baseline:s.image}).preview(s.gov,setter,directArg());
    assert.match(reply.Err?.UnsupportedCanisterCall?.description,/Unsupported method/);
  }
  const after=await snapshot(ctx,s,image);
  for(const [i,row] of after.management.entries()) {
    assert.ok(row.version>=before.management[i].version);
  }
  assert.deepEqual({...after,management:before.management},before);
  console.log('BOUNDARY',JSON.stringify({registry:image.wasmSha256,pool:versions.pool,tiers:before.pools.map(x=>x.record.tier),
    calls:attempts,direct:12,getters:6,unsupportedConsent:6,ownerGross:Number(amount),unchanged:true}));
  return after;
}

async function controlsAndExit(ctx,s,image) {
  const {pic,canisterId}=ctx;
  const govern=registry(ctx,image,s.gov);
  const versionsSeen=[];
  for(const [i,creation] of s.creations.entries()) {
    const profile=(await govern('pool_profile',creation)).some;
    assert.deepEqual(profile.pool,bytes(s.ids[i]));
    assert.deepEqual([...profile.hash],s.image.hash);
    versionsSeen.push(profile.version);
  }
  // An allowed non-controller permission can still be granted through
  // the existing governance path. A registry admin cannot execute it.
  const revision=(await govern('metadata')).changes;
  const payload=[1n,revision,1,3,bytes(admin),s.creations,versionsSeen];
  assert.equal(await registry(ctx,image,admin)('execute_batch',...payload),3);
  assert.equal(await govern('batch_status',1n),null);
  assert.equal(await govern('execute_batch',...payload),0);
  assert.equal(await govern('execute_batch',...payload),9);
  assert.deepEqual([...(await govern('batch_status',1n)).some.states],[3,3]);
  for (const [i,id] of s.ids.entries()) {
    assert.equal((await pool(ctx,s,admin,i)('pool_terms')).role,3);
    await missing(pic,admin,id,setter,directArg());
    await discovery(pic,id);
  }
  await targets(ctx,s);

  const desk=pool(ctx,s,owner);
  const request={...s.deposit,id:2n,route:5,expires:await at(pic)};
  const wallet=adapter({...ctx,canisterId:s.ids[0],baseline:s.image});
  const prior=await height(s.left);
  const preview=await wallet.text(owner,['submit',request]);
  assert.match(preview,/Withdraw available pool funds/);
  assert.ok(preview.includes(text(s.left.id)) && preview.includes(text(owner)));
  assert.equal((await desk('balances')).available0,amount);
  assert.equal(await height(s.left),prior);
  // Delay the test-ledger reply long enough to inspect the reservation.
  await s.left.admin.set_delay(12);
  assert.equal(await desk('submit',request),0);
  assertReserved(await desk('balances'),amount);
  assert.equal(await desk('submit',request),0);
  const receipt=await settled(pic,desk,2n);
  const verified=async()=>assertDelivered({
    balances:await desk('balances'),net:await s.left.balance(owner),fee:s.left.fee,
    vault:await s.left.balance(s.ids[0]),height:await height(s.left),prior,receipt:await desk('operation',2n)
  },amount);
  await verified();
  assert.equal(await desk('submit',request),0);
  assert.equal(await desk('submit',{...request,amount:amount-1n}),2);
  assert.equal(await desk('submit',s.deposit),0);
  await pic.tick(5);
  assert.deepEqual(await desk('operation',2n),receipt);
  await verified();
  assert.equal(await s.left.balance(s.ids[1]),0n);
  await targets(ctx,s);
  const message='Two targets, unchanged controllers, zero origin delegation. One gross withdrawal of '+amount+
    ' with fee '+s.left.fee+' paid once at block '+prior+'.';
  console.log('EXIT',message);
  return message;
}

export async function seed(ctx) {
  const {baseline,pic,canisterId,sender}=ctx;
  assert.ok([versions.v3,versions.v4].includes(baseline.wasmSha256));
  const s=await setup(ctx);
  s.before=await checkBoundaries(ctx,s,baseline);
  if (baseline.wasmSha256===versions.v4) return controlsAndExit(ctx,s,baseline);
  const paused=await registry(ctx,baseline,sender)('set_dispatch_paused',true);
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  s.previous=await management(pic,canisterId,sender);
  return s;
}

export async function verify(ctx) {
  const {pic,canisterId,sender,current,baseline,state:s}=ctx;
  assert.equal(baseline.wasmSha256,versions.v3);
  assert.equal(current.wasmSha256,versions.v4);
  const now=await management(pic,canisterId,sender);
  assert.equal(now.wasm,versions.v4);
  assert.ok(now.running && now.version>s.previous.version);
  assert.deepEqual(now.controllers,s.previous.controllers);
  for (const image of [baseline,current]) assert.deepEqual(await snapshot(ctx,s,image),s.before);
  const after=await checkBoundaries(ctx,s,current);
  const note=await controlsAndExit(ctx,s,current);
  for (const image of [baseline,current]) {
    const gov=registry(ctx,image,s.gov);
    assert.deepEqual([...(await gov('batch_status',1n)).some.states],[3,3]);
    assert.deepEqual((await gov('pool_by_creation',s.creations[0])).some,after.pools[0].record);
  }
  return 'V3 to V4 preserved both clients, memberships and owner credit. '+note;
}
