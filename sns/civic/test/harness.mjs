import {enableChunkedInstall} from './chunks.mjs';
// The CLI creates the primary governance canister. Allocate every peer ID
// before encoding the immutable constructor to avoid a bootstrap admin API.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {fixture} from './fixture/load.mjs';
import * as ledgers from './ledgers.mjs';

export const UNIT = 100_000_000n;
export const DAY = 86_400n;
const create = ({pic,sender}) => pic.createCanister({sender, controllers:[sender], cycles:100_000_000_000_000n});
const person = i => Principal.selfAuthenticating(new TextEncoder().encode('civic-local-member-'+i));

function wire(value) {
  if (value?.toUint8Array) return value.toUint8Array();
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(wire);
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,wire(v)]));
}

// The launch record is separate from the original, byte-compatible Config.
// Cache the exact list for callers that encode a subsequent KEEP argument.
const pins = new WeakMap();
export function fixtureOrigins(config, sender, wasm) {
  const wasm_hash = Array.from(createHash('sha256').update(wasm).digest());
  return config.apps.map(app => ({app, wasm_hash, controllers: [sender]}));
}

async function allocate(ctx, governance, overrides = {}, origins) {
  const opens = BigInt(Math.floor(await ctx.pic.getTime()/1000));
  const config = {
    governance, swap:await create(ctx), root:await create(ctx), icp:await create(ctx), token:await create(ctx),
    icp_fee:10_000n, token_fee:10_000n, pool:1_000_000n*UNIT, reserve:250_000n*UNIT,
    opens, closes:opens+7n*DAY, min_raise:3n*UNIT, cap:12n*UNIT, min_bid:UNIT/5n, max_bid:3n*UNIT,
    min_buyers:3n, apps:[await create(ctx)], ...overrides,
  };
  if (ctx.baseline.wire.token_index) config.index = await create(ctx);
  // Synthetic profiles install governance only. They must never open a sale.
  const profile = Boolean(ctx.baseline.wire.seed_neurons);
  pins.set(config, origins ?? fixtureOrigins(config, ctx.sender,
    profile ? Buffer.from('unused-profile-fixture') : (await fixture()).wasm));
  return config;
}

// The original client installs Config directly. A fresh V2 installation
// wraps it in Launch. On KEEP the CLI encodes the candidate's own tuple.
export function launchArgs(image, config, rewards = null, origins = pins.get(config)) {
  const {index, ...base} = config;
  const {constructor, types} = image.descriptor;
  const [item] = constructor.request.items;
  const record = item.k === 'ref' ? types[item.name] : item;
  if (record.fields[0].name === 'governance') {
    assert.equal(rewards, null, 'the original installer only supports fixed issuance');
    return [wire(base)];
  }
  const fields = record.fields.map(f => f.name);
  const launch = {config: wire(base), rewards: rewards === null ? null : {some: rewards}};
  if (fields.includes('origins')) {
    if (fields.includes('index')) {
      assert.deepEqual(fields, ['config', 'rewards', 'origins','index']);
      launch.index = index ? {some:wire(index)} : null;
    } else assert.deepEqual(fields, ['config', 'rewards', 'origins']);
    if (config.apps.length) assert.ok(origins, 'missing pinned origins for managed apps');
    launch.origins = wire(origins ?? []);
  } else {
    assert.deepEqual(fields, ['config', 'rewards']);
  }
  return [launch];
}

let initial;
export async function args(ctx, rewards = null) {
  if (ctx.step===0) {
    enableChunkedInstall(ctx.pic,ctx.baseline);
    initial = {config: await allocate(ctx, ctx.canisterId), rewards, used: false};
  }
  return launchArgs(ctx.image, initial.config, rewards);
}

async function moduleHash(pic, id, sender) {
  const reply = await pic.client.updateCall({
    canisterId:Principal.managementCanister(), effectivePrincipal:{canisterId:id},sender,
    method:'canister_status',
    payload:new Uint8Array(IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:id}])),
  });
  const [result]=IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply.body);
  return Uint8Array.from(result.module_hash[0]);
}

export async function setup(ctx, {count=6,profile=false,archive=false,rewards=null,
                                  secureApps=true,origins,...overrides}={}) {
  const {pic,sender,baseline} = ctx;
  const primary = origins === undefined && initial && !initial.used && isDeepStrictEqual(rewards,initial.rewards)
    && Object.entries(overrides).every(([k,v])=>initial.config[k]===v);
  const config = primary ? initial.config : await allocate(ctx,await create(ctx),overrides,origins);
  if (primary) initial.used = true;
  const app=config.apps[0];
  const buyers=Array.from({length:count},(_,i)=>person(i+1));
  const outsider=person('outsider');
  const install = async canisterId => {
    const arg = baseline.constructor.encode(launchArgs(baseline,config,rewards));
    await pic.installCode({sender,canisterId,wasm:baseline.wasm,arg});
    const digest=await moduleHash(pic,canisterId,sender);
    assert.equal(Buffer.from(digest).toString('hex'),baseline.wasmSha256);
  };
  if (!primary) await install(config.governance);

  const call = (...values) => callImage(baseline,...values);
  async function callImage(image, role, actor, method, ...values) {
    const m=image.wire[method];
    assert.ok(m?.encodeRequest,'Missing exported method '+method);
    // Images and argument blobs use the bounded Wire bytes codec. Numeric
    // vectors (including the three 32-byte pins) use ordinary Wire lists.
    const args = ['execute_upgrade','install_approved'].includes(method)
      ? [...wire(values.slice(0,-2)), ...values.slice(-2)] : wire(values);
    const request={canisterId:config[role],sender:actor,method:m.methodName,arg:m.encodeRequest(args)};
    const reply=m.decodeResponse(await (m.mode==='update'?pic.updateCall(request):pic.queryCall(request)));
    if (reply && typeof reply==='object') {
      if ('err' in reply) throw new Error(method+' refused: '+reply.err);
      if ('ok' in reply) return reply.ok;
    }
    return reply;
  }
  async function advance(seconds) {
    await pic.advanceTime(Number(seconds)*1000);
    await pic.tick(2);
  }
  const common={pic,config,buyers,outsider,app,sender,call,callImage,advance,canisterId:config.governance};
  if (profile) {
    for(let i=0;i<buyers.length;i+=256) {
      const loaded=await call('governance',sender,'seed_neurons',buyers.slice(i,i+256));
      assert.equal(loaded, BigInt(Math.min(i+256,count)));
    }
    return common;
  }
  assert.ok(!baseline.wire.seed_neurons,'never run a sale with a profiling build');
  await install(config.swap);
  await install(config.root);
  await ledgers.installLedgers(pic,sender,config,[...buyers,outsider],{archive,rewards});
  const {wasm,candidate,arg,query}=await fixture();
  const custody = Boolean(baseline.wire.custody_origins);
  for (const canisterId of config.apps) await pic.installCode({sender,canisterId,wasm,arg});
  let controller=sender;
  const status=()=>moduleHash(pic,app,controller);
  const counter=()=>query(pic,app,sender,'count');
  assert.deepEqual(await status(),new Uint8Array(createHash('sha256').update(wasm).digest()));
  assert.equal(await counter(),7);
  async function secureApp(target) {
    assert.ok(custody,'legacy Civic has no verified pre-sale handoff');
    await call('root',sender,'prepare_app',target);
    await pic.updateCanisterSettings({sender,canisterId:target,controllers:[config.root]});
    if (target.toText() === app.toText()) controller=config.root;
    await call('root',outsider,'confirm_app',target);
    assert.deepEqual((await pic.getControllers(target)).map(p=>p.toText()),[config.root.toText()]);
    assert.equal((await call('root',outsider,'app_custody',target)).some.status,'Secured');
  }
  if (custody && secureApps) {
    for (const target of config.apps) await secureApp(target);
  }
  async function handover(){
    assert.ok((await call('governance',sender,'stats')).live);
    if (custody) {
      // The successful sale needs no installer or post-sale authority change.
      for (const target of config.apps) {
        assert.deepEqual((await pic.getControllers(target)).map(p=>p.toText()),[config.root.toText()]);
      }
    } else {
      await pic.updateCanisterSettings({sender,canisterId:app,controllers:[config.root]});
      controller=config.root;
    }
  }
  const transfer=(ledger,from,to,sub,amount)=>ledgers.transfer(pic,ledger,from,to,sub,amount,
    ledger.toText()===config.icp.toText()?config.icp_fee:config.token_fee);
  return {...common,transfer,balance:(...params)=>ledgers.balance(pic,...params),
    origins:pins.get(config),secureApp,handover,wasm,candidate,status,counter,queryTarget:method=>query(pic,app,sender,method)};
}
