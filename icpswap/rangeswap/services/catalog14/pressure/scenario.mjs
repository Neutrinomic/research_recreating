// Isolated pressure image -> unmodified release. PocketIC only.
// The WAT peers hold no tokens. Only their controller may advance the
// synthetic revision, and the two position scans check exact request bytes.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

export function args() { return [null]; }

const POOLS=128, LIVE=10_000n, PREFIX=32_768n, SOURCE=1_000_000n;
const STAGED=SOURCE+1n, RESTART=SOURCE+2n, TOTAL=5_161_536n;
const RELEASE='4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161';
const helpers=['seed_catalog_positions','seed_catalog_preferences','populate_for_measurement'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const bytes=p=>p.toUint8Array();
const none=bytes(Principal.anonymous());
const actor=name=>Principal.selfAuthenticating(new TextEncoder().encode('catalog-pressure/'+name));
const oldOwner=bytes(actor('old')), newOwner=bytes(actor('new')), restartOwner=bytes(actor('restart'));
const follower=actor('follower'), outsider=actor('no-key');
const show=(tag,row)=>console.log('PRESSURE14_'+tag,
  JSON.stringify(row,(_,v)=>typeof v==='bigint'?String(v):v));
const root=new URL('../../../target/expanded8/',import.meta.url);

async function peerCodecs() {
  const pins={
    ts:'3072d17637753faebe1836b4c680c1e0deee7274399c5f8782741c6f03c53a8b',
    'runtime.mjs':'a9d280008d29cc112736198821c324538d4b178359a8eab1cc2d59c9110448bd',
    'codec.mjs':'d117747ff6eebe864e7e14cbd02391b803451bbaf760d90081000afbecff33b7',
  };
  for (const [suffix,digest] of Object.entries(pins)) {
    assert.equal(hash(await readFile(new URL('rangeswap.wire.'+suffix,root))),digest);
  }
  return import(new URL('rangeswap.wire.ts',root));
}

async function status({pic,sender},canisterId) {
  const request=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply=await pic.updateCall({sender,canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),arg:request});
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,idle_cycles_burned_per_day:IDL.Nat,
    memory_size:IDL.Nat,memory_metrics:metrics,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply);
  return {module:Buffer.from(s.module_hash[0]).toString('hex'),heap:s.memory_metrics.wasm_memory_size,
    stable:s.memory_metrics.stable_memory_size,bytes:s.memory_size,cycles:s.cycles,
    idle:s.idle_cycles_burned_per_day};
}

async function measure(ctx,image,phase,detail={}) {
  const point=await status(ctx,ctx.canisterId);
  assert.equal(point.module,image.wasmSha256);
  show('POINT',{phase,...detail,...point});
  return point;
}

async function install(ctx,wasm) {
  const {pic,sender}=ctx;
  const canisterId=await pic.createCanister({sender,controllers:[sender],cycles:100_000_000_000_000n});
  await pic.installCode({sender,canisterId,wasm,arg:new Uint8Array()});
  assert.equal((await status(ctx,canisterId)).module,hash(wasm));
  return bytes(canisterId);
}

async function advance({pic,sender},pool) {
  await pic.updateCall({sender,canisterId:Principal.fromUint8Array(pool),
    method:'next_revision',arg:new Uint8Array()});
}

function wat(module) {
  return execFileSync('wat2wasm',['-','--output=-'],{input:'(module '+module+')'});
}

function pages() {
  let offset=0,data='';
  function reply(value) {
    const raw=Array.from(new Uint8Array(value),x=>'\\'+x.toString(16).padStart(2,'0')).join('');
    const ref='(call $append (i32.const '+offset+') (i32.const '+value.byteLength+')) (call $reply)';
    data+=' (data (i32.const '+offset+') "'+raw+'")';
    offset+=value.byteLength;
    assert.ok(offset<32768);
    return ref;
  }
  const query=(name,body)=>' (func (export "canister_query '+name+'") '+body+')';
  function compile(body,imports='') {
    return wat('(import "ic0" "msg_reply_data_append" (func $append (param i32 i32)))'+
      '(import "ic0" "msg_reply" (func $reply))'+imports+
      '(memory (export "memory") 1)'+data+body);
  }
  return {reply,query,compile};
}

function token() {
  const {reply,query,compile}=pages();
  return compile(query('icrc1_name',reply(IDL.encode([IDL.Text],['Pressure token'])))+
    query('icrc1_symbol',reply(IDL.encode([IDL.Text],['PT'])))+
    query('icrc1_decimals',reply(IDL.encode([IDL.Nat8],[8]))));
}

// Compare small fixed method arguments against the pool's actual Wire encoding.
// Never interpolate a caller string into WAT. The 64-byte scratch is private.
function requestEquals(payload) {
  assert.ok(payload.length<=64);
  let result='(i32.eq (call $size) (i32.const '+payload.length+'))';
  for (const [i,v] of payload.entries()) {
    result='(i32.and '+result+' (i32.eq (i32.load8_u (i32.const '+(32768+i)+')) (i32.const '+v+')))';
  }
  return result;
}

function poolModule(wire,ledger0,ledger1) {
  const {reply,query,compile}=pages();
  const result=(method,object)=>reply(wire[method].encodeResponse(object));
  const metadata=records=>result('metadata',{ledger0,ledger1,fee0:2n,fee1:3n,
    tick:0,sqrt:[0n,1n<<32n,0n],growth0:[0n,0n],growth1:[0n,0n],inventory0:0n,
    inventory1:0n,records,mode:0});
  const terms={registry:none,creation:0n,creator:none,retired:false,fee_ppm:3000,
    spacing:60,active:[1000000n,0n],orders:true,receiver:none,epoch:1n,role:0,
    can_deposit:true,can_exit:true,protocol0:0n,protocol1:0n,next_request:1n,remaining:0n};
  const fill={zero_for_one:true,requested:8n,effective:7n,minimum:4n,swap_fee:1n,residual:1n,gross:5n};
  const activity={configured:true,consumer:false,count:SOURCE,confirmed:0n,pending:false,
    last:{some:fill},incoming:0n,outgoing:0n,attempts:0n};
  const empty=result('positions',[]);
  const fresh=result('positions',[LIVE+1n]);
  const detail=result('position',{id:LIVE+1n,owner:restartOwner,approved:none,approval_version:0n,
    lower:-60,upper:60,liquidity:[1000n,0n],principal0:1n,principal1:2n,income0:0n,
    income1:0n,order:0n,state:0,limit:0,upper_order:false,placed:0n});
  const phase=n=>'(i32.eq (global.get $revision) (i32.const '+n+'))';
  const when=(guard,body)=>'(if '+guard+' (then '+body+' (return)))';
  const match=(name,...args)=>requestEquals(wire[name].encodeRequest(args));
  const scan=(v,id,limit)=>'(i32.and '+phase(v)+' '+match('positions',none,id,limit)+')';
  const copy='(if (i32.gt_u (call $size) (i32.const 64)) (then unreachable))'+
    '(call $copy (i32.const 32768) (i32.const 0) (call $size))';
  const revision='(global $revision (mut i32) (i32.const 0))'+
    '(func (export "canister_update next_revision")'+
    ' (call $caller (i32.const 32768) (i32.const 0) (call $length))'+
    ' (if (i32.eqz (call $controller (i32.const 32768) (call $length))) (then unreachable))'+
    ' (if (i32.ge_u (global.get $revision) (i32.const 2)) (then unreachable))'+
    ' (global.set $revision (i32.add (global.get $revision) (i32.const 1))) (call $reply))';
  return compile(revision+
    query('metadata',when(phase(0),metadata(SOURCE))+when(phase(1),metadata(STAGED))+metadata(RESTART))+
    query('pool_terms',result('pool_terms',terms))+
    query('activity_status',result('activity_status',activity))+
    query('activity_record',result('activity_record',{some:fill}))+
    query('positions',copy+when(scan(1,LIVE,8),empty)+when(scan(2,0n,1),fresh)+
      when(scan(2,LIVE+1n,8),empty)+' unreachable')+
    query('position',copy+when('(i32.and '+phase(2)+' '+match('position',LIVE+1n)+')',detail)+' unreachable'),
    '(import "ic0" "msg_arg_data_size" (func $size (result i32)))'+
    '(import "ic0" "msg_arg_data_copy" (func $copy (param i32 i32 i32)))'+
    '(import "ic0" "msg_caller_size" (func $length (result i32)))'+
    '(import "ic0" "msg_caller_copy" (func $caller (param i32 i32 i32)))'+
    '(import "ic0" "is_controller" (func $controller (param i32 i32) (result i32)))');
}

const callOn=(ctx,image)=>(name,...args)=>ctx.call(image,name,...args);
const meta=async (read,pool)=>(await read('metadata',pool)).some;
const rows=async (read,pool,owner,revision,after=0n,limit=32)=>
  (await read('positions',pool,owner,revision,after,limit)).some;
const archived=async (read,pool)=>(await read('totals',pool)).some;

async function fullPageWalk(read,pool,owner,revision) {
  let after=0n,pages=0;
  while (after<LIVE) {
    const page=await rows(read,pool,owner,revision,after,255);
    assert.equal(page.length,Math.min(32,Number(LIVE-after)));
    for (const row of page) {
      const id=++after;
      assert.deepEqual({...row},{id,owner,lower:-60,upper:60,liquidity_low:id*1000n,
        liquidity_high:0n,principal0:id,principal1:id+1n,income0:revision-SOURCE,income1:0n,
        order:0n,state:0});
    }
    pages++;
  }
  assert.equal(pages,313);
  assert.deepEqual(await rows(read,pool,owner,revision,after),[]);
  assert.deepEqual(await rows(read,pool,owner,revision,(1n<<64n)-1n),[]);
  show('WALK',{pages,rows:after,revision});
}

async function poolOrder(read,pools) {
  const first=await read('pools',null,64);
  const last=await read('pools',{some:first.at(-1)},64);
  assert.equal(first.length,64);
  assert.equal(last.length,64);
  assert.deepEqual(await read('pools',{some:last.at(-1)},64),[]);
  const ordered=[...first,...last];
  const hex=ids=>ids.map(id=>Buffer.from(id).toString('hex')).sort();
  assert.equal(new Set(hex(ordered)).size,POOLS);
  assert.deepEqual(hex(ordered),hex(pools));
  return ordered;
}

async function ownerPages(read,ordered,owner,expected) {
  const a=(await read('owner_pools_page',owner,null,64)).some;
  const b=(await read('owner_pools_page',owner,a.next,64)).some;
  assert.deepEqual([a.owner,a.examined,a.next.some,b.owner,b.examined,b.next],
    [owner,64,ordered[63],owner,64,null]);
  assert.deepEqual([...a.pools,...b.pools],expected);
  assert.deepEqual(await read('get_user_pools',owner),expected);
}

async function checkPreferences(read,ordered) {
  await ownerPages(read,ordered,bytes(follower),ordered);
  for (let n=1;n<512;n++) {
    const owner=new Uint8Array(29).fill(0x51);
    owner[0]=n>>8; owner[1]=n&255; owner[28]=2;
    assert.deepEqual(await read('get_user_pools',owner),ordered);
  }
  show('PREFERENCES',{owners:512,keys:65_536});
}

async function checkBook(read,pools) {
  // A full catalog must preserve the earliest and latest fill, including
  // an already-acknowledged first record in the one-million-row pool.
  for (const [i,pool] of pools.entries()) {
    const cap=(await read('fill_capacity',pool)).some;
    const expected=i===0?SOURCE:PREFIX;
    assert.deepEqual([cap.count,cap.catalog_count,cap.catalog_limit,cap.remaining,
      cap.reserved_remaining,cap.shared_remaining],[expected,TOTAL,TOTAL,0n,0n,0n]);
    const t=await archived(read,pool);
    assert.deepEqual([t.count,t.observed_count,t.saved,t.input0,t.output1,t.fees0],
      [expected,SOURCE,i===0?1n:0n,[expected*7n,0n],[expected*5n,0n],[expected,0n]]);
    assert.equal((await read('activity',pool,0n,1))[0].sequence,1n);
    assert.equal((await read('activity',pool,expected-1n,1))[0].sequence,expected);
  }
  show('FILLS',{pools:pools.length,count:TOTAL});
}

async function checkPending(read,pools) {
  for (const pool of pools) {
    const info=await meta(read,pool);
    assert.deepEqual([info.positions,info.published.some,info.records,info.high_water,info.cursor,info.dirty],
      [LIVE,SOURCE,STAGED,STAGED,LIVE,true]);
    const last=await rows(read,pool,oldOwner,SOURCE,LIVE-1n);
    assert.deepEqual(last.map(row=>row.id),[LIVE]);
    assert.deepEqual(await rows(read,pool,newOwner,SOURCE),[]);
    assert.equal(await read('positions',pool,newOwner,STAGED,0n,1),null);
  }
}

async function seedPool(ctx,read,pool,n) {
  assert.equal(await read('register',pool,none),true);
  assert.equal(await read('ingest',pool,8),true);
  if (n===0) {
    for (const [method,...args] of [
      ['seed_catalog_positions',pool,oldOwner,false],
      ['seed_catalog_preferences',pool,bytes(follower)],
      ['populate_for_measurement',pool,9n],
    ]) {
      await assert.rejects(ctx.callAs(outsider,ctx.baseline,method,...args),/controller required/);
    }
    assert.equal((await archived(read,pool)).count,8n);
    assert.equal((await meta(read,pool)).cursor,0n);
    assert.deepEqual(await read('get_user_pools',bytes(follower)),[]);
  }
  const ceiling=n===0?SOURCE:PREFIX;
  for (let x=8n;x<ceiling;) {
    const end=x+8192n>ceiling?ceiling:x+8192n;
    x=await read('populate_for_measurement',pool,end);
    assert.equal(x,end);
  }
  if (n===0) assert.equal(await read('acknowledge',pool,1n),true);
  for (const staged of [false,true]) {
    if (staged) await advance(ctx,pool);
    for (const expected of [5000n,LIVE]) {
      assert.equal(await read('seed_catalog_positions',pool,staged?newOwner:oldOwner,staged),expected);
    }
  }
  assert.equal(await read('seed_catalog_preferences',pool,bytes(follower)),512n);
}

export async function seed(ctx) {
  const read=callOn(ctx,ctx.baseline);
  assert.equal(ctx.baseline.wasmSha256,process.env.PRESSURE14_FIXTURE);
  for (const helper of helpers) assert.ok(ctx.baseline.wire[helper]);
  const wire=await peerCodecs();
  const ledger=token();
  const common=await install(ctx,ledger);
  const pools=[];
  await measure(ctx,ctx.baseline,'empty');
  for (let i=0;i<POOLS;i++) {
    const a=await install(ctx,ledger);
    const pool=await install(ctx,poolModule(wire,a,common));
    pools.push(pool);
    await seedPool(ctx,read,pool,i);
    if (i===0 || (i+1)%16===0) {
      await measure(ctx,ctx.baseline,'seed',{pools:i+1,fills:SOURCE+BigInt(i)*PREFIX,
        visible:BigInt(i+1)*LIVE,staged:BigInt(i+1)*LIVE,preferences:(i+1)*512});
    }
  }
  const ordered=await poolOrder(read,pools);
  await ownerPages(read,ordered,oldOwner,ordered);
  await ownerPages(read,ordered,newOwner,[]);
  await checkPreferences(read,ordered);
  await checkBook(read,pools);
  await checkPending(read,pools);
  await fullPageWalk(read,pools[0],oldOwner,SOURCE);
  assert.equal(await ctx.callAs(outsider,ctx.baseline,'follow',pools[0],true),false);
  await measure(ctx,ctx.baseline,'before-keep');
  return {pools,ordered};
}

export async function verify(ctx) {
  const {current,state:{pools,ordered}}=ctx;
  assert.equal(current.wasmSha256,RELEASE);
  for (const helper of helpers) assert.equal(current.wire[helper],undefined);
  await measure(ctx,current,'restored');
  const read=callOn(ctx,current);
  const [terminal,restart]=pools;
  assert.deepEqual(await poolOrder(read,pools),ordered);
  await checkPending(read,pools);
  await fullPageWalk(read,terminal,oldOwner,SOURCE);
  await ownerPages(read,ordered,oldOwner,ordered);
  await ownerPages(read,ordered,newOwner,[]);
  await checkPreferences(read,ordered);
  await checkBook(read,pools);

  // The retained prefix cannot be evicted to make room for a different
  // owner or source. Existing edits and idempotent acknowledgements work.
  const follow=(who,show)=>ctx.callAs(who,current,'follow',terminal,show);
  assert.equal(await follow(outsider,true),false);
  assert.equal(await follow(follower,false),true);
  const exceptTerminal=ordered.filter(p=>!Buffer.from(p).equals(terminal));
  await ownerPages(read,ordered,bytes(follower),exceptTerminal);
  assert.equal(await follow(outsider,true),false);
  assert.equal(await follow(follower,true),true);
  assert.deepEqual(await read('get_user_pools',bytes(follower)),ordered);
  assert.equal(await read('acknowledge',terminal,1n),true);
  assert.equal(await read('acknowledge',terminal,3n),false);
  assert.equal(await read('ingest',terminal,8),true);
  const archiveBefore=await archived(read,restart);
  assert.equal(await read('ingest',restart,8),false);
  assert.deepEqual(await archived(read,restart),archiveBefore);

  await measure(ctx,current,'before-publish');
  assert.equal(await read('refresh',terminal,8),true);
  await measure(ctx,current,'after-publish');
  const end=await meta(read,terminal);
  assert.deepEqual([end.positions,end.published.some,end.cursor,end.dirty],[LIVE,STAGED,0n,false]);
  assert.equal(await read('positions',terminal,oldOwner,SOURCE,0n,1),null);
  assert.deepEqual(await rows(read,terminal,oldOwner,STAGED),[]);
  await fullPageWalk(read,terminal,newOwner,STAGED);
  await ownerPages(read,ordered,newOwner,[terminal]);
  await ownerPages(read,ordered,oldOwner,exceptTerminal);

  // The other source changes revision while 10k rows are staged. The first
  // read must restart at zero. The first published map stays available
  // until the final empty scan after the replacement ID.
  await advance(ctx,restart);
  await measure(ctx,current,'before-restart');
  assert.equal(await read('refresh',restart,1),true);
  await measure(ctx,current,'after-restart');
  const mid=await meta(read,restart);
  assert.deepEqual([mid.positions,mid.published.some,mid.records,mid.cursor,mid.dirty],
    [LIVE,SOURCE,RESTART,LIVE+1n,true]);
  await fullPageWalk(read,restart,oldOwner,SOURCE);
  assert.deepEqual(await rows(read,restart,restartOwner,SOURCE),[]);
  assert.equal(await read('positions',restart,newOwner,STAGED,0n,1),null);
  assert.equal(await read('refresh',restart,8),true);
  await measure(ctx,current,'after-replacement');
  const replacement=await meta(read,restart);
  assert.deepEqual([replacement.positions,replacement.published.some,replacement.cursor,replacement.dirty],
    [1n,RESTART,0n,false]);
  assert.equal(await read('positions',restart,oldOwner,SOURCE,0n,1),null);
  assert.deepEqual(await rows(read,restart,oldOwner,RESTART),[]);
  assert.deepEqual(await rows(read,restart,newOwner,RESTART),[]);
  assert.deepEqual((await rows(read,restart,restartOwner,RESTART)).map(p=>p.id),[LIVE+1n]);
  await ownerPages(read,ordered,restartOwner,[restart]);
  await ownerPages(read,ordered,oldOwner,exceptTerminal.filter(p=>!Buffer.from(p).equals(restart)));
  await checkPending(read,pools.slice(2));
  await checkBook(read,pools);
  await checkPreferences(read,ordered);
  await measure(ctx,current,'final');
  return 'The release retained 5,161,536 fills and 65,536 preferences, published 10,000 staged positions and restarted a second full snapshot without exposing mixed owners.';
}
