// PocketIC fixtures are created here. review() receives only query clients
// and a management status reader. It cannot change a queue or controller.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {active,loadPool} from '../registry/test/rehearse.mjs';
import {bytes,client,digest,install} from '../registry/test/wallet.mjs';
import {POOL,REGISTRY,review} from './review.mts';
export {args} from '../registry/test/wallet.mjs';

const text=p=>p.toText();
const outsider=Principal.selfAuthenticating(new TextEncoder().encode('governance-review/unrelated'));
const artifact=fileURLToPath(new URL('../../target/candidate10/',import.meta.url));
const ledgerHash='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const request=[IDL.Record({canister_id:IDL.Principal})];
const statusFields=[IDL.Record({version:IDL.Nat64,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
  settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
  status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})})];

export async function seed(ctx) {
  const {pic,sender,canisterId,baseline}=ctx;
  assert.equal(baseline.wasmSha256,REGISTRY);
  assert.equal(digest(await readFile(artifact+'rangeswap.manifest.json')),
    '2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5');
  const prepared=await loadPool(artifact);
  assert.equal(digest(prepared.wasm),POOL);
  const {gov,govern,creation,id,bank,token,retire}=await active(ctx,prepared);
  assert.equal(bank.hash,ledgerHash);
  assert.equal(token.hash,ledgerHash);
  assert.equal(new Set([gov,canisterId,sender,outsider,id].map(text)).size,5);
  const registry=text(canisterId), governance=text(gov);
  const subnet=await pic.getCanisterSubnetId(canisterId);
  const network=digest(new Uint8Array(await pic.getPubKey(subnet)));
  const clock=async()=>Math.floor(await pic.getTime());
  const observation=async(source,value)=>({source,network,at:await clock(),value});

  let observations=0;
  async function status(source) {
    ++observations;
    const target=Principal.fromText(source);
    const raw=await pic.updateCall({sender:source===registry?sender:gov, targetSubnetId:subnet,
      canisterId:Principal.managementCanister(),method:'canister_status',
      arg:IDL.encode(request,[{canister_id:target}])});
    const [s]=IDL.decode(statusFields,raw);
    const value={controllers:s.settings.controllers.map(text).sort(),running:'running' in s.status,
      version:s.version,wasm:Buffer.from(s.module_hash[0]).toString('hex')};
    return observation(source,value);
  }
  const query=(wire,caller)=>async(source,name,...args)=>{
    const m=wire[name];
    assert.equal(m.mode,'query');
    ++observations;
    const payload=await pic.queryCall({canisterId:Principal.fromText(source),sender:caller,
      method:m.methodName,arg:m.encodeRequest(args)});
    return observation(source,m.decodeResponse(new Uint8Array(payload)));
  };
  const registryControllers=(await status(registry)).value.controllers;
  assert.deepEqual(registryControllers,[text(sender)]);
  const anchor={network,registry,governance,registryControllers};
  const reader=(principal=gov)=>({
    anchor,clock,caller:async()=>text(principal),status,
    registry:query(baseline.wire,principal), pool:query(prepared.wire,principal)
  });
  const targets=[];
  const pinned=async(pool)=>({id:text(pool),version:(await status(text(pool))).value.version});
  const market={...await pinned(id),creation,phase:3};
  async function pins() {
    const issuedMs=await clock();
    return {network,registry,registryVersion:(await govern('service_info')).ic_version,
      revision:(await govern('metadata')).changes,issuedMs,expiresMs:issuedMs+30000};
  }
  // PocketIC accepts one round driver. Even a management status call
  // advances its test clock, so observe peers in a deterministic order.
  async function statuses() {
    const results=[];
    for (const pool of [id,...targets]) results.push((await status(text(pool))).value);
    return results;
  }
  const stable=async()=>({
    registry:(await status(registry)).value,metadata:await govern('metadata'),
    queue:await govern('candidates'),entry:await govern('pool_by_creation',creation),
    pools:await statuses(),
    custody:[await bank.balance(id),await token.balance(id),await bank.balance(canisterId)]
  });

  const checked=new Set();
  const assess=async(proposal,reason,observer=reader())=>{
    const report=await review(proposal,observer);
    assert.equal(report.executable,false);
    assert.equal(report.reason,reason,JSON.stringify({want:reason,got:report.reason,index:report.atIndex}));
    if (['extra-controller','keep-governance','keep-registry','matches','candidate-only','installer-roles'].includes(reason)) {
      assert.equal(report.state,reason==='matches'?'already-satisfied':'blocked');
      assert.deepEqual(report.rows,proposal.targets);
      assert.equal(report.caller,await observer.caller());
      checked.add(proposal.method);
    } else {
      assert.equal(report.state,'denied');
      assert.deepEqual(report.rows,[]);
    }
  };

  const addition={...await pins(),method:'batchAddPoolControllersValidate',targets:[market],controllers:[registry]};
  const removal={...addition,method:'batchRemovePoolControllersValidate'};
  const initial=await stable();
  const calls=observations;
  await assess(addition,'authority',reader(sender));
  await assess(removal,'authority',reader(outsider));
  assert.equal(observations,calls);
  await assess(addition,'matches');
  await assess({...addition,controllers:[text(outsider)]},'extra-controller');
  await assess(removal,'keep-registry');
  await assess({...removal,controllers:[governance]},'keep-governance');
  await assess({...removal,controllers:[text(outsider)]},'matches');
  await assess({...addition,targets:[{...market,creation:creation+100n}]},'unknown-creation');
  await assess({...addition,targets:[{...market,version:market.version+1n}]},'target-changed');
  assert.deepEqual(await stable(),initial);

  // The retired creation remains observable as a custody endpoint. No
  // controller on it is changed. The deployment has no obligations.
  await retire();
  const retired={...await pinned(id),creation,phase:5};
  const afterRetirement=await stable();
  const retiredPlan={...addition,...await pins(),targets:[retired]};
  await assess(retiredPlan,'matches');
  await assess({...retiredPlan,method:removal.method},'not-active');
  await assess(addition,'registry-changed');
  assert.deepEqual(await stable(),afterRetirement);

  // Two new *idle pools* with the exact same protected controller set.
  // Distinct from the retained retired creation above. All fixture writes
  // occur outside the reader. Both are empty when enrolled for the tests.
  for (let i=0;i<2;i++) {
    const pool=await install(ctx,prepared.wasm,prepared.arg);
    assert.equal(await client(pic,pool,prepared.wire,sender)('authorize_registry',bytes(canisterId)),true);
    await pic.updateCanisterSettings({canisterId:pool,sender,controllers:[gov,canisterId]});
    targets.push(pool);
  }
  const idle=[];
  for (const [i,t] of targets.entries()) idle.push({...await pinned(t),weight:11+i});
  const add={...await pins(),method:'addPoolInstallersValidate',targets:idle};
  const drop={...add,method:'removePoolInstallerValidate',targets:[idle[0]]};
  const empty=await stable();
  await assess(add,'candidate-only',reader(sender));
  await assess(add,'candidate-only');
  await assess(add,'authority',reader(outsider));
  await assess(drop,'not-idle');
  await assess({...add,targets:[{...await pinned(id),weight:1}]},'already-listed');
  assert.deepEqual(await stable(),empty);

  for (const [i,t] of targets.entries()) {
    assert.equal(await govern('queue_pool',bytes(t)),0);
    assert.equal(await govern('set_weight',bytes(t),idle[i].weight),0);
  }
  const full=await stable();
  assert.equal(full.metadata.available,2);
  const fresh=await pins();
  const roles={...fresh,method:'batchSetInstallerAdminsValidate',targets:idle,admins:[text(outsider)]};
  const grant={...fresh,method:'batchAddInstallerControllersValidate',targets:idle,controllers:[text(outsider)]};
  await assess({...add,...fresh},'already-listed');
  await assess({...drop,...fresh},'candidate-only',reader(sender));
  await assess(roles,'installer-roles');
  await assess(grant,'installer-roles');
  await assess(grant,'authority',reader(sender));
  await assess({...roles,targets:[idle[0]]},'inventory');
  await assess({...grant,targets:[idle[0],{...idle[1],weight:7}]},'inventory');
  assert.deepEqual(await stable(),full);
  assert.equal(checked.size,6);

  // A concurrent fixture write on the second observation invalidates a
  // previously observed weight. No controller is ever added or removed.
  let changed=false;
  await assess(roles,'inventory',{...reader(),status:async(source)=>{
    const value=await status(source);
    if (!changed && source===idle[1].id) {
      changed=true;
      assert.equal(await govern('set_weight',bytes(targets[0]),51),0);
    }
    return value;
  }});
  assert.equal(changed,true);
  const changedState=await stable();
  assert.equal(changedState.queue[0].weight,51);
  assert.deepEqual(changedState.pools,full.pools);
  assert.deepEqual(changedState.custody,full.custody);
  await assess(roles,'registry-changed');
  const refreshed=[{...idle[0],weight:51},idle[1]];
  await assess({...roles,...await pins(),targets:refreshed},'installer-roles');
  assert.deepEqual(await stable(),changedState);
  console.log('REVIEW',JSON.stringify({registry:REGISTRY,pool:POOL,ledger:ledgerHash,methods:[...checked].sort(),
    observed:observations,active:1,retired:1,idle:idle.length,concurrentWeightChangeRejected:changed,executable:0}));
}
