// Disposable PocketIC runs with real registry creation, ICRC ledgers and
// IC management history. Neither clients nor the registry can supply proofs.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from './rehearse.mjs';
import {bytes,client,digest} from './wallet.mjs';
import {complete,pause,populate,stage,verify as retained} from './rotation11.mjs';
import {prepare as earlier} from './rotation12.mjs';
export {args} from './wallet.mjs';

const priorRegistry='617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb';
const images={
  fresh:[process.env.RANGESWAP_C13,'b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711'],
  direct:[process.env.RANGESWAP_U1213,'f54b247e3f65cc3bc397fde618210c7deca53dd3026a3373a2fe6cdd970cfc8b'],
  single:[process.env.RANGESWAP_U111213,'4a1779503cf03930857eee7c171128f6e5e49939ab38a7a0a1c342fb1f02c365'],
  linked:[process.env.RANGESWAP_U10111213,'7894728e3c8208e535dec74aad1c47c222a78cb550297ce1b199c86aaf6c4393'],
  series:[process.env.RANGESWAP_U9111213,'cf9114e39707ad1cce04fc8f1f45169adb13d2a8e9085e6bc02309fbab036414'],
};

async function exact([dir,sha]) {
  assert.ok(dir,'Missing verified artifact directory for '+sha);
  const x=await loadPool(dir);
  assert.equal(digest(x.wasm),sha);
  assert.equal(x.wire.configure,undefined);
  return x;
}

async function origin(ctx,path) {
  if(path==='direct') {
    const next=await exact([process.env.RANGESWAP_C12,
      '14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a']);
    return {...await populate(ctx,next,1),firstImage:next,next};
  }
  const route={single:'direct',linked:'single',series:'linked'}[path];
  assert.ok(route);
  const state=await earlier(ctx,route,false);
  const {f,method,revision,next}=state;
  assert.equal(await f.govern(...method,revision),0);
  assert.deepEqual([...(await f.govern('pool_profile',f.creation)).some.hash],next.hash);
  assert.deepEqual([...(await f.govern('pool_by_creation',f.creation)).some.hash],next.hash);
  return state;
}

export async function prepare(ctx,path,keep,drift=false) {
  if(keep) assert.equal(ctx.baseline.wasmSha256,priorRegistry);
  const next=await exact(images[path]);
  const state=await origin(ctx,path);
  const {f,next:previous}=state;
  const {id,gov,govern,creation}=f;
  assert.equal(previous.wire.get_swap_record_state,undefined);
  const pin=(await govern('pool_by_creation',creation)).some;
  if(drift) {
    for(const controllers of [[gov,ctx.canisterId,ctx.sender],[gov,ctx.canisterId]]) {
      await ctx.pic.updateCanisterSettings({canisterId:id,sender:gov,controllers});
    }
  }
  const {method,revision}=await stage(ctx,state,previous,next);
  assert.equal(await govern('retire',creation),false);
  if(keep || drift) {
    assert.equal(await govern(...method,revision),4);
    assert.deepEqual((await govern('pool_by_creation',creation)).some,pin);
    assert.equal((await govern('metadata')).changes,revision);
  }
  if(keep) await pause(client(ctx.pic,ctx.canisterId,ctx.baseline.wire,ctx.sender));
  return {...state,path,method,pin,revision,previous,next,pool:bytes(id)};
}

// Exercise all seven J20 methods. The governance principal controls this
// pool. The creator, LP, operator and anonymous caller each lack that role.
async function exportPrefix({pic},state) {
  const {f:{id,gov,creation,found},next,path,count,first,ledgers}=state;
  const admin=client(pic,id,next.wire,gov);
  const read=(...args)=>admin('read_transactions',...args);
  const before=await admin('metadata');
  const oldCount=count+2;
  const historical=path!=='fresh';
  const cut=await admin('transaction_checkpoint');
  assert.equal(cut.height>0n,historical);
  assert.equal(cut.hash.length,32);
  assert.equal(cut.hash.some(v=>v!==0),historical);
  const start=await admin('get_swap_record_state');
  assert.deepEqual(start.pool,bytes(id));
  assert.equal(start.creation,creation);
  assert.deepEqual([start.ledger0,start.ledger1],ledgers.map(t=>bytes(t.id)));
  assert.deepEqual([start.legacy_end,start.legacy_total,start.completed,start.pending,start.acknowledged],
    [historical?oldCount:0,historical?oldCount:0,oldCount,oldCount,0]);
  const indexed=await admin('prepare_transaction_index',100);
  assert.deepEqual([indexed.scanned,indexed.visible,indexed.completed],[start.legacy_end,oldCount,oldCount]);
  const page=await read(null,null);
  assert.deepEqual(await admin('get_pending_sync_data',null),page);
  assert.deepEqual(await admin('transaction_archive',0,null),page);
  const prefix=page.rows;
  assert.equal(prefix.length,oldCount);
  for(const [i,row] of prefix.entries()) {
    assert.deepEqual([row.sequence,row.transaction,row.record.id],[i+1,i+1,BigInt(i+1)]);
    assert.deepEqual(row.record.owner,first.owner);
  }
  assert.equal(prefix[2].record.liquidity.some.op,1);
  assert.equal(prefix[2].record.liquidity.some.commit!==null,!historical);
  const operator=Principal.selfAuthenticating(new TextEncoder().encode('retained/pool/operator'));
  for(const caller of [Principal.fromUint8Array(found.creator),Principal.fromUint8Array(first.owner),
    operator,Principal.anonymous()]) {
    const guest=client(pic,id,next.wire,caller);
    await assert.rejects(guest('transaction_archive',0,null),/controller required/);
    await assert.rejects(guest('read_transactions',null,null),/controller required/);
    await assert.rejects(guest('delete_synced_data',bytes(id),creation,prefix),/controller required/);
  }
  const ack=(rows,origin=creation)=>admin('delete_synced_data',bytes(id),origin,rows);
  assert.equal(await ack(prefix,creation+1n),false);
  const bad={...prefix.at(-1),record:{...prefix.at(-1).record,id:0n}};
  assert.equal(await ack([prefix[0],bad]),false);
  assert.deepEqual(await read(null,null),page);
  // Retain a verified copy locally in this disposable test before ACK.
  assert.equal(await ack(prefix),true);
  assert.equal(await ack(prefix),true);
  assert.deepEqual((await read(null,null)).rows,[]);
  assert.deepEqual((await read({some:0},null)).rows,prefix);
  assert.equal((await admin('metadata')).records,before.records);
  return {admin,read,ack,prefix,oldCount,cut};
}

async function exportSuffix(state,sink) {
  const {path,previous,next}=state;
  const {admin,read,ack,prefix,oldCount,cut}=sink;
  const after=await read(null,null),newCount=oldCount+2;
  assert.deepEqual([after.state.pending,after.state.acknowledged,after.state.completed],[2,oldCount,newCount]);
  assert.deepEqual(after.rows.map(r=>r.sequence),[oldCount+1,newCount]);
  assert.deepEqual(after.rows.map(r=>r.record.liquidity.some.op),[1,4]);
  for(const row of after.rows) assert.ok(row.record.liquidity.some.commit);
  assert.deepEqual((await read({some:oldCount},null)).rows,after.rows);
  assert.equal(await ack(prefix),true);
  assert.deepEqual(await read(null,null),after);
  const archive=[...prefix,...after.rows];
  assert.deepEqual((await read({some:0},null)).rows,archive);
  assert.equal(await ack(after.rows),true);
  assert.deepEqual((await admin('transaction_archive',0,null)).rows,archive);
  const end=await admin('get_swap_record_state');
  assert.deepEqual([end.pending,end.acknowledged,end.completed],[0,newCount,newCount]);
  assert.deepEqual(await admin('transaction_checkpoint'),cut);
  console.log('Private transaction export survived registry activation and retirement.',
    path,digest(previous.wasm),digest(next.wasm),oldCount,newCount);
}

export async function verify(ctx) {
  const {state,pic,current,canisterId}=ctx;
  const {path,method,revision,f,pin,next}=state;
  const govern=client(pic,canisterId,current.wire,f.gov);
  assert.equal((await govern('metadata')).changes,revision);
  let stamp=revision;
  for(const [route,[,sha]] of Object.entries(images)) {
    if(route===path) continue;
    const hash=[...Buffer.from(sha,'hex')];
    assert.equal(await govern('approve_hash',hash),0);
    assert.equal(await govern(...method.slice(0,4),hash,++stamp),4);
    assert.deepEqual((await govern('pool_by_creation',f.creation)).some,pin);
    assert.equal((await govern('metadata')).changes,stamp);
  }
  assert.equal(await govern('approve_hash',next.hash),0);
  const sink=await exportPrefix(ctx,state);
  const result=await retained({...ctx,state:{...state,revision:stamp+1}});
  await exportSuffix(state,sink);
  return result;
}

export async function installed(ctx,path) {
  const state=await prepare(ctx,path,false);
  return verify({...ctx,state,current:ctx.baseline});
}

export async function fresh(ctx) {
  const next=await exact(images.fresh);
  const state={...await populate(ctx,next,1),path:'fresh',previous:next,next};
  const sink=await exportPrefix(ctx,state);
  const result=await complete(ctx.pic,state,next,next);
  await exportSuffix(state,sink);
  return result;
}

export async function drift(ctx) {
  const {previous,next}=await prepare(ctx,'series',false,true);
  console.log('Refused restored controllers before the fourth KEEP.',digest(previous.wasm),digest(next.wasm));
}
