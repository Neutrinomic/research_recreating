// Fresh, exclusively held local PocketIC runner. No arbitrary target,
// signer, network, code, method or caller-provided transport.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from '../registry/test/rehearse.mjs';
import {seed as wallet, bytes, client, digest} from '../registry/test/wallet.mjs';
import {provision} from '../registry/test/provision.mjs';
import {localOrigin, review, pins, modes, deadlineMs, inWindow, singleAttempt} from './guard.mjs';
export {args} from '../registry/test/provision.mjs';

const {Nat, Nat64, Opt, Vec, Nat8, Record} = IDL;
const hex = raw => {
  assert.ok((raw instanceof Uint8Array || Array.isArray(raw)) && raw.length === 32);
  assert.ok(Array.from(raw).every(x=>Number.isInteger(x) && x >= 0 && x < 256));
  return Buffer.from(raw).toString('hex');
};
const blob = Vec(Nat8);
const chunk = Record({hash:blob});
const ref = Record({canister_id:IDL.Principal});
const statusType = Record({
  cycles:Nat,idle_cycles_burned_per_day:Nat,memory_size:Nat,module_hash:Opt(blob),version:Nat64,
  status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null}),
  settings:Record({controllers:Vec(IDL.Principal)}),
  memory_metrics:Record({wasm_chunk_store_size:Nat}),
});
const text = p => p.toText();
const principal = p => Principal.fromUint8Array(p).toText();
const host = pic => pic.client.serverClient.baseUrl;
const used = new WeakSet();

async function checkHost(ctx) {
  const {pic,canisterId,baseline,sender} = ctx;
  const base = host(pic);
  assert.ok(localOrigin(base));
  assert.equal(digest(await readFile(process.env.POCKET_IC_BIN)),pins.host);
  const c = await (await fetch(base+'/computation_catalog',{redirect:'error'})).json();
  assert.equal(c.server_version,'16.1.0');
  assert.equal(c.server_binary_sha256,pins.host);
  assert.equal(text(canisterId),pins.registry);
  assert.equal(text(sender),pins.controller);
  assert.equal(baseline.wasmSha256,pins.registryWasm);
  for (const [file,hash] of [
    ['./fixture.json','9fc05b88b95f97952057ead25765d2540c718648dfeb128f18b3fd5d4abcd4dd'],
    ['../../target/reg13-strict/final/build/registry.manifest.json',pins.registryManifest],
    ['../../target/candidate13/rangeswap.manifest.json',pins.poolManifest],
  ]) assert.equal(digest(await readFile(new URL(file,import.meta.url))),hash);
  return base;
}

export async function seed(ctx) {
  const {pic,canisterId:registry,sender} = ctx;
  const mode = process.env.RSX_DISPOSABLE_CHUNKS ?? 'retain';
  assert.ok(modes.includes(mode),'unrecognized fixture arm');
  assert.ok(!used.has(pic),'fixture reuse');
  used.add(pic);
  const base = await checkHost(ctx);
  const image = await loadPool(new URL('../../target/candidate13',import.meta.url).pathname);
  assert.equal(digest(image.wasm),pins.poolWasm);
  assert.equal(image.wasm.length,pins.bytes);
  const partHashes = [];
  for (let i=0;i<image.wasm.length;i+=524288) partHashes.push(digest(image.wasm.subarray(i,i+524288)));
  assert.deepEqual(partHashes,pins.approved);
  assert.equal(new Set(partHashes).size,8);
  const f = await wallet(ctx);
  const {gov,govern,b,x,y} = f;
  assert.equal(text(gov),pins.governance);
  const id = await provision(ctx,f,image);
  assert.equal(text(id),pins.target);
  const pool = client(pic,id,image.wire,gov);
  const subnet = await pic.getCanisterSubnetId(id);
  assert.equal(text(subnet),text(await pic.getCanisterSubnetId(registry)));
  const network = digest(Uint8Array.from(await pic.getPubKey(subnet)));
  const bound = () => {
    assert.equal(host(pic),base);
    assert.deepEqual([text(registry),text(id),text(gov),text(sender)],
      [pins.registry,pins.target,pins.governance,pins.controller]);
  };
  const mgmt = async (target,method,type,request=ref,value={canister_id:target}) => {
    bound();
    const raw = await pic.updateCall({sender:target===registry?sender:gov,
      canisterId:Principal.managementCanister(),targetSubnetId:subnet,method,arg:IDL.encode([request],[value])});
    return IDL.decode(type?[type]:[],raw)[0];
  };
  const status = target => mgmt(target,'canister_status',statusType);
  const parts = async () => (await mgmt(id,'stored_chunks',Vec(chunk))).map(r=>hex(r.hash)).sort();
  const clock = async () => Math.floor(await pic.getTime());

  async function snapshot() {
    const svc = await govern('service_info');
    const config = await govern('metadata');
    const candidates = await govern('candidates');
    const release = (await govern('release_status')).some;
    const job = (await govern('provision_status',1n)).some;
    const meta = await pool('metadata');
    const terms = await pool('pool_terms');
    const archive = await pool('get_swap_record_state');
    const a = await status(registry), p = await status(id);
    assert.equal(svc.ic_version,a.version);
    assert.equal(svc.release,release.version);
    assert.equal(archive.creation,terms.creation);
    assert.equal(digest(Uint8Array.from(await pic.getPubKey(subnet))),network);
    const c = candidates[0];
    const reading = {
      registry:principal(svc.registry),target:text(id),governance:principal(config.governance),
      poolWasm:hex(p.module_hash[0]),registryWasm:hex(a.module_hash[0]),
      controllers:p.settings.controllers.map(text).sort(),registryControllers:a.settings.controllers.map(text).sort(),
      registryVersion:a.version,poolVersion:p.version,registryRunning:'running' in a.status,
      poolRunning:'running' in p.status,revision:config.changes,ready:config.ready,enabled:config.enabled,
      candidates:candidates.length,candidate:c && {target:principal(c.id),approved:c.approved,
        hash:hex(c.hash),weight:c.weight,slot:c.slot},
      release:{active:svc.release_active,version:release.version,size:release.size,hash:hex(release.hash),
        ordered:release.hashes.map(hex)},
      job:{...job,hash:hex(job.hash),requester:principal(job.requester),target:principal(job.target)},
      pool:{registry:principal(terms.registry),target:principal(archive.pool),creation:terms.creation,
        epoch:terms.epoch,retired:terms.retired,records:meta.records,mode:meta.mode,
        inventory:[meta.inventory0,meta.inventory1],paused:archive.paused,completed:archive.completed},
      available:config.available,hash:hex(config.hash),storeBytes:p.memory_metrics.wasm_chunk_store_size,
      parts:await parts(),
    };
    return reading;
  }

  let activations = 0;
  async function activate() {
    assert.equal(++activations,1);
    const expires=(BigInt(await clock())+600000n)*1000000n;
    const code=await b('issue',2n,x,y,3000,3n,expires);
    assert.equal(code.state,4);
    const activated=await b('create_pool',3n,code.ticket,[0n,1n<<32n,0n],expires);
    assert.equal(activated.state,2);
    const [entry]=await b('pools',3,0n,32);
    assert.equal(principal(entry.id),pins.target);
    const meta=await pool('metadata');
    assert.deepEqual([meta.inventory0,meta.inventory1,meta.tick,meta.mode],[0n,0n,0,1]);
    assert.equal((await b('wallet')).available,5n);
    assert.deepEqual(await govern('candidates'),[]);
  }

  // The only possible writers are in this driver. These controlled changes
  // happen before the final observation, never during the management call.
  async function disturb() {
    if (mode === 'extra') {
      const extra = Uint8Array.of(9,8,7);
      const body = {canister_id:id,chunk:extra};
      const response = await mgmt(id,'upload_chunk',chunk,Record({canister_id:IDL.Principal,chunk:blob}),body);
      assert.equal(hex(response.hash),digest(extra));
    } else if (mode === 'stale') await pic.advanceTime(deadlineMs);
    else if (mode === 'poolPaused') assert.equal((await pool('set_dispatch_paused',true)).paused,true);
    else if (mode === 'allocated') await activate();
    else if (mode === 'changed') assert.equal(await govern('set_weight',bytes(id),9),0);
    else if (mode === 'unknown') throw Error('simulated unavailable final store observation');
  }

  let sent = 0;
  const refuse = reason => ({state:'refused',reason});
  const once = singleAttempt(async () => {
    const since = performance.now(), opened = await clock();
    try {
      // The registry has no standalone pause query. An advisory validation
      // at a known stale revision returns conflict (2), or busy if paused.
      if (mode === 'registryPaused') assert.equal((await f.controller('set_dispatch_paused',true)).paused,true);
      if (await govern('validate_batch',1n,0,2,1,bytes(Principal.anonymous()),[1n],[1n]) !== 2)
        return refuse('registry');
      const first = review(await snapshot());
      if (first) return refuse(first);
      await disturb();
      const last = review(await snapshot());
      if (last) return refuse(last);
      if (!inWindow(await clock()-opened,performance.now()-since)) return refuse('stale');
      bound();
      sent++;
      if (mode === 'missing') throw Error('request dropped before commit');
      await mgmt(id,'clear_chunk_store');
      if (mode === 'dropped') throw Error('reply dropped after commit');
      if (review(await snapshot(),true)) return {state:'uncertain'};
      return {state:'confirmed'};
    } catch (e) {
      // Every error terminates this fixture attempt. No automatic retry.
      if (sent) return {state:'uncertain'};
      if (mode === 'unknown' && e.message.startsWith('simulated unavailable')) return refuse('unknown');
      throw e;
    }
  });

  // Independent probes bracket the *whole* local action, including every
  // precondition and postcondition read. Subtract one status probe per target.
  await pic.tick(12);
  async function pair() { return [await status(id),await status(registry)]; }
  const warm = await pair(), pre = await pair();
  const before = await b('wallet');
  assert.equal(before.available,8n);
  let result = {state:'retained'};
  if (mode !== 'retain') {
    const work = once();
    if (mode === 'overlap') assert.deepEqual(await once(),refuse('consumed'));
    result = await work;
    assert.deepEqual(await once(),refuse('consumed'));
  }
  const post = await pair();
  const costs = pre.map((s,i)=>s.cycles-post[i].cycles-(warm[i].cycles-s.cycles));
  const saved = pre[0].idle_cycles_burned_per_day-post[0].idle_cycles_burned_per_day;
  const expected = {
    retain:'retained',release:'confirmed',overlap:'confirmed',dropped:'uncertain',missing:'uncertain',
    stale:'refused',allocated:'refused',poolPaused:'refused',registryPaused:'refused',
    extra:'refused',changed:'refused',unknown:'refused',
  };
  assert.equal(result.state,expected[mode],JSON.stringify(result));
  assert.equal(sent,Number(['confirmed','uncertain'].includes(result.state)));
  const committed = result.state === 'confirmed' || mode === 'dropped';
  const afterParts = await parts();
  const wanted = mode==='extra'?[...partHashes,digest(Uint8Array.of(9,8,7))]:[...partHashes];
  assert.deepEqual(afterParts,committed ? [] : wanted.sort());
  assert.equal(post[0].memory_metrics.wasm_chunk_store_size,BigInt(afterParts.length)*1048576n);
  if (committed) {
    assert.equal(pre[0].version,post[0].version);
    assert.equal(pre[0].memory_size-post[0].memory_size,8388608n);
    assert.ok(saved > 0n);
  }
  if (mode !== 'allocated') assert.deepEqual(await b('wallet'),before);
  if (['retained','confirmed'].includes(result.state)) await activate();
  assert.equal(activations,Number(mode==='allocated'||['retained','confirmed'].includes(result.state)));
  console.log('INSTALLATION_COST '+JSON.stringify({mode,...result,sent,committed,activations,
    stored:afterParts.length,pool:costs[0],registry:costs[1],saved,
    image:pins.poolWasm,service:pins.registryWasm,host:pins.host},(_,v)=>typeof v==='bigint'?String(v):v));
}
