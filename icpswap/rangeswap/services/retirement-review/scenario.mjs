// Fresh local PocketIC setup only. The reader receives a separate adapter
// restricted to generated queries and the management status read.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {active,loadPool} from '../registry/test/rehearse.mjs';
import {bytes,client,install} from '../registry/test/wallet.mjs';
import {continuity} from '../backup/continuity.mjs';
import {fixtureKey,fixtureVault} from '../backup/fixture.mjs';
import {sha} from '../backup/verify.mjs';
import {staging,text} from '../refunds/inventory.mjs';
import {POOL,REGISTRY,batchClearRemovedPoolValidate as review} from './review.mts';
import {markdown} from './report.mts';
export {args} from '../registry/test/wallet.mjs';

const path = name=>fileURLToPath(new URL(name,import.meta.url));
const member = Principal.selfAuthenticating(new TextEncoder().encode('retirement-review/creator'));
const late = Principal.selfAuthenticating(new TextEncoder().encode('retirement-review/late'));
const serialize = value=>JSON.stringify(value,(_,v)=>typeof v === 'bigint'?String(v):v,2)+'\n';

async function fixture(ctx,directory) {
  const {pic,canisterId,sender,baseline} = ctx;
  assert.equal(baseline.wasmSha256,REGISTRY);
  const dir = path('../../target/candidate9/');
  assert.equal(sha(await readFile(dir+'rangeswap.manifest.json')),
    '7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db');
  const prepared=await loadPool(dir);
  const image={...prepared,wasmSha256:sha(prepared.wasm),
    descriptor:JSON.parse(await readFile(dir+'rangeswap.wire.json','utf8')),
    createPayloadCodec:(await import('../../target/candidate9/rangeswap.wire.runtime.mjs')).createPayloadCodec};
  assert.equal(image.wasmSha256,POOL);
  const {govern,creation,id,gov,bank,token} = await active(ctx,prepared);
  assert.equal(bank.hash,'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b');
  assert.equal(token.hash,bank.hash);
  assert.equal(new Set([gov,member,late,sender].map(text)).size,4);
  const clock=async()=>Math.floor(await pic.getTime());
  const expires=(BigInt(await clock())+600000n)*1000000n;
  const other=await install(ctx,image.wasm,image.arg);
  const as=(pool,principal)=>client(pic,pool,image.wire,principal);
  const user=client(pic,canisterId,baseline.wire,member);
  assert.equal(await as(other,sender)('authorize_registry',bytes(canisterId)),true);
  await pic.updateCanisterSettings({canisterId:other,sender,controllers:[gov,canisterId]});
  assert.equal(await govern('queue_pool',bytes(other)),0);
  await bank.mint(member,12n);
  await bank.approve(member,10n);
  assert.equal((await user('move_funds',1n,2,8n,2n,expires)).state,2);
  const ticket=await user('issue',2n,bytes(bank.id),bytes(token.id),500,3n,expires);
  assert.equal(ticket.state,4);
  const second=await user('create_pool',3n,ticket.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(second.state,2);
  assert.equal(text(second.pool),text(other));

  const ids=[id,other], creations=[creation,second.creation];
  const subnet=await pic.getCanisterSubnetId(canisterId);
  const rootKey=new Uint8Array(await pic.getPubKey(subnet)),network=sha(rootKey);
  const management=async (pool,caller)=>{
    const arg=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:pool}]);
    const response=await pic.updateCall({sender:caller,targetSubnetId:subnet,canisterId:Principal.managementCanister(),
      method:'canister_status',arg});
    const [s]=IDL.decode([IDL.Record({version:IDL.Nat64,cycles:IDL.Nat,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
      idle_cycles_burned_per_day:IDL.Nat,settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
      status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})})],response);
    return {pool:text(pool),at:await clock(),version:s.version,running:'running' in s.status,
      wasm:Buffer.from(s.module_hash[0]).toString('hex'),controllers:s.settings.controllers,
      cycles:s.cycles,idleCyclesPerDay:s.idle_cycles_burned_per_day};
  };
  assert.equal((await management(canisterId,sender)).wasm,REGISTRY);
  function source(pool,build,principal) {
    const raw=(name,...args)=>{
      const m=build.wire[name];
      assert.equal(m.mode,'query');
      return pic.queryCall({sender:principal,canisterId:pool,method:m.methodName,arg:m.encodeRequest(args)});
    };
    return {canisterId:pool,principal,network,wasm:build.wasmSha256,
      status:()=>management(pool,principal),rawTip:()=>raw('certified_tip'),raw,
      async query(name,...args) {
        const value=build.wire[name].decodeResponse(await raw(name,...args));
        return {pool:text(pool),at:await clock(),value};
      }};
  }
  const registry=source(canisterId,baseline,gov);
  const pools=new Map(ids.map(p=>[text(p),source(p,image,gov)]));
  const copies=new Map();
  const clients={registry,pools,copies,clock};
  async function plan() {
    const targets=[];
    for(const c of creations) {
      const row=(await govern('pool_by_creation',c)).some;
      const pool=text(row.id);
      const h=(await pools.get(pool).query('operator_health')).value;
      targets.push({pool,creation:c,creator:text(row.creator),ledgers:[text(row.ledger0),text(row.ledger1)],
        tier:row.tier,spacing:row.spacing,version:h.version,records:h.records});
    }
    return {registry:text(canisterId),governance:text(gov),network,
      registryVersion:(await govern('service_info')).ic_version,revision:(await govern('metadata')).changes,
      targets,maxAgeMs:30000,maxBackupAgeMs:60000,maxPages:64,
      reserve:{days:1n,exitReserve:1000000000n,perPending:50000000n,trades:1n,perTrade:100000000n}};
  }
  const rejected=(report,reason,index=null)=>{
    assert.deepEqual(report,{membership:'denied',reason,targetIndex:index,complete:false,canClear:false,rows:[]});
  };
  rejected(await review(await plan(),clients),'not-retired',0);
  const owner=as(other,member);
  const ledgers=[bank,token].sort((a,b)=>text(a.id)<text(b.id)?-1:1);
  const [a,b]=ledgers;
  // Deposit twice the fee through the creator's staging account. The net
  // remains available as dust and cannot be silently written off.
  const stage=(who,gross)=>a.admin.mint({owner:other,subaccount:[Uint8Array.from(staging(who))]},gross);
  await stage(member,2n*a.fee);
  assert.equal(await owner('submit',{id:1n,route:3,amount:2n*a.fee,zero_for_one:true,minimum:0n,
    partial:false,fee0:a.fee,fee1:b.fee,subaccount:[],expires}),0);
  for(let turn=0;turn<40 && !(await owner('operation',1n)).settled;turn++) await pic.tick(3);
  assert.equal((await owner('operation',1n)).funding.state,4);
  await b.admin.mint({owner:other,subaccount:[Uint8Array.from(staging(member))]},90n+b.fee);
  const request = {id:2n,route:3,amount:90n+b.fee,zero_for_one:false,minimum:0n,
    partial:false,fee0:a.fee,fee1:b.fee,subaccount:[],expires};
  assert.equal(await owner('submit',request),0);
  for(let turn=0;turn<40 && !(await owner('operation',2n)).settled;turn++) await pic.tick(3);
  assert.equal((await owner('operation',2n)).funding.state,4);
  await pic.tick(12);
  const versions=[];
  for(const c of creations) versions.push((await govern('pool_profile',c)).some.version);
  const command=[1n,(await govern('metadata')).changes,4,0,bytes(Principal.anonymous()),creations,versions];
  assert.equal(await govern('validate_batch',...command),0);
  assert.equal(await govern('execute_batch',...command),0);
  assert.deepEqual([...(await govern('batch_status',1n)).some.states],[3,3]);
  assert.equal(await user('batch_status',1n),null);
  await assert.rejects(owner('retirement_inventory',second.creation,0n,0n,16),/controller required/);
  // One book withdrawal and one independent staged return lose their
  // ledger replies. Both transfer effects are real. No review may resend.
  const prior=await b.balance(member);
  await b.admin.set_fault(2);
  assert.equal(await owner('submit',{...request,id:3n,amount:90n,route:5}),0);
  for(let turn=0;turn<40 && (await owner('operation',3n)).output.state!==3;turn++) await pic.tick(3);
  assert.equal((await owner('operation',3n)).output.state,3);
  assert.equal(await b.balance(member),prior+90n-b.fee);
  const lateOwner=as(other,late);
  await stage(late,77n);
  await a.admin.set_fault(2);
  assert.equal((await lateOwner('return_staged',bytes(a.id),1n,77n,a.fee,expires)).state,2);
  assert.equal(await a.balance(late),77n-a.fee);
  await pic.tick(14);
  await pic.advanceTime(1001);
  await pic.tick(6);
  const vault=fixtureVault(directory,await fixtureKey());
  for(const pool of ids) {
    const c=pools.get(text(pool));
    const store=continuity({source:pool,image,rootKey,vault,clock});
    const peer={source:pool,query:c.raw,moduleHash:async()=>(await c.status()).wasm};
    const receipt=await store.pin(peer);
    await store.resume(receipt,peer);
    copies.set(text(pool),{receipt,image,rootKey,vault:{get:vault.get}});
  }
  const selected={...await plan(),batchId:1n};
  const verified=await review(selected,clients);
  assert.equal(verified.complete,true,serialize(verified));
  assert.equal(verified.membership,'verified');
  assert.equal(verified.canClear,false);
  assert.deepEqual(verified.rows.map(r=>r.backup.state),['current','current']);
  assert.deepEqual(verified.rows.map(r=>r.resources.state),['met','met']);
  assert.deepEqual(verified.rows.map(r=>r.inventory.accounts),[0n,1n]);
  assert.deepEqual(verified.rows.map(r=>r.inventory.canClear),[false,false]);
  assert.deepEqual(verified.rows[1].inventory.dust,[a.fee,0n]);
  assert.deepEqual(verified.rows[1].returns,{open:1,foreign:0,disputed:0,staged:[77n,0n],pages:5});
  assert.equal(verified.rows[1].inventory.pending,1);
  assert.deepEqual(verified.rows[1].inventory.reserved,[0n,90n]);
  const summary=markdown(verified);
  assert.ok(summary.includes('Clearance denied') && !summary.includes(text(late)) && !summary.includes(text(member)));
  const [first,last]=selected.targets;
  rejected(await review({...selected,targets:[last,first]},clients),'batch-mismatch');
  rejected(await review({...selected,targets:[last]},clients),'batch-mismatch');
  rejected(await review({...selected,targets:[first,first]},clients),'invalid-plan');
  rejected(await review({...selected,batchId:2n},clients),'batch-mismatch');
  rejected(await review({...selected,batchId:undefined,targets:[first,{...last,creation:999n}]},clients),'unknown-creation',1);
  rejected(await review({...selected,targets:[first,{...last,creator:first.creator}]},clients),'wrong-creation',1);
  rejected(await review({...selected,revision:selected.revision+1},clients),'registry-changed');
  rejected(await review({...selected,targets:[{...first,version:first.version+1n},last]},clients),'pool-changed',0);
  rejected(await review({...selected,governance:text(member)},
    {...clients,registry:source(canisterId,baseline,member)}),'governance');
  const missing=await review(selected,{...clients,copies:new Map()});
  assert.equal(missing.complete,false);
  assert.deepEqual(missing.rows.map(r=>r.backup.state),['missing','missing']);
  const crossed=await review(selected,{...clients,copies:new Map([[first.pool,copies.get(last.pool)]])});
  assert.equal(crossed.rows[0].backup.state,'unavailable');
  assert.equal(crossed.complete,false);
  // Expiry can occur after the first pool's initially current reading.
  const expiring=new Map(pools), secondSource=pools.get(last.pool);
  let advanced=false;
  expiring.set(last.pool,{...secondSource,async query(name,...args) {
    if (!advanced && name==='recovery_obligations') {
      advanced=true;
      await pic.advanceTime(10);
    }
    return secondSource.query(name,...args);
  }});
  const expired=await review({...selected,maxBackupAgeMs:1},{...clients,pools:expiring});
  assert.equal(expired.complete,false);
  assert.deepEqual(expired.rows.map(r=>r.backup.state),['expired','expired']);
  const capped=await review({...selected,maxPages:4},clients);
  assert.equal(capped.rows[0].returns.open,0);
  assert.equal(capped.rows[1].returns,null);
  assert.equal(capped.complete,false);
  const short=await review({...selected,reserve:{...selected.reserve,exitReserve:1n<<96n}},clients);
  assert.ok(short.complete && short.rows.every(r=>r.resources.state==='shortfall' && r.resources.reserveGap>0n));
  assert.ok([verified,missing,crossed,expired,capped,short].every(result=>!result.canClear));
  // No review wrote to either canister or repeated the uncertain transfer.
  const {batchId,...expected}=selected;
  assert.equal(batchId,1n);
  assert.deepEqual(await plan(),expected);
  assert.equal(await b.balance(member),prior+90n-b.fee);
  assert.equal((await owner('operation',3n)).output.state,3);
  assert.equal(await a.balance(late),77n-a.fee);
  assert.equal((await lateOwner('staged_return_status',bytes(a.id))).state,2);
  assert.deepEqual((await govern('pools',5,0n,8)).map(row=>row.creation),creations);

  // Local fixture change during the second pool's review. Final validation
  // must reject every row, including the first pool's otherwise good data.
  const shifted=new Map(pools), secondClient=pools.get(last.pool);
  let changed=false;
  shifted.set(last.pool,{...secondClient,async query(name,...args) {
    if (!changed && name==='recovery_obligations') {
      changed=true;
      await pic.updateCanisterSettings({canisterId:id,sender:gov,controllers:[gov,canisterId,member]});
    }
    return secondClient.query(name,...args);
  }});
  rejected(await review(selected,{...clients,pools:shifted}),'pool-changed',0);
  assert.ok(changed);
  rejected(await review(await plan(),clients),'controllers',0);
  const files={'operator.md':summary,'retired.json':serialize(verified),
    'needs-review.md':markdown(capped),'reserve.md':markdown(short)};
  for(const [name,data] of Object.entries(files))
    await writeFile(path('./target/'+name),data,{mode:0o600});
  console.log('Verified governed retirement batch',REGISTRY,POOL,'with two current sealed histories, dust, a held withdrawal and an ambiguous pair return.');
  console.log('Denied active, unknown, wrong and partial targets, role, version and controller drift. Missing or crossed backups and bounded journal scans stayed incomplete.');
}

export async function seed(ctx) {
  const directory=await mkdtemp(path('./target/sealed-'));
  try {await fixture(ctx,directory);}
  finally {await rm(directory,{force:true,recursive:true});}
}
