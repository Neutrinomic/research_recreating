// Local-only exact J17 probes for the pinned C13 and C14 artifacts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {PocketIc} from '@dfinity/pic';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

const here=import.meta.dirname;
assert.equal(here,process.cwd());
const app=resolve(here,'../../..');
const build=Number(process.argv[2]);
assert.ok(build===13||build===14);
const label=process.argv[3];
assert.match(label,/^[a-z0-9-]+$/);
const viewer=Number(process.argv[4]);
assert.ok(Number.isInteger(viewer)&&viewer>1024&&viewer<65536);
const folder=resolve(here,'c'+build+'-'+label);
const binaryHash='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4';
const bin=resolve(process.env.POCKET_IC_BIN);
const digest=b=>createHash('sha256').update(b).digest('hex');
const hash=async p=>digest(await readFile(p));
const stringify=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n';
const save=(name,data)=>writeFile(resolve(folder,name+'.json'),stringify(data),{flag:'wx'});
const registryDir=resolve(app,'target/reg13-strict/final/build');
const poolDir=resolve(app,'target/candidate'+build);
const manifests={
  13:'703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1',
  14:'98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a'};
const inputs={
  ['target/candidate'+build+'/rangeswap.manifest.json']:manifests[build],
  'target/reg13-strict/final/build/registry.manifest.json':'3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915',
  'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm':'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b',
  'services/owner-activity/cost/strict-tick.mjs':'d92af4f9e599c3dcd039ea3b243755bcdab00c5e17269e7743b629c6d11f9955',
  'services/fees-v4/test/registry.mjs':'de774401a2d60d4c41ac81fbc550f0709f046b9792ae2d51b33b27e97e815383',
  'services/registry/test/rehearse.mjs':'a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59',
  'services/registry/test/wallet.mjs':'b38e4593eba1a382688c7927f4a14c87dc547fd5da1f6a2f202988720f8217d3',
  'test/chunked.mjs':'f4c4499e7e2b43d51071c29705c47de2a662ff6f357d59ed1b9e4d0b64bcdb22',
  'test/rehearse.mjs':'e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f',
  'test/package-lock.json':'1fbd12cc7c28263bf14c0c7cb14b4864e8e3d3541922af7ae51a4ccccc67e789',
  'peers/ledger/idl.mjs':'19f8779c2114820a6f4f0d5d43956115895314bd1272f1c2cccde46216f87d35',
};
assert.equal(await hash(bin),binaryHash);
for(const [file,expected] of Object.entries(inputs))assert.equal(await hash(resolve(app,file)),expected,file);
const {installSingleSubmissionTick}=await import('./strict-tick.mjs');
const {args}=await import('../../../test/chunked.mjs');
const {installPeer}=await import('../../../services/fees-v4/test/registry.mjs');
const {client,bytes}=await import('../../../services/registry/test/wallet.mjs');
const {active,loadPool}=await import('../../../services/registry/test/rehearse.mjs');
const {alice,deadline,intent,waitFor}=await import('../../../test/rehearse.mjs');
const image=await loadPool(poolDir);
assert.equal(image.wire.configure,undefined);
assert.equal(!!image.wire.owner_activity,build===14);
const manifest=JSON.parse(await readFile(resolve(poolDir,'rangeswap.manifest.json')));
const readArtifact=async ext=>{
  const file=resolve(poolDir,'rangeswap.'+ext);
  const bytes=await readFile(file);
  assert.equal(digest(bytes),manifest.outputs.find(o=>o.path===file).sha256);
  return bytes;
};
const inspect=JSON.parse(await readArtifact('inspect.json'));
assert.equal(inspect.bytes,image.wasm.length);
const mem=JSON.parse(await readArtifact('memory.json'));
const artifact={
  inspect,wasm:digest(image.wasm),policies:digest(await readArtifact('policies.json')),
  static_span:mem.data_end-mem.static_data_base,startup_reset_bytes:mem.startup_reset_bytes,
  heap_base:mem.heap_base,initial_memory_bytes:mem.initial_memory_bytes,page_size:mem.page_size,
  profile:mem.profile,upgrade_option:mem.upgrade_option,
};

async function memory(pic,sender,canisterId) {
  const {Record,Nat,Opt,Vec,Nat8}=IDL;
  const response=await pic.updateCall({canisterId:Principal.managementCanister(),sender,
    targetSubnetId:await pic.getCanisterSubnetId(canisterId),method:'canister_status',
    arg:IDL.encode([Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
  const [s]=IDL.decode([Record({idle_cycles_burned_per_day:Nat,memory_size:Nat,
    module_hash:Opt(Vec(Nat8)),memory_metrics:Record({
      wasm_memory_size:Nat,stable_memory_size:Nat,wasm_binary_size:Nat,global_memory_size:Nat,
      custom_sections_size:Nat,canister_history_size:Nat,wasm_chunk_store_size:Nat,
      snapshots_size:Nat,log_memory_store_size:Opt(Nat)
    })})],response);
  assert.equal(Buffer.from(s.module_hash[0]).toString('hex'),artifact.wasm);
  return {bytes:s.memory_size,idle_cycles_burned_per_day:s.idle_cycles_burned_per_day,parts:s.memory_metrics};
}

async function probe(pic,pool,wire) {
  const api='http://127.0.0.1:'+viewer+'/api'+pic.client.instancePath+'/canisters/'+pool.toText();
  const request=async(path,body)=>{
    const res=await fetch(api+path,{redirect:'error',...(body&&{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    assert.ok(res.ok,'profiler '+path+' '+res.status);
    return res.json();
  };
  const observations={};
  async function measure(key,name,...params) {
    const m=wire[name];
    assert.equal(m.mode,'query');
    const arg=m.encodeRequest(params);
    const response=await pic.queryCall({sender:alice,canisterId:pool,method:m.methodName,arg});
    const result=m.decodeResponse(response);
    assert.deepEqual(Buffer.from(m.encodeResponse(result)),Buffer.from(response));
    observations[key]={method:m.methodName,params,request:arg.byteLength,reply:response.byteLength,
      requestSha256:digest(arg),replySha256:digest(response)};
    return result;
  }
  assert.equal((await request('/profile',{max_executions:32})).tracing,true);
  try {
    const page=await measure('history','operation_page',0n,32);
    const balances=await measure('balances','balances');
    const capacity=await measure('capacity','admission_capacity');
    const meta=await measure('meta','metadata');
    const terms=await measure('terms','pool_terms');
    const pending=page.rows.filter(r=>!r.status.settled);
    assert.deepEqual(page.rows.map(r=>r.status.id),Array.from({length:32},(_,i)=>BigInt(i+1)));
    assert.deepEqual(pending.map(r=>r.status.id),[31n,32n]);
    assert.deepEqual([capacity.admissions,capacity.pending,capacity.records],[32,1,meta.records]);
    assert.deepEqual([balances.high,balances.reserved0,balances.reserved1],[32n,0n,1000n]);
    if(build===14)for(const onlyPending of [false,true]){
      const key=onlyPending?'unsettled':'all';
      const p=(await measure(key,'owner_activity',[],32,onlyPending)).some;
      const expected=(onlyPending?pending:page.rows).toReversed();
      assert.deepEqual(p.rows.map(r=>r.transaction),expected.map(r=>Number(r.status.id)));
      assert.deepEqual(p.rows.map(r=>r.operation),expected);
      assert.deepEqual([p.balances,p.mode,p.records,p.retired,p.can_exit,p.pending_funding,p.examined,p.next,p.paused],
        [balances,meta.mode,capacity.records,terms.retired,terms.can_exit,capacity.pending,32,[],false]);
      for(const field of ['owner','pool','ledger0','ledger1'])assert.deepEqual(p[field],page[field]);
    }
    return {observations,records:meta.records,balances};
  } finally {
    await request('/stop',{});
    const summary=await request('/summary?top=64');
    await save('summary',summary);
    console.log('profile',summary.executions,summary.dropped_executions);
  }
}

async function exercise(pic) {
  const sender=Principal.selfAuthenticating(Uint8Array.of(1));
  args({pic});
  const ctx={pic,sender};
  const registry=await installPeer(ctx,'registry',registryDir);
  const {id:pool,wire,bank,token,gov}=await active({...ctx,canisterId:registry.id,baseline:{wire:registry.wire}},image);
  const [a,b]=[bank,token].sort((x,y)=>x.id.toText()<y.id.toText()?-1:1);
  const desk=client(pic,pool,wire,alice);
  const admin=client(pic,pool,wire,gov);
  const terms={expires:await deadline(pic),fee0:a.fee,fee1:b.fee};
  assert.deepEqual([await a.balance(pool),await b.balance(pool)],[0n,0n]);
  assert.equal(await admin('set_mode',0),true);
  const opened=await memory(pic,gov,pool);
  const nextBlock=async t=>(await t.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  async function fund(t,id,net,lost=false) {
    await t.mint(alice,net+2n*t.fee);
    const approval=await t.as(alice).icrc2_approve({spender:{owner:pool,subaccount:[]},amount:net+t.fee,
      expected_allowance:[0n],expires_at:[terms.expires],from_subaccount:[],fee:[t.fee],memo:[],created_at_time:[]});
    assert.ok('Ok' in approval);
    const block=await nextBlock(t);
    if(lost)await t.admin.set_fault(2);
    assert.equal(await desk('submit',intent(id,4,net,{...terms,zero_for_one:t===a})),0);
    const s=await waitFor(pic,desk,id,lost?r=>r.funding.state===3:undefined);
    if(!lost)assert.deepEqual([s.decision,s.funding.block.some],[5,block]);
    return block;
  }
  await fund(a,1n,20000n);
  await fund(b,2n,20000n);
  assert.equal(await desk('liquidity',{...terms,id:3n,op:1,position:0n,desired0:3000n,desired1:3000n,
    minimum0:0n,minimum1:0n,liquidity:[],lower:-60,upper:60,order:0n,limit:0,
    other:bytes(Principal.anonymous()),subaccount:[]}),0);
  await waitFor(pic,desk,3n);
  for(let id=4n;id<=30n;id++){
    const left=id%2n===0n;
    const q=await desk('quote',left,100n);
    assert.ok(q.gross>0n);
    assert.equal(await desk('submit',intent(id,0,100n,{...terms,zero_for_one:left,minimum:q.gross})),0);
    const r=await waitFor(pic,desk,id);
    assert.deepEqual([r.decision,r.used,r.gross],[2,100n,q.gross]);
  }
  const sub=Uint8Array.from({length:32},()=>37);
  const withdrawal=await nextBlock(b);
  await b.admin.set_fault(2);
  assert.equal(await desk('submit',intent(31n,5,1000n,{...terms,zero_for_one:false,subaccount:[...sub]})),0);
  await waitFor(pic,desk,31n,s=>s.output.state===3);
  assert.equal(await b.balance(alice,sub),1000n-b.fee);
  const deposit=await fund(a,32n,1000n,true);
  await pic.tick(12);
  const seeded=await memory(pic,gov,pool);
  const start=await pic.getTime();
  const result=await probe(pic,pool,wire);
  assert.equal(await pic.getTime(),start);
  const after=await memory(pic,gov,pool);
  assert.deepEqual(after,seeded);
  assert.equal(await desk('reconcile_at',31n,1,withdrawal),true);
  assert.equal(await desk('reconcile_at',32n,0,deposit),true);
  assert.equal((await waitFor(pic,desk,31n)).output.block.some,withdrawal);
  assert.equal((await waitFor(pic,desk,32n)).funding.block.some,deposit);
  assert.equal((await desk('admission_capacity')).pending,0);
  assert.equal((await desk('balances')).reserved1,0n);
  assert.equal(await b.balance(alice,sub),1000n-b.fee);
  return {registry:registry.hash,pool:pool.toText(),ledger:a.hash,start,fees:[a.fee,b.fee],
    memory:{opened,seeded,after},...result,settledAfterProbe:true};
}

await mkdir(folder);
await mkdir('tmp',{recursive:true});
const temp=await mkdtemp('/proc/'+process.pid+'/cwd/tmp/pic-');
const portFile=temp+'/port';
const child=spawn(bin,['--ip-addr','127.0.0.1','--port-file',portFile,'--memory-access-viewer-port',String(viewer)],{
  cwd:here,stdio:['ignore','ignore','inherit'],env:{...process.env,LD_LIBRARY_PATH:process.env.POCKET_IC_LIBRARY_PATH,
    TMPDIR:temp,TEMP:temp,TMP:temp,HOME:temp,XDG_CACHE_HOME:temp,POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB:'1024'}});
const closed=new Promise(done=>child.once('close',done));
let pic;
try {
  let port;
  for(let i=0;i<600&&!port;i++){
    assert.equal(child.exitCode,null);
    port=Number(await readFile(portFile,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return ''}));
    if(!port)await delay(50);
  }
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  pic=await PocketIc.create('http://127.0.0.1:'+port,{
    application:[{state:{type:'new'},enableDeterministicTimeSlicing:true,enableBenchmarkingInstructionLimits:false}],
    processingTimeoutMs:300000});
  let ticks=0;
  installSingleSubmissionTick(pic,e=>{if(e.kind==='tick-post')ticks++;});
  const result=await exercise(pic);
  await save('observed',{build,binaryHash,inputs,node:process.version,runner:await hash('measure.mjs'),ticks,
    summarySha256:await hash(resolve(folder,'summary.json')),artifact,...result});
  console.log('PASS',folder);
} finally {
  try {await pic?.tearDown();} finally {child.kill();await closed;}
}
