// Local registered installation only. A successful collection is an
// internal pool credit. A ledger withdrawal needs separate evidence.
import {Assert} from 'node:assert';
import {readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {setup,claimRound,args as enable} from './fixture.mjs';
import {icpswapViews} from './icpswap.mjs';
import {capture} from './history.mjs';
import {createClaimReader} from './client.mjs';
import {bytes,digest} from '../registry/test/wallet.mjs';
import {loadPool} from '../registry/test/rehearse.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {deadline,intent,waitFor} from '../../test/rehearse.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const here=dirname(fileURLToPath(import.meta.url));
const c14=resolve(here,'../../target/candidate14');
const v6=resolve(here,'../registry-v6/target/exact/build');
const pins=JSON.parse(readFileSync(join(here,'pins.json')));
const mode=process.env.CLAIM_SCENE;
const out=resolve(process.env.CLAIM_OUT);
const fresh=['fresh','rollback'].includes(mode);
const cut={fresh:0,linked:0,keep:0,edge:256,gap:257,rollback:0}[mode];
assert.ok(Number.isInteger(cut) && out.startsWith(here+'/target/') && realpathSync(out)===out);

function checked(file,sha) {
  assert.equal(realpathSync(file),file);
  assert.equal(digest(readFileSync(file)),sha,file);
}

export function args(ctx) {
  pocket(ctx);
  checked(join(v6,'registry.manifest.json'),'151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a');
  checked(join(c14,'rangeswap.manifest.json'),'98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a');
  checked(resolve(here,'../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'),
    'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b');
  return enable(ctx);
}

const records=[];
const pair=r=>[r.amount0,r.amount1];
const ttl=rows=>rows.reduce(([a,b],r)=>[a+r.amount0,b+r.amount1],[0n,0n]);
const sequence=(rows)=>rows.map(({amount0,amount1,committed_at_ns},i)=>
  ({sequence:i+1,amount0,amount1,timestamp_ns:committed_at_ns}));
const json=({amount0,amount1,committed_at_ns})=>({amount0:String(amount0),amount1:String(amount1),
  timestamp:String(committed_at_ns/1000000000n)});
const safe=x=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?String(v):v,2)+'\n';

async function observe(stage,m,view) {
  const {reader,rounds,gap,offset}=m;
  const rows=rounds.slice(offset);
  const a=await reader.state(), p=await reader.page();
  const compat=icpswapViews({pool:bytes(m.id),creation:m.creation,ledger0:m.entry.ledger0,
    ledger1:m.entry.ledger1,wire:m.images.destination.wire,query:m.as(m.trigger,m.images.destination.wire)});
  assert.deepEqual(await compat.getTokenAmountState(),{ok:{token0Amount:view.meta.inventory0,
    token1Amount:view.meta.inventory1,swapFee0Repurchase:view.terms.protocol0,
    swapFee1Repurchase:view.terms.protocol1,swapFeeReceiver:m.receiver.toText()}});
  const first=await compat.getClaimLog();
  assert.deepEqual([first.lines,first.next,first.complete,first.unindexedRecords],
    [p.json,p.next,p.complete,gap]);
  if(first.next) {
    const more=await compat.getClaimLog({cursor:first.next});
    assert.deepEqual(more.lines.map(line=>JSON.parse(line)),rows.slice(16).map(json));
    assert.equal(more.next,null);
  }
  const prior=rounds[offset-1]?.committed_at_ns??0n;
  assert.deepEqual([a.receiver,a.inventory0,a.inventory1,a.protocol0,a.protocol1,a.last_collection_ns,
    a.high,a.unindexed_records,a.prior_last_ns],
    [bytes(m.receiver),view.meta.inventory0,view.meta.inventory1,view.terms.protocol0,view.terms.protocol1,
      rounds.at(-1)?.committed_at_ns??0n,rows.length,gap,prior]);
  assert.deepEqual([p.high,p.entries,p.complete,p.coverage,p.totals,p.json.map(line=>JSON.parse(line))],
    [rows.length,sequence(rows.slice(0,16)),!gap && rows.length<=16,gap?'legacy-gap':'indexed',
      ttl(rows.slice(0,16)),rows.slice(0,16).map(json)]);
  records.push({stage,high:p.high,inventory:[a.inventory0,a.inventory1],due:[a.protocol0,a.protocol1],
    firstPage:p.entries.length,complete:p.complete});
}

async function evidence(m,label,image) {
  const proof=await capture(m,image.wire,image.hash,join(out,label));
  assert.equal(proof.claims,m.rounds.length);
  m.cuts.push({label,...proof});
  return proof;
}

async function archive(m,wire) {
  const admin=m.as(m.gov,wire);
  return Promise.all([admin('metadata'),admin('pool_terms'),admin('transaction_checkpoint'),
    admin('transaction_archive',0,{some:100}), admin('get_pending_sync_data',{some:100}),
    ...[m.lp,m.trader,m.receiver].map(owner=>m.as(owner,wire)('balances'))]);
}

async function reserve(m) {
  const who=m.as(m.receiver), [token,right]=m.tokens;
  const before=await who('balances');
  const held=intent(1n,5,7n,{fee0:token.fee,fee1:right.fee,expires:await deadline(m.pic)});
  await token.admin.set_fee(token.fee+1n);
  let row;
  try {
    assert.equal(await who('submit',held),0);
    row=await waitFor(m.pic,who,held.id,v=>v.output.state===7);
  } finally { await token.admin.set_fee(token.fee); }
  assert.equal(row.output.gross,held.amount);
  assert.deepEqual(await who('balances'),{...before,high:1n,available0:before.available0-7n,reserved0:7n});
  assert.equal(await token.balance(m.receiver),0n);
  return async wire=>{
    const current=m.as(m.receiver,wire);
    assert.deepEqual(await current('operation',1n),row);
    assert.deepEqual(await who('operation',1n),row);
    assert.equal((await who('balances')).reserved0,7n);
    assert.equal(await m.as(m.trigger,wire)('return_refused',1n,1),false);
    assert.equal(await who('resume',1n),true);
    const paid=await waitFor(m.pic,current,1n);
    assert.deepEqual(await who('operation',1n),paid);
    assert.equal(paid.output.state,4);
    assert.equal(await current('verify_receipt',1n,1,paid.output.block.some),true);
    assert.equal(await who('resume',1n),false);
    assert.equal(await token.balance(m.receiver),7n-token.fee);
    assert.deepEqual(await who('balances'),{...before,high:1n,available0:before.available0-7n});
    return {gross:7n,fee:token.fee,net:7n-token.fee,block:paid.output.block.some};
  };
}

async function stop(m,target) {
  const {admin,pic}=m;
  const count=Number((await admin('metadata')).records);
  const changes=target===0?1:target-count;
  assert.ok(changes>=1 && changes<250);
  // Generate distinct committed policy events to hit either edge of
  // the retained-history bound without changing outstanding claims.
  for(let i=0;i<changes;i++)
    assert.equal(await admin('set_mode',1+(i%2)),true);
  await pic.tick(15);
  assert.equal((await admin('metadata')).records,BigInt(count+changes));
  const live=await archive(m,m.images.source.wire);
  const prior=await evidence(m,'before',m.images.source);
  const status=await admin('set_dispatch_paused',true);
  assert.deepEqual([status.paused,status.pending_timer_callbacks,status.pending_call_callbacks],[true,0,0n]);
  assert.equal(await m.as(m.trigger)('collect_protocol'),false);
  return {live,prior};
}

function replace(m,image) {
  return m.pic.upgradeCanister({canisterId:m.id,sender:m.gov,wasm:image.wasm,arg:image.arg,
    upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]}});
}

async function upgrade(m) {
  const {source,destination}=m.images;
  const resume=await reserve(m);
  const method=['record_pool_upgrade',m.creation,bytes(m.id),source.hash,destination.hash];
  assert.equal(await m.govern(...method,m.revision),4);
  const {live,prior}=await stop(m,cut);
  await replace(m,destination);
  assert.equal(await m.govern('pool_profile',m.creation),null);
  const admin=m.as(m.gov,destination.wire);
  assert.equal((await admin('get_swap_record_state')).paused,false);
  for(const image of [source,destination]) assert.deepEqual(await archive(m,image.wire),live);
  const restored=await evidence(m,'restored',destination);
  assert.deepEqual([restored.tip,restored.revision],[prior.tip,prior.revision]);
  // V6 cannot authenticate a newly prepared successor. Keep the existing
  // pool pin until the registered observation table also knows this edge.
  assert.equal(await m.govern(...method,m.revision),4);
  await registryKeep(m);
  if(m.original) assert.equal(await m.govern('record_pool_upgrade',m.creation,bytes(m.id),m.original.hash,destination.hash,m.revision),4);
  assert.equal(await m.govern(...method,m.revision),0);
  assert.equal(await m.govern(...method,m.revision),2);
  assert.deepEqual((await m.govern('pool_by_creation',m.creation)).some,{...m.entry,hash:destination.hash});
  assert.deepEqual([...(await m.govern('pool_profile',m.creation)).some.hash],destination.hash);
  assert.equal(await admin('set_mode',0),true);
  const before=await m.reader.state();
  const paid=await resume(destination.wire);
  assert.deepEqual(await m.reader.state(),before);
  await m.pic.tick(12);
  return paid;
}

// The recipient was bound and both discharges happened on a fresh C13.
// Preserve that account through the separately approved intermediate.
async function linked(ctx,destination) {
  const prior=resolve(here,'../../target/candidate13');
  const middle=resolve(here,'../../target/upgrade1314');
  checked(join(prior,'rangeswap.manifest.json'),'703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1');
  checked(join(middle,'rangeswap.manifest.json'),'7ea49e0c2b76cfed2071af6e40f0b7a09bb8a3026b20014fb143466a7ac2d78a');
  const original=await loadPool(prior),source=await loadPool(middle);
  const m=await setup(ctx,{source:original,destination:source});
  for(const sides of [[0,1],[0]]) await claimRound(m,{sides});
  assert.equal(await m.admin('set_mode',1),true);
  await m.pic.tick(15);
  const previous=await archive(m,original.wire);
  const status=await m.admin('set_dispatch_paused',true);
  assert.deepEqual([status.paused,status.pending_timer_callbacks,status.pending_call_callbacks],[true,0,0n]);
  await replace(m,source);
  // Let restore-time callbacks drain before the registry takes its two
  // management observations. Another pool turn invalidates the pair.
  await m.pic.advanceTime(1001);
  await m.pic.tick(15);
  assert.equal((await m.govern('metadata')).changes,m.revision);
  assert.deepEqual(await archive(m,source.wire),previous);
  assert.equal(await m.govern('record_pool_upgrade',m.creation,bytes(m.id),original.hash,source.hash,m.revision),0);
  m.entry={...m.entry,hash:source.hash};
  assert.deepEqual((await m.govern('pool_by_creation',m.creation)).some,m.entry);
  assert.equal(await m.govern('approve_hash',destination.hash),0);
  assert.equal((await m.govern('metadata')).changes,m.revision+2);
  assert.equal(await m.admin('set_mode',0),true);
  return Object.assign(m,{images:{source,destination},revision:m.revision+2,original});
}

async function registryKeep(m) {
  const {ctx,pic,registry:canisterId,creation,govern}=m;
  const dir=resolve(here,'registry/target/exact/build');
  const pin=JSON.parse(readFileSync(join(here,'registry.json')));
  checked(join(dir,'registry.manifest.json'),pin.manifest);
  const wasm=readFileSync(join(dir,'registry.wasm'));
  assert.equal(digest(wasm),pin.wasm);
  const snapshot=()=>Promise.all([govern('pool_by_creation',creation),govern('metadata')]);
  const before=await snapshot();
  assert.deepEqual(before[0].some,m.entry);
  const sender=ctx.sender;
  await pic.tick(12);
  const method=ctx.baseline.wire.set_dispatch_paused;
  const status=method.decodeResponse(await pic.updateCall({canisterId,sender,method:method.methodName,
    arg:method.encodeRequest([true])}));
  assert.deepEqual([status.paused,status.pending_timer_callbacks,status.pending_call_callbacks],[true,0,0n]);
  await pic.upgradeCanister({canisterId,sender,wasm,arg:ctx.baseline.constructor.encode([null]),
    upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]}});
  const now=await pocket({pic,sender}).status(canisterId.toText());
  assert.equal(now.digest,pin.wasm);
  assert.deepEqual(await snapshot(),before);
  m.registryKept=true;
}

async function rollback(m,old) {
  const prior=await m.reader.page();
  assert.equal(prior.entries.length,2);
  const {live}=await stop(m,0);
  await assert.rejects(replace(m,old),/contract|unsupported|admission|root|incompatible/i);
  assert.equal((await m.admin('get_swap_record_state')).paused,true);
  assert.deepEqual(await m.reader.page(),prior);
  assert.equal((await m.admin('set_dispatch_paused',false)).paused,false);
  assert.deepEqual(await archive(m,old.wire),live);
  assert.equal(await m.admin('set_mode',0),true);
  m.rollback=true;
}

async function reopen(m) {
  const {destination:image}=m.images;
  const {wire}=image, admin=m.as(m.gov,wire);
  assert.equal(await admin('set_mode',1),true);
  await m.pic.tick(15);
  const a=await evidence(m,'closing',image);
  const snapshot=async()=>[await m.reader.state(),await m.reader.page(),await archive(m,wire)];
  const saved=await snapshot();
  const status=await admin('set_dispatch_paused',true);
  assert.deepEqual([status.paused,status.pending_timer_callbacks,status.pending_call_callbacks],[true,0,0n]);
  await replace(m,image);
  assert.deepEqual(await snapshot(),saved);
  const b=await evidence(m,'reopened',image);
  assert.deepEqual([b.tip,b.revision],[a.tip,a.revision]);
  assert.equal((await admin('get_swap_record_state')).paused,false);
  assert.equal(await admin('set_mode',0),true);
}

async function checkPages(m,limit,extra) {
  const n=m.rounds.length-m.offset;
  const rows=m.rounds.slice(m.offset);
  const page=await m.reader.page({limit});
  assert.equal(page.high,n);
  const entries=[...page.entries];
  if(extra) await extra();
  let end=page,calls=1;
  while(end.next) {
    end=await m.reader.page({cursor:end.next,limit});
    assert.equal(end.high,n);
    entries.push(...end.entries);
    assert.ok(++calls<=n);
  }
  assert.deepEqual([entries,end.totals,end.complete],[sequence(rows),ttl(rows),!m.gap]);
  assert.equal(calls,Math.max(1,Math.ceil(n/limit)));
  m.pages.push({limit,calls,high:n,newHigh:m.rounds.length-m.offset});
}

async function rejects(m) {
  const {wire}=m.images.destination;
  const read=m.as(Principal.anonymous(),wire);
  await assert.rejects(read('history_page',0n,1),/controller required/);
  await assert.rejects(read('debug_log',null,null,1),/controller required/);
  const before=await m.reader.state();
  const first=(await read('claim_log',null,1)).ok;
  assert.ok(first.high>=2);
  const c=first.next.some;
  const denied=async(cursor,limit,tag='InvalidPage')=>{
    assert.deepEqual(await read('claim_log',cursor,limit),{err:{tag,value:null}});
  };
  for (const limit of [0,17,255]) await denied(null,limit);
  for(const delta of [{after:0},{after:c.high},{high:c.high+1}]) await denied({some:{...c,...delta}},1);
  for(const delta of [{pool:bytes(m.trader)},{creation:c.creation+1n},{unindexed_records:c.unindexed_records+1n}])
    await denied({some:{...c,...delta}},1,'WrongPool');
  assert.deepEqual(await m.reader.state(),before);
}

export async function seed(ctx) {
  pocket(ctx);
  const target=resolve(here,'target/exact',fresh?'fresh':'build');
  checked(join(target,'rangeswap.manifest.json'),fresh?pins.fresh:pins.keep);
  const old=await loadPool(c14), destination=await loadPool(target);
  assert.equal(digest(destination.wasm),pins.wasm);
  const {wire}=destination;
  const source=fresh?destination:old;
  const m=mode==='linked'?await linked(ctx,destination):await setup(ctx,{source,destination});
  const read=m.as(Principal.anonymous(),wire);
  Object.assign(m,{ctx,cuts:[],pages:[],offset:mode==='gap'?2:0,gap:mode==='gap'?257n:0n,
    reader:createClaimReader({pool:bytes(m.id),creation:m.creation,ledger0:m.entry.ledger0,
      ledger1:m.entry.ledger1,wire,query:read})});
  if(fresh) {
    const p=await m.reader.page();
    assert.deepEqual([p.entries,p.high,p.complete,p.next],[[],0,true,null]);
    assert.equal((await m.reader.state()).last_collection_ns,0n);
  }
  if(!m.original) for(const sides of [[0,1],[0]]) await claimRound(m,{sides,observe:fresh?observe:undefined});
  let paid;
  if(!fresh) paid=await upgrade(m);
  if(mode==='rollback') await rollback(m,old);
  const start=await m.reader.page();
  assert.deepEqual([start.entries,start.totals,start.complete,start.unindexed_records],
    [sequence(m.rounds.slice(m.offset)),ttl(m.rounds.slice(m.offset)),!m.gap,m.gap]);
  await claimRound(m,{sides:[1],wire,observe});
  if(mode==='gap') await claimRound(m,{sides:[0,1],wire,observe});
  const desired=mode==='fresh'?17:3;
  while(m.rounds.length<desired) await claimRound(m,{sides:[0,1],wire,observe});
  await checkPages(m,mode==='fresh'?16:1,async()=>{
    if(mode==='fresh'||mode==='gap') await reopen(m);
    await claimRound(m,{wire,retire:true,observe});
  });
  await rejects(m);
  for(const limit of [1,2,7,16]) await checkPages(m,limit);
  const last=await m.reader.state();
  const first=(await read('claim_log',null,16)).ok;
  for(const row of first.entries)
    assert.deepEqual(Object.keys(row).sort(),['amount0','amount1','sequence','timestamp_ns']);
  const size=wire.claim_log.encodeResponse({ok:first}).length;
  assert.ok(size<1024);
  const actual=await evidence(m,'after',destination);
  assert.equal(actual.revision,Number((await m.admin('metadata')).records));
  const result={mode,creation:m.creation,intermediate:m.original?digest(m.original.wasm):null,source:digest(source.wasm),candidate:pins.wasm,
    restoredRegistry:m.registryKept??false,rejectedDowngrade:m.rollback??false,paid:paid??null,
    unindexed_records:last.unindexed_records,prior_last_ns:last.prior_last_ns,
    rows:m.rounds.map(({index,committed_at_ns,...row})=>({index,committed_at_ns,amounts:pair(row)})),
    totals:ttl(m.rounds),visible:ttl(m.rounds.slice(m.offset)),high:last.high,bytes:size,
    cuts:m.cuts,scans:m.pages,observations:records};
  writeFileSync(join(out,'claims.json'),safe(result),{flag:'wx',mode:0o600});
  return 'Verified '+mode+' protocol history, '+m.rounds.length+' credits, '+last.high+' visible, '+actual.revision+' certified actions.';
}
