// The existing disposable registry scenario drives setup. The status reader
// receives only fresh query envelopes and management status observations.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {seed as wallet, client, digest, bytes} from '../registry/test/wallet.mjs';
import {provision} from '../registry/test/provision.mjs';
import {loadPool} from '../registry/test/rehearse.mjs';
import {inspectRelease} from './inspection.mjs';
export {args} from '../registry/test/wallet.mjs';

export async function seed(ctx) {
  const {pic, canisterId:registry, baseline, sender} = ctx;
  const users = await wallet(ctx);
  const {gov, govern, alice, b, x, y, expires} = users;
  const image = await loadPool();
  const named = s => Principal.selfAuthenticating(new TextEncoder().encode('release/'+s));
  const admin = named('admin'), validator = named('validator');
  assert.equal(await govern('set_admins',[bytes(admin)],[bytes(validator)]),0);
  const clock = async () => Math.floor(await pic.getTime());
  const network = digest(Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(registry))));
  const settings = {registry, governance:gov, controllers:[sender], network, role:'installer',
    caller:gov, release:1n, jobId:1n, registryWasm:baseline.wasmSha256,
    poolWasm:digest(image.wasm), clock, maxAgeMs:30_000};
  const status = async id => {
    const canister_id = Principal.fromText(id);
    const response = await pic.updateCall({sender:id===registry.toText()?sender:gov,
      canisterId:Principal.managementCanister(), targetSubnetId:await pic.getCanisterSubnetId(canister_id),
      method:'canister_status',arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id}])});
    const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
      idle_cycles_burned_per_day:IDL.Nat,version:IDL.Nat64,settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
      status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})})],response);
    return {id, cycles:s.cycles, wasm:s.module_hash.length?Buffer.from(s.module_hash[0]).toString('hex'):null,
      version:s.version, idleCyclesPerDay:s.idle_cycles_burned_per_day, controllers:s.settings.controllers,
      running:'running' in s.status, at:await clock()};
  };
  function adapter({caller,role}) {
    const read = client(pic,registry,baseline.wire,caller);
    return {network,canisterId:registry,principal:caller,role,status,async query(method,...args) {
      assert.equal(baseline.wire[method].mode,'query');
      const value = await read(method,...args);
      return {id:registry.toText(),caller,at:await clock(),value};
    }};
  }
  const inspect = (config,actor=adapter(config),wasm=image.wasm) =>
    inspectRelease(config,actor,wasm,{includeBytes:true});
  const refuse = async (reason,...args) => {
    const result = await inspect(...args);
    assert.deepEqual(result,{state:'unknown',reason,verifiedBytes:null});
  };

  let config, uploaded = 0;
  // Observe after each accepted upload. No extra updates to the target.
  async function observe(method,...args) {
    const result = await govern(method,...args);
    if (method === 'provision' && result === 0) {
      const job = (await govern('provision_status',1n)).some;
      config = {...settings,target:Principal.fromUint8Array(job.target)};
    }
    if (method === 'upload_part' && result === 0) {
      const r = await inspect(config);
      assert.equal(r.state,'observed',r.reason);
      assert.equal(r.confirmedParts,++uploaded);
      assert.equal(r.pool.wasm,null);
      if (uploaded === r.approved.hashes.length) {
        assert.equal(r.phase,'uploaded');
        assert.equal(digest(r.verifiedBytes),settings.poolWasm);
      } else {
        assert.equal(r.phase,'uploading');
        assert.equal(r.verifiedBytes,null);
      }
    }
    return result;
  }
  const {id} = await provision(ctx,{...users,govern:observe},image,{deferPin:true});
  assert.equal(uploaded,Math.ceil(image.wasm.length/524288));
  const held = await inspect(config);
  assert.equal(held.phase,'installUncertain',held.reason);
  assert.equal(held.pool.wasm,settings.poolWasm);
  assert.equal(held.verifiedBytes,null);
  assert.equal(await govern('recover_provision',1n),0);
  const installed = await inspect(config);
  assert.equal(installed.phase,'installed',installed.reason);
  assert.equal(installed.allocation,'unobserved');
  assert.equal(installed.packageVersion,'0.1.0');
  assert.equal(installed.registry.wasm,settings.registryWasm);
  assert.ok(installed.registry.cycles>0n && installed.registry.idleCyclesPerDay>=0n);
  assert.equal(installed.registry.incomingCycles,null);
  assert.equal(installed.pool.id,id.toText());
  assert.equal(installed.governance,gov.toText());
  assert.deepEqual(installed.batchAdmins,[admin.toText()]);
  assert.deepEqual(installed.validators,[validator.toText()]);
  assert.equal(digest(installed.verifiedBytes),settings.poolWasm);
  assert.equal(Object.keys(installed).includes('verifiedBytes'),false);

  const endorsed = await inspect({...config,role:'validator',caller:validator});
  assert.equal(endorsed.phase,'installed',endorsed.reason);
  assert.equal(endorsed.verifiedBytes,null);
  await refuse('authority',{...config,role:'validator',caller:admin});
  await refuse('authority',{...config,role:'validator',caller:alice});
  await refuse('authority',{...config,caller:validator});
  await refuse('target',{...config,target:admin});
  await refuse('release',{...config,poolWasm:'0'.repeat(64)});
  const wrong = Uint8Array.from(image.wasm);
  wrong[9] ^= 1;
  await refuse('digest',config,adapter(config),wrong);
  const live = adapter(config);
  for(const [reason,patch] of [['stale',{at:1}],['module',{wasm:'0'.repeat(64)}],
    ['controllers',{controllers:[sender]}],['status',{running:false}]]) {
    await refuse(reason,config,{...live,status:async id=>({...await status(id),...patch})});
  }
  await refuse('parts',config,{...live,async query(method,...args) {
    const reply = await live.query(method,...args);
    if (method === 'release_status') reply.value.some.hashes.reverse();
    return reply;
  }});

  const code = await b('issue',2n,x,y,3000,3n,expires);
  assert.equal(code.state,4);
  const activation = await b('create_pool',3n,code.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(activation.state,2);
  const active = await inspect({...config,creation:activation.creation});
  assert.equal(active.allocation,'active',active.reason);
  assert.equal(digest(active.verifiedBytes),settings.poolWasm);
  await refuse('creation',{...config,creation:activation.creation+1n});
  assert.equal(await govern('set_admins',[bytes(admin)],[]),0);
  await refuse('authority',{...config,role:'validator',caller:validator});
  assert.equal((await govern('provision_status',1n)).some.phase,5);
  return 'Ordered uploads, uncertain installation, confirmed target, activation, authorized roster and refusals.';
}
