// Standalone J1/J12 installed scenario. The registry and 128 real pool canisters
// are public authorities. The retained catalog is a deliberately bounded hint.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory,init} from '../../../peers/ledger/idl.mjs';
import {alice,bob,deadline,install,intent,waitFor} from '../../../test/rehearse.mjs';
import {active,loadPool} from '../../../services/registry/test/rehearse.mjs';
import {bytes,client,digest} from '../../../services/registry/test/wallet.mjs';
import {image} from '../../../services/index/test/rehearse.mjs';
import {createDiscovery} from '../../../services/index/discovery.mjs';
export {args} from '../../../test/chunked.mjs';

const POOL='b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711';
const REGISTRY='c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4';
const CATALOG='ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2';
const LEDGER='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const ordinals=[1,64,65,128];
const anon=Principal.anonymous();
const owner=bytes(alice), other=bytes(bob);
const principal=id=>Principal.fromUint8Array(id);
const text=id=>principal(id).toText();
const hex=b=>Buffer.from(b).toString('hex');
const sortIds=ids=>ids.map(text).sort();
const account=owner=>({owner,subaccount:[]});

async function checkedImages(ctx) {
  assert.equal(ctx.baseline.wasmSha256,CATALOG);
  const {RANGESWAP_POOL_DIR:poolDir,RANGESWAP_REGISTRY_DIR:registryDir}=process.env;
  const manifest=(dir,name)=>readFile(join(dir,name+'.manifest.json'));
  assert.equal(digest(await manifest(poolDir,'rangeswap')),
    '703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1');
  assert.equal(digest(await manifest(registryDir,'registry')),
    '3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915');
  const ledger=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.equal(digest(ledger),LEDGER);
  const registry=await image('registry',registryDir);
  const build=await loadPool();
  assert.deepEqual([digest(registry.wasm),digest(build.wasm),build.wire.configure],[REGISTRY,POOL,undefined]);
  return {ledger,registry,build};
}

// J19's 128-activation market. Use all 128 distinct ledger IDs, then create
// a second tier on the first pair. Every listing is paid and registry-managed.
async function prepare(ctx) {
  const {ledger,registry,build}=await checkedImages(ctx);
  const {pic,sender,canisterId,baseline}=ctx;
  const registryId=await install(ctx,registry.wasm,registry.constructor.encode([null]));
  const f=await active({...ctx,baseline:registry,canisterId:registryId},build);
  const {gov,govern,bank,token}=f;
  const roles=[sender,gov,alice,bob,anon,registryId,canisterId];
  assert.equal(new Set(roles.map(p=>p.toText())).size,roles.length);
  const user=client(pic,registryId,registry.wire,sender);
  const watch=client(pic,registryId,registry.wire,anon);
  const list=client(pic,canisterId,baseline.wire,anon);
  const catalog=(...args)=>ctx.call(baseline,...args);
  await bank.mint(sender,385n);
  await bank.approve(sender,383n);
  assert.equal((await user('move_funds',1n,2,381n,2n,await deadline(pic))).state,2);
  const pools=[{id:f.id,creation:f.creation,asset:token.id,tier:3000}];
  let nonce=2n;
  for(let n=2;n<=128;n++) {
    const asset=n===128?token.id:await install(ctx,ledger,IDL.encode(init({IDL}),[3n]));
    const tier=n===128?500:3000;
    if(n!==128) assert.equal(await govern('set_token',bytes(asset),3n,true),0);
    const id=await install(ctx,build.wasm,build.arg);
    assert.equal(await client(pic,id,build.wire,sender)('authorize_registry',bytes(registryId)),true);
    await pic.updateCanisterSettings({canisterId:id,sender,controllers:[gov,registryId]});
    assert.equal(await govern('queue_pool',bytes(id)),0);
    const expires=await deadline(pic);
    const pass=await user('issue',nonce++,bytes(bank.id),bytes(asset),tier,3n,expires);
    assert.equal(pass.state,4);
    const result=await user('create_pool',nonce++,pass.ticket,[0n,1n<<32n,0n],expires);
    assert.equal(result.state,2);
    assert.ok(result.creation>pools.at(-1).creation);
    pools.push({id,creation:result.creation,asset,tier});
  }
  assert.equal((await govern('revenue')).some.earned,384n);
  const entries=[];
  for(let page=0;page<=4;page++) {
    const rows=await watch('pools',3,entries.at(-1)?.creation??0n,32);
    assert.equal(rows.length,page<4?32:0);
    entries.push(...rows);
  }
  assert.equal(new Set(entries.flatMap(e=>[hex(e.ledger0),hex(e.ledger1)])).size,128);
  assert.equal(new Set(entries.map(e=>hex(e.id))).size,128);
  for(const [i,row] of entries.entries()) {
    const given=pools[i];
    assert.deepEqual([row.id,row.creation,row.phase,row.tier,hex(row.hash)],
      [bytes(given.id),given.creation,3,given.tier,POOL]);
    assert.deepEqual(sortIds([row.ledger0,row.ledger1]),[bank.id.toText(),given.asset.toText()].sort());
    assert.notEqual(text(row.creator),alice.toText());
    if(i<64 || i===64 || i===127) assert.equal(await catalog('register',row.id,bytes(registryId)),i<64);
  }
  assert.deepEqual(sortIds(await list('pools',null,64)),sortIds(entries.slice(0,64).map(e=>e.id)));
  const targets=ordinals.map(i=>entries[i-1]);
  const holdings=[];
  for(const [i,row] of targets.entries()) {
    const id=principal(row.id);
    assert.equal(await client(pic,id,build.wire,gov)('set_mode',0),true);
    holdings.push(await openPosition(ctx,build.wire,row));
    if(i<2) assert.equal(await catalog('refresh',row.id,8),true);
    else assert.equal(await list('metadata',row.id),null);
  }
  const visible=sortIds(targets.slice(0,2).map(e=>e.id));
  assert.deepEqual(sortIds(await list('get_user_pools',owner)),visible);
  assert.deepEqual(await list('get_user_pools',other),[]);
  console.log('J12_MARKET',JSON.stringify({pool:POOL,registry:REGISTRY,catalog:CATALOG,ledger:LEDGER,
    active:entries.length,registered:64,ledgerIds:128,ordinals,creations:targets.map(e=>String(e.creation))}));
  return {entries,targets,holdings,watch,govern,list,visible,registryId,registryWire:registry.wire,poolWire:build.wire};
}

async function openPosition({pic,sender},wire,row) {
  const id=principal(row.id);
  const desk=client(pic,id,wire,alice);
  const {fee0,fee1}=await desk('metadata');
  const expires=await deadline(pic);
  const assets=[];
  for(const [i,raw] of [row.ledger0,row.ledger1].entries()) {
    const ledger=principal(raw);
    const as=who=>{const actor=pic.createActor(idlFactory,ledger); actor.setPrincipal(who); return actor;};
    const wallet=as(alice);
    const balance=who=>wallet.icrc1_balance_of(account(who));
    const fee=await wallet.icrc1_fee();
    assert.equal(fee,i===0?fee0:fee1);
    const before=await balance(alice);
    await as(sender).mint(account(alice),3000n+fee*2n);
    const approved=await wallet.icrc2_approve({spender:account(id),amount:3000n+fee,fee:[fee],
      expected_allowance:[0n],expires_at:[],from_subaccount:[],memo:[],created_at_time:[]});
    assert.ok('Ok' in approved);
    const request=intent(i+1,4,3000n,{zero_for_one:i===0,expires,fee0,fee1});
    assert.equal(await desk('submit',request),0);
    const receipt=await waitFor(pic,desk,request.id);
    assert.deepEqual([receipt.decision,receipt.funding.state],[5,4]);
    assert.equal(await balance(alice),before);
    assert.equal(await balance(id),3000n);
    assets.push({balance,fee,before});
  }
  const mint={id:3n,op:1,position:0n,lower:-60,upper:60,desired0:3000n,desired1:3000n,
    liquidity:[],minimum0:0n,minimum1:0n,other:bytes(anon),limit:0,order:0n,fee0,fee1,expires,subaccount:[]};
  assert.equal(await desk('liquidity',mint),0);
  await waitFor(pic,desk,3n);
  const position=await desk('position',1n);
  assert.deepEqual([position.owner,position.id],[owner,1n]);
  assert.ok(position.liquidity.some(v=>v>0n));
  return {desk,id,mint,assets,position};
}

// The public reader receives only generated query bindings and an anonymous
// query transport. Every target must be an installed peer of this fixture.
function publicView(ctx,f) {
  const {registryId,registryWire,poolWire,entries}=f;
  const principals=new Set(entries.map(e=>text(e.id)));
  const settings={registry:bytes(registryId),registryWire,poolWire,
    catalog:bytes(ctx.canisterId),catalogWire:ctx.baseline.wire,
    async query(peer,name,arg) {
      const id=principal(peer);
      const key=id.toText();
      const wire=key===registryId.toText()?registryWire:key===ctx.canisterId.toText()?ctx.baseline.wire:
        principals.has(key)?poolWire:null;
      assert.equal(wire?.[name]?.mode,'query','unexpected method or peer '+name);
      return ctx.pic.queryCall({sender:anon,canisterId:id,method:name,arg});
    }};
  return {settings,reader:createDiscovery(settings)};
}

async function scan(reader,phase,expected,want) {
  let cursor=null,examined=0,empty=0,pages=0;
  const rows=[];
  do {
    const page=await reader.ownerPools(owner,{phase,limit:4,cursor});
    assert.equal(page.examined,Math.min(4,expected.length-examined));
    examined+=page.examined;
    rows.push(...page.rows);
    cursor=page.next;
    if (!page.rows.length && cursor) empty++;
    if (cursor) {
      assert.equal(cursor.after,expected[examined-1].creation);
      assert.ok(examined<expected.length);
    }
    pages++;
  } while (cursor);
  assert.equal(examined,expected.length);
  assert.equal(pages,Math.max(1,Math.ceil(expected.length/4)));
  assert.deepEqual(rows.map(r=>[r.entry.id,r.entry.creation,r.first,r.phase,r.recovery]),
    want.map(e=>[e.id,e.creation,1n,phase,phase!=='active']));
  return {pages,examined,empty,found:rows.length};
}

async function confirm(reader,f,index,retired) {
  const row=f.targets[index];
  const byId={creation:row.creation};
  const reverse={a:row.ledger1,b:row.ledger0,tier:row.tier};
  const shown=await reader.holdings(byId,owner);
  const pair=await reader.lookup(reverse);
  for(const view of [shown,pair]) {
    assert.deepEqual([view.entry.id,view.entry.creation,view.entry.tier],[row.id,row.creation,row.tier]);
    assert.deepEqual([view.retired,view.recovery,view.phase,view.cacheStatus],
      [retired,retired,retired?'retired':'active',index<2?'aligned':'missing']);
  }
  assert.deepEqual(shown.positions,[f.holdings[index].position]);
  assert.equal(shown.next,null);
  assert.deepEqual((await reader.holdings(byId,other)).positions,[]);
  return shown;
}

// Re-use the exact discovered LP amount and identity for the signed exit.
// Check both ledger receipts and retry the same instruction without repayment.
async function exit(ctx,f,view,reader) {
  const {desk,id,assets,mint}=f.holdings.at(-1);
  const [p]=view.positions;
  assert.equal(text(view.entry.id),id.toText());
  assert.equal(view.recovery,true);
  assert.equal((await desk('pool_terms')).can_exit,true);
  const expires=await deadline(ctx.pic);
  const close={...mint,id:4n,op:4,position:p.id,lower:0,upper:0,desired0:0n,desired1:0n,
    liquidity:p.liquidity,minimum0:p.principal0,minimum1:p.principal1,expires};
  assert.equal(await desk('liquidity',close),0);
  const result=await waitFor(ctx.pic,desk,4n);
  assert.deepEqual([result.output.state,result.refund.state],[4,4]);
  assert.equal(await desk('liquidity',close),0);
  await ctx.pic.tick(4);
  assert.deepEqual(await desk('operation',4n),result);
  const net=[];
  for(const [i,t] of assets.entries()) {
    const gross=p['principal'+i];
    assert.ok(gross>t.fee);
    assert.equal(await t.balance(alice),t.before+gross-t.fee);
    assert.equal(await t.balance(id),3000n-gross);
    net.push(Number(gross-t.fee));
  }
  const after=await reader.holdings({creation:view.entry.creation},owner);
  assert.deepEqual([after.phase,after.recovery,after.positions],['retired',true,[]]);
  assert.deepEqual((await reader.ownerPools(owner,{phase:'retired'})).rows,[]);
  for(let i=0;i<3;i++) await confirm(reader,f,i,false);
  return net;
}

// Optional independent portfolio test hooks run before the owner closes the LP.
// Entries always hold the original active registry snapshot in creation order.
export async function runHoldings(ctx,{beforeRetirement,afterRetirement}={}) {
  const f=await prepare(ctx);
  const {reader,settings}=publicView(ctx,f);
  const observe=async hook=>{
    if(hook) await hook({settings:{...settings},reader,owner:owner.slice(),other:other.slice(),
      entries:structuredClone(f.entries),targets:structuredClone(f.targets)});
  };
  const initial=await scan(reader,'active',f.entries,f.targets);
  assert.equal(initial.empty,28);
  for(let i=0;i<4;i++) await confirm(reader,f,i,false);
  await observe(beforeRetirement);
  const last=f.targets.at(-1);
  assert.equal(await f.govern('retire',last.creation),true);
  assert.equal((await f.watch('pool_by_creation',last.creation)).some.phase,5);
  const remaining=await scan(reader,'active',f.entries.slice(0,-1),f.targets.slice(0,-1));
  assert.equal(remaining.empty,28);
  const retiring=await scan(reader,'retiring',[],[]);
  const retired=await scan(reader,'retired',[last],[last]);
  for(let i=0;i<3;i++) await confirm(reader,f,i,false);
  const recovery=await confirm(reader,f,3,true);
  await observe(afterRetirement);
  assert.deepEqual(sortIds(await f.list('get_user_pools',owner)),f.visible);
  const net=await exit(ctx,f,recovery,reader);
  const result={initial,remaining,retiring,retired,cache:['aligned','aligned','missing','missing'],
    recoveredCreation:String(last.creation),recoveredPool:text(last.id),net,replayPaid:false};
  console.log('J12_HOLDINGS',JSON.stringify(result));
  return result;
}

export async function seed(ctx) {
  await runHoldings(ctx);
}
