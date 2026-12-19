// Disposable PocketIC fixture only. Setup writes are separate from the
// local lifecycle reader, which gets only status and generated queries.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {alice, named, ledger, deadline, intent, waitFor} from '../../test/rehearse.mjs';
import {bytes, text} from '../refunds/inventory.mjs';
import {continuity} from '../backup/continuity.mjs';
import {fixtureKey, fixtureVault} from '../backup/fixture.mjs';
import {sha} from '../backup/verify.mjs';
import {getCycleInfo} from './capacity.mjs';
export {args} from '../../test/chunked.mjs';

async function rehearse(ctx, directory) {
  const {pic, canisterId:pool, sender, baseline:image} = ctx;
  const registry = named('lifecycle-registry'), creation = 5n;
  const as = principal => (method,...args) => ctx.callAs(principal,image,method,...args);
  const admin = as(sender), factory = as(registry), owner = as(alice);
  const pair = [await ledger(ctx,pool,2n), await ledger(ctx,pool,3n)];
  if (text(pair[0].id) > text(pair[1].id)) pair.reverse();
  const [a,b] = pair;
  const identity = {pool, registry, creation, ledgers:pair.map(x=>x.id)};
  assert.equal(await admin('authorize_registry',bytes(registry)),true);
  assert.equal(await factory('activate_pool',creation,bytes(named('creator')),bytes(a.id),bytes(b.id),
    a.fee,b.fee,3000,60,[0n,1n<<32n,0n]),true);
  assert.equal(await admin('set_mode',0),true);
  const publish = async () => { await pic.tick(12); await pic.advanceTime(1001); await pic.tick(6); };
  await publish();

  const subnet = await pic.getCanisterSubnetId(pool);
  const rootKey = new Uint8Array(await pic.getPubKey(subnet)), network = sha(rootKey);
  const clock = async () => Math.floor(await pic.getTime());
  const status = async () => {
    const response = await pic.updateCall({sender,targetSubnetId:subnet,canisterId:Principal.managementCanister(),
      method:'canister_status',arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:pool}])});
    const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
      idle_cycles_burned_per_day:IDL.Nat,settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
      status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})})],response);
    return {pool:text(pool), cycles:s.cycles, wasm:Buffer.from(s.module_hash[0]).toString('hex'),
      idleCyclesPerDay:s.idle_cycles_burned_per_day, controllers:s.settings.controllers,
      running:'running' in s.status, at:await clock()};
  };
  const raw = (name,...args) => {
    const method = image.wire[name];
    assert.equal(method.mode,'query');
    return pic.queryCall({canisterId:pool,sender,method:method.methodName,arg:method.encodeRequest(args)});
  };
  const client = role => ({canisterId:pool, principal:sender, role, network, status,
    async query(name,...args) {
      assert.ok(['operator_health','operator_limits','pool_terms','metadata','retirement_inventory'].includes(name));
      const value = image.wire[name].decodeResponse(await raw(name,...args));
      return {pool:text(pool), at:await clock(), value};
    },
    rawTip:() => raw('certified_tip')});
  // Synthetic runway for this fixture only.
  const policy = {days:1n, exitReserve:1_000_000_000n, perPending:150_000_000n,
    trades:32n, perTrade:100_000_000n};
  const config = role => ({identity, role, operator:sender, network, wasm:image.wasmSha256,
    policy, clock, maxAgeMs:30_000, maxBackupAgeMs:60_000});
  const read = (role,copy) => getCycleInfo(config(role),client(role),copy);
  const current = await read('backup');
  assert.equal(current.state,'met',current.reason);
  assert.equal(current.detail.state,'missing');
  assert.equal(current.incomingCycles,null);
  assert.ok(current.balance >= current.liquid && current.liquid > current.reserve);
  assert.equal((await read('refunds')).reason,'activePool');
  assert.equal((await getCycleInfo(config('backup'),client('refunds'))).reason,'scope');
  assert.equal((await getCycleInfo({...config('backup'),identity:{...identity,creation:6n}},
    client('backup'))).reason,'identity');
  assert.equal((await getCycleInfo({...config('backup'),identity:{...identity,ledgers:[b.id,a.id]}},
    client('backup'))).reason,'identity');
  for (const change of [{at:1},{wasm:'0'.repeat(64)},{controllers:[]},{running:false}]) {
    const invalid = await getCycleInfo(config('backup'),
      {...client('backup'),status:async()=>({...await status(),...change})});
    assert.equal(invalid.state,'unknown');
    assert.equal(invalid.balance,null);
  }
  await assert.rejects(owner('operator_health'),/controller required/);
  const denied = await getCycleInfo({...config('backup'),operator:alice},
    {...client('backup'),principal:alice,query:owner});
  assert.equal(denied.state,'unknown');
  assert.equal(denied.balance,null);

  const vault = fixtureVault(directory,await fixtureKey());
  const store = continuity({source:pool,image,rootKey,vault,clock});
  const peer = {source:pool, query:raw, moduleHash:async () => (await status()).wasm};
  const receipt = await store.pin(peer);
  await store.resume(receipt,peer);
  const selected = {receipt,image,rootKey,vault:{get:vault.get}};
  const backed = await read('backup',selected);
  assert.equal(backed.detail?.state,'current',backed.reason);
  assert.equal(backed.detail.revision,current.records);
  assert.equal((await read('backup',{...selected,vault:{get:async()=>null}})).detail.state,'unavailable');
  assert.equal((await read('backup',{...selected,rootKey:new Uint8Array(32)})).detail.state,'unavailable');
  await publish();
  assert.equal((await getCycleInfo({...config('backup'),maxBackupAgeMs:1},
    client('backup'),selected)).detail.state,'expired');

  await a.mint(alice,100n+2n*a.fee);
  await a.approve(alice,100n+a.fee);
  assert.equal(await owner('submit',intent(1,4,100n,{fee0:a.fee,fee1:b.fee,expires:await deadline(pic)})),0);
  assert.equal((await waitFor(pic,owner,1n)).funding.state,4);
  assert.equal(await factory('retire_pool',creation),true);
  await publish();
  await assert.rejects(owner('retirement_inventory',creation,0n,0n,16),/controller required/);
  const retired = await read('refunds');
  assert.equal(retired.state,'met',retired.reason);
  assert.equal(retired.ordinaryWork,'limitNewWork');
  assert.deepEqual(retired.detail,{state:'current', revision:retired.records, accounts:1n,
    operations:1n, positions:0n, canClear:false, staging:'unobserved'});
  const prior = await read('backup',selected);
  assert.equal(prior.detail.state,'olderRevision');
  assert.equal(prior.detail.revision,current.records);
  assert.equal(prior.records,retired.records);
  const reserve = await getCycleInfo({...config('refunds'),policy:{...policy,exitReserve:1n<<96n}},
    client('refunds'));
  assert.equal(reserve.state,'shortfall');
  assert.equal(reserve.reserveGap,reserve.reserve-reserve.liquid);
  assert.equal((await admin('metadata')).records,retired.records);
  assert.equal(await a.balance(alice),0n);
}

export async function seed(ctx) {
  const target = fileURLToPath(new URL('./target/',import.meta.url));
  await mkdir(target,{recursive:true});
  const directory = await mkdtemp(target+'sealed-');
  try {
    await rehearse(ctx,directory);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
  return 'Controller cycle observations, verified current and older history, retired inventory and reserve shortfall.';
}
