// Local management rehearsal. Use the actual registered pool, fee ledgers
// and generated clients across one or two consecutive KEEP upgrades.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {active,loadPool} from './rehearse.mjs';
import {bytes,client,digest} from './wallet.mjs';
export {args} from './wallet.mjs';

const H={
  guarded10:'2257de52b3385595f930ad2695b177d18b7c224b3963c372b5a099e4696c01e1',
  candidate9:'b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b',
  candidate10:'562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1',
  upgrade910:'c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588',
  candidate11:'688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0',
  upgrade1011:'9251ec425260a47f4aee34946e59c9f24f9b3df5e9fefdd0d2cd2e9525f5e1fd',
  upgrade911:'020c8a347d0551c04c840f77039cd00b4f2064a0798f37c6f9f84aaf300f5ba5',
};
const operator=Principal.selfAuthenticating(new TextEncoder().encode('retained/pool/operator'));
const lp=Principal.selfAuthenticating(new TextEncoder().encode('retained/owner/indexed'));
const nobody=bytes(Principal.anonymous());
const account=owner=>({owner,subaccount:[]});
const hash=name=>[...Buffer.from(H[name],'hex')];

async function exact(name) {
  const paths={candidate9:process.env.RANGESWAP_POOL_DIR,candidate10:process.env.RANGESWAP_POOL_FRESH_DIR,
    upgrade910:process.env.RANGESWAP_POOL_SUCCESSOR_DIR,candidate11:process.env.RANGESWAP_C11,
    upgrade1011:process.env.RANGESWAP_U1011,upgrade911:process.env.RANGESWAP_U911};
  assert.ok(paths[name],'Missing verified image path for '+name);
  const image=await loadPool(paths[name]);
  assert.equal(digest(image.wasm),H[name]);
  assert.equal(image.wire.configure,undefined);
  return image;
}

async function pause(admin) {
  const status=await admin('set_dispatch_paused',true);
  assert.equal(status.paused,true);
  assert.equal(status.pending_timer_callbacks,0);
  assert.equal(status.pending_call_callbacks,0n);
}

async function settled(pic,user,id) {
  for(let i=0;i<80;i++) {
    const row=await user('operation',id);
    if(row.id===id && row.settled) return row;
    await pic.tick(2);
  }
  assert.fail('unsettled LP operation '+id);
}

const mint=(fees,id)=>({...fees,id,op:1,position:0n,lower:-60,upper:60,desired0:3000n,desired1:3000n,
  liquidity:[],minimum0:0n,minimum1:0n,other:nobody,limit:0,order:0n,subaccount:[]});

async function observation(f,id,op,value,subject=nobody) {
  const {govern,creation}=f;
  const stamp=(await govern('metadata')).changes;
  const profile=(await govern('pool_profile',creation)).some;
  const args=[id,stamp,op,value,subject,[creation],[profile.version]];
  assert.equal(await govern('execute_batch',...args),0);
  const evidence=(await govern('batch_observation',id,0)).some;
  assert.ok(evidence.floor>0n);
  assert.equal(evidence.observed.some,evidence.floor);
  assert.deepEqual([...(await govern('batch_status',id)).some.states],[3]);
  return evidence;
}

async function populate(ctx,image,count) {
  const {pic}=ctx;
  const f=await active(ctx,image);
  const {id,gov,bank,token}=f;
  const ledgers=[bank,token].sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  const admin=client(pic,id,image.wire,gov);
  const user=client(pic,id,image.wire,lp);
  await pic.tick(10);
  assert.equal(await admin('set_mode',0),true);
  const expires=(BigInt(Math.floor(await pic.getTime()))+900000n)*1000000n;
  const fees={fee0:ledgers[0].fee,fee1:ledgers[1].fee,expires};
  const amount=3000n*BigInt(count+1);
  for(const [index,t] of ledgers.entries()) {
    await t.mint(lp,amount+2n*t.fee);
    const approval=await t.as(lp).icrc2_approve({spender:account(id),amount:amount+t.fee,
      expected_allowance:[0n],expires_at:[],from_subaccount:[],memo:[],fee:[t.fee],created_at_time:[]});
    assert.ok('Ok' in approval);
    const op=BigInt(index+1);
    assert.equal(await user('submit',{...fees,id:op,route:4,amount,zero_for_one:index===0,
      minimum:0n,partial:false,subaccount:[]}),0);
    assert.equal((await settled(pic,user,op)).funding.state,4);
    assert.equal(await t.balance(lp),0n);
    assert.equal(await t.balance(id),amount);
  }
  for(let i=0;i<count;i++) assert.equal(await user('liquidity',mint(fees,BigInt(i+3))),0);
  if(count===64) assert.equal(await user('liquidity',mint(fees,67n)),4);
  const first=await user('position',1n);
  assert.deepEqual(first.owner,bytes(lp));
  assert.deepEqual([first.principal0,first.principal1],[2999n,2999n]);
  await pic.tick(16);
  const permission=await observation(f,1n,1,3,bytes(operator));
  const freeze=await observation(f,2n,2,2);
  const frozen=await user('metadata');
  assert.equal(frozen.mode,2);
  return {f,fees,ledgers,count,first,permission,freeze,
    receipt:await user('liquidity_receipt',3n),funding:await user('operation',1n),
    last:await user('position',BigInt(count))};
}

async function retained(pic,state,image) {
  const {f,first,last,count,receipt,funding}=state;
  const user=client(pic,f.id,image.wire,lp);
  assert.deepEqual(await user('position',1n),first);
  assert.deepEqual(await user('position',BigInt(count)),last);
  assert.deepEqual(await user('liquidity_receipt',3n),receipt);
  assert.deepEqual(await user('operation',1n),funding);
  const page=await user('positions',bytes(lp),0n,32);
  assert.deepEqual(page,Array.from({length:Math.min(count,32)},(_,i)=>BigInt(i+1)));
  const admin=client(pic,f.id,image.wire,operator);
  assert.equal((await admin('pool_terms')).role,3);
  assert.equal(await admin('set_operator_mode',1),false);
  assert.equal((await admin('metadata')).mode,2);
}

async function stage(ctx,state,previous,next) {
  const {pic}=ctx;
  const {creation,id,gov,govern}=state.f;
  const method=['record_pool_upgrade',creation,bytes(id),previous.hash,next.hash];
  assert.equal(await govern('approve_hash',next.hash),0);
  const revision=(await govern('metadata')).changes;
  assert.equal(await govern(...method,revision),4);
  await pic.tick(15);
  await pause(client(pic,id,previous.wire,gov));
  await pic.upgradeCanister({canisterId:id,sender:gov,wasm:next.wasm,arg:next.arg,
    upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]}});
  await retained(pic,state,previous);
  await retained(pic,state,next);
  assert.equal(await govern('pool_profile',creation),null);
  return {method,revision};
}

export async function prepare(ctx,path,keep) {
  if(keep) assert.equal(ctx.baseline.wasmSha256,H.guarded10);
  const first=await exact(path==='linked'?'candidate9':path==='direct'?'upgrade910':'candidate10');
  const previous=path==='linked'?await exact('upgrade910'):first;
  const next=await exact(path==='single'?'upgrade1011':'upgrade911');
  const state=await populate(ctx,first,64);
  const {f}=state;
  const {govern,creation,id}=f;
  if(path==='linked') {
    const transition=await stage(ctx,state,first,previous);
    assert.equal(await govern(...transition.method,transition.revision),0);
    assert.deepEqual([...(await govern('pool_profile',creation)).some.hash],previous.hash);
  }
  const pin=(await govern('pool_by_creation',creation)).some;
  const {method,revision}=await stage(ctx,state,previous,next);
  assert.equal(await govern('retire',creation),false);
  if(keep) {
    assert.equal(await govern(...method,revision),4);
    assert.deepEqual((await govern('pool_by_creation',creation)).some,pin);
    await pause(client(ctx.pic,ctx.canisterId,ctx.baseline.wire,ctx.sender));
  }
  return {...state,path,method,pin,revision,firstImage:first,previous,next,pool:bytes(id)};
}

export async function seed(ctx) {
  return prepare(ctx,'single',true);
}

export async function verify({state,pic,baseline,current,canisterId}) {
  const {f,permission,freeze,pin,method,revision,path,firstImage,previous,next}=state;
  const {id,gov,creation}=f;
  const govern=client(pic,canisterId,current.wire,gov);
  for(const image of [baseline,current]) {
    const caller=client(pic,canisterId,image.wire,gov);
    assert.deepEqual((await caller('pool_by_creation',creation)).some,pin);
    assert.deepEqual((await caller('batch_observation',1n,0)).some,permission);
    assert.deepEqual((await caller('batch_observation',2n,0)).some,freeze);
    assert.equal((await caller('metadata')).changes,revision);
    const guest=client(pic,canisterId,image.wire,lp);
    assert.equal(await guest(...method,revision),3);
  }
  assert.equal(await govern(...method,revision-1),2);
  for(const dest of ['candidate11',path==='single'?'upgrade911':'upgrade1011']) {
    assert.equal(await govern('approve_hash',hash(dest)),0);
    const stamp=(await govern('metadata')).changes;
    assert.equal(await govern(...method.slice(0,4),hash(dest),stamp),H[dest]===digest(previous.wasm)?1:4);
    assert.deepEqual((await govern('pool_by_creation',creation)).some,pin);
  }
  assert.equal(await govern('approve_hash',next.hash),0);
  const stamp=revision+3;
  assert.equal(await govern(...method,stamp),0);
  assert.equal(await f.govern(...method,stamp),2);
  assert.equal(await govern(...method,stamp+1),2);
  const changed=(await govern('pool_by_creation',creation)).some;
  assert.deepEqual({...changed,hash:pin.hash},{...pin});
  assert.deepEqual([...changed.hash],next.hash);
  assert.deepEqual([...(await govern('pool_profile',creation)).some.hash],next.hash);
  for(const image of [firstImage,previous,next]) await retained(pic,state,image);
  return complete(pic,{...state,f:{...f,govern}},next,previous);
}

async function complete(pic,state,next,previous) {
  const {f,ledgers,fees,first,count}=state;
  const {govern,creation,id}=f;
  await observation(f,3n,2,0);
  await observation(f,4n,3,0);
  await observation(f,5n,1,0,bytes(operator));
  const user=client(pic,id,next.wire,lp), old=client(pic,id,previous.wire,lp);
  assert.equal((await user('liquidity_capacity')).positions,count);
  const request=mint(fees,BigInt(count+3));
  assert.equal(await old('liquidity',request),0);
  assert.equal(await user('liquidity',request),0);
  const last=BigInt(count+1);
  assert.deepEqual(await user('positions',bytes(lp),last-1n,32),[last]);
  assert.equal((await user('liquidity_capacity')).positions,count+1);
  assert.equal(await govern('retire',creation),true);
  const close={...mint(fees,request.id+1n),op:4,position:1n,liquidity:first.liquidity,
    lower:0,upper:0,desired0:0n,desired1:0n,minimum0:first.principal0,minimum1:first.principal1};
  assert.equal(await user('liquidity',close),0);
  await settled(pic,user,close.id);
  assert.equal(await old('liquidity',close),0);
  assert.equal((await old('position',1n)).id,0n);
  assert.equal((await user('liquidity_capacity')).positions,count);
  for(const [i,t] of ledgers.entries()) {
    assert.equal(await t.balance(lp),first['principal'+i]-t.fee);
    assert.equal(await t.balance(id),3000n*last-first['principal'+i]);
  }
  console.log('Verified registered LP, history, activation, growth and retired exit.',
    state.path,digest(previous.wasm),digest(next.wasm),count,count+1);
  return 'Retained the creator and original LP across KEEP, recorded one successor, grew the owner index and paid the old exit once after retirement.';
}

export async function fresh(ctx) {
  const image=await exact('candidate11');
  const state=await populate(ctx,image,1);
  return complete(ctx.pic,{...state,path:'fresh'},image,image);
}

export async function installed(ctx,path) {
  const state=await prepare(ctx,path,false);
  return verify({...ctx,state,current:ctx.baseline});
}

export async function drift(ctx) {
  const state=await prepare(ctx,'linked',false);
  const {f,method,revision,pin}=state;
  const {id,gov,govern,creation}=f;
  for(const controllers of [[gov,ctx.canisterId,ctx.sender],[gov,ctx.canisterId]]) {
    await ctx.pic.updateCanisterSettings({canisterId:id,sender:gov,controllers});
    assert.equal(await govern(...method,revision),4);
    assert.deepEqual((await govern('pool_by_creation',creation)).some,pin);
  }
  console.log('Controller drift refused despite restoration on second KEEP.',H.upgrade910,H.upgrade911);
}

// Reuse the same funded LP, history and payout assertions for later releases.
export {complete,exact,pause,populate,stage};
