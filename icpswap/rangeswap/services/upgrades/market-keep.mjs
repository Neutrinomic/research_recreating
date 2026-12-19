// Local integration test. The generic batch coordinator must refuse a registered
// pool. Only the exact registry-approved pair exercises the separate KEEP below.
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {deadline,intent,waitFor} from '../../test/rehearse.mjs';
import {loadPool} from '../registry/test/rehearse.mjs';
import {bytes,client} from '../registry/test/wallet.mjs';
import {openMarket} from '../fees/test/rehearse.mjs';
import {protocol} from '../fees/test/protocol.mjs';
import {installPeer} from '../fees/test/registry.mjs';
import {coordinator} from './coordinator.mjs';
import {pocket,sha} from './pocket.mjs';
export {args} from '../../test/chunked.mjs';

const root=fileURLToPath(new URL('../../target/',import.meta.url));
async function verified(path,expected) {
  const blob=await readFile(join(root,path+'.manifest.json'));
  assert.equal(sha(blob),expected,path);
  return JSON.parse(blob).wasmSha256;
}
async function image(dir,pin) {
  const wasmSha256=await verified(dir+'/rangeswap',pin);
  const loaded=await loadPool(join(root,dir));
  assert.equal(sha(loaded.wasm),wasmSha256);
  assert.equal(loaded.wire.configure,undefined);
  return {...loaded,wasmSha256,constructor:{encode(args){
    assert.deepEqual(args,[null]);
    return loaded.arg;
  }}};
}

async function history(admin,length) {
  const result=[];
  assert.ok(length>0n && length<128n);
  while (BigInt(result.length)<length) {
    const page=(await admin('history_page',BigInt(result.length),8)).ok;
    assert.equal(page.log_length,length);
    assert.ok(page.blocks.length);
    for(const block of page.blocks) {
      assert.equal(block.id,BigInt(result.length));
      result.push(block);
    }
  }
  assert.equal(BigInt(result.length),length);
  return result;
}

export async function seed(ctx) {
  const {pic,sender,canisterId:receiver}=ctx;
  const baseline=await image('candidate8','b8fe213c43e466f603d19b3b67a7f4d9b714ad8667ab67ba80a52f6fbde39e12');
  const current=await image('upgrade89','581b12e1924e6588dcba2803f5b08f3c541bc6b1314a762ad346a23b7e15d56d');
  const reg=await verified('registry/guarded9-main/build/registry','b8c5300b6083b7312f68e99fe0b1cca25978ad9a8eae751f47f6ea7c560b0b50');
  const cat=await verified('index/consent/build/catalog','d45e2f05d2b5771283a6e938aecb01dbb8151eb09bd6f227aa33f316597b79c0');
  assert.equal(ctx.baseline.wasmSha256,await verified('fees/joined9/build/fees','c653f269a7e7759491502c0e4a4102c2e6acfc2297ee4c263f656bf1396e7acb'));
  assert.equal(process.env.RANGESWAP_POOL_DIR,join(root,'candidate8'));
  assert.equal(process.env.RANGESWAP_REGISTRY_DIR,join(root,'registry/guarded9-main/build'));
  const {gov,govern,creation,registry,registryHash,id,a,b,asPoolOwner,found}=await openMarket(ctx);
  assert.equal(registryHash,reg);
  assert.equal(a.hash,'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b');
  assert.equal(b.hash,a.hash);
  assert.deepEqual([...found.hash],baseline.hash);
  const catalog=await installPeer(ctx,'catalog',join(root,'index/consent/build'));
  assert.equal(catalog.hash,cat);
  const index=client(pic,catalog.id,catalog.wire,sender);
  const address=bytes(id),target=id.toText();
  assert.equal(await index('register',address,bytes(registry)),true);
  await protocol(ctx,{a,b,pool:id,asPoolOwner,registry,gov});
  const fees=(name,...args)=>ctx.call(ctx.baseline,name,...args);
  const [receipt]=await fees('logs',0n,1);
  assert.deepEqual([receipt.amount,receipt.paid],[11n,9n]);
  assert.equal(await index('refresh',address,8),true);
  assert.equal(await index('ingest',address,8),true);
  assert.equal((await index('metadata',address)).some.positions,1n);
  const totals=await index('totals',address);
  assert.equal(totals.some.count,1n);
  const creditors=async()=>[await a.balance(receiver),await b.balance(receiver),
    await a.balance(catalog.id),await b.balance(catalog.id)];
  assert.deepEqual(await creditors(),[9n,0n,0n,0n]);

  const island=pocket({pic,sender:gov,baseline,current});
  const {from,to}=island.artifacts(8,9);
  const job=coordinator(await mkdtemp(join(tmpdir(),'local-registered-')),island,
    batch=>({active:true,batch,operator:gov.toText(),governance:gov.toText(),
      factory:registry.toText(),targets:[target],members:new Map([[target,from]]),from,to}));
  await assert.rejects(job.admit('registered'),/requires governed transition/);
  assert.deepEqual(job.read(),[]);

  const as=(release,owner)=>client(pic,id,release.wire,owner);
  async function snapshot(release) {
    const lp=as(release,sender),admin=as(release,gov);
    const m=await lp('metadata');
    const funds=await lp('balances');
    const vaults=await Promise.all([a.balance(id),b.balance(id)]);
    assert.deepEqual(vaults,[m.inventory0+funds.available0,m.inventory1+funds.available1]);
    return {m,funds,vaults,lp:await lp('position',1n),trade:await lp('operation',4n),
      claim:await lp('liquidity_receipt',5n),fill:await lp('activity_record',1n),
      chain:await history(admin,m.records),wallet:[await a.balance(sender),await b.balance(sender)]};
  }
  const revision=async()=>(await govern('metadata')).changes;
  const record=rev=>govern('record_pool_upgrade',creation,address,baseline.hash,current.hash,rev);
  assert.equal(await govern('approve_hash',current.hash),0);
  const rev=await revision();
  assert.equal(await record(rev),4);
  await island.setMode(target,2);
  await pic.tick(12);
  assert.equal(await island.pause(target,true),true);
  const work=await island.work(target,false);
  assert.deepEqual([work.incoming,work.outgoing,work.workflow,work.logical,work.physical],['0','0',0,0,0]);
  const frozen=await snapshot(baseline);
  assert.equal(frozen.m.mode,2);
  assert.ok(frozen.lp.principal0>a.fee && frozen.lp.principal1>b.fee);
  await island.stop(target);
  const backup=await island.backup(target);
  assert.deepEqual(await island.backups(target),[backup]);
  const status=async(digest,state)=>{
    const row=await island.status(target);
    assert.deepEqual(row.controllers,[registry.toText(),gov.toText()].sort());
    assert.equal(row.digest,digest);
    assert.equal(row.state,state);
  };
  await status(from.digest,'stopped');
  await island.install(target);
  await status(to.digest,'stopped');
  await island.start(target);
  await status(to.digest,'running');
  for(const image of [baseline,current]) assert.deepEqual(await snapshot(image),frozen);
  assert.equal(await govern('pool_profile',creation),null);
  assert.equal(await govern('retire',creation),false);
  assert.equal(await record(rev),0);
  assert.equal(await record(rev),2);
  assert.equal(await revision(),rev+1);
  const confirmed=(await govern('pool_by_creation',creation)).some;
  assert.deepEqual([...confirmed.hash],current.hash);
  assert.deepEqual({...confirmed,hash:found.hash},{...found});
  assert.equal(await island.mode(target),2);
  assert.equal(await island.dispatchPaused(target,true),false);
  assert.deepEqual(await island.backups(target),[backup]);
  assert.deepEqual(await index('totals',address),totals);
  assert.equal(await index('ingest',address,8),true);
  const refreshed=await index('totals',address);
  assert.ok(refreshed.some.observed_at>totals.some.observed_at);
  assert.deepEqual({...refreshed.some,observed_at:totals.some.observed_at},{...totals.some});

  const profile=(await govern('pool_profile',creation)).some;
  assert.equal(await govern('execute_batch',1n,rev+1,2,1,bytes(Principal.anonymous()),[creation],[profile.version]),0);
  assert.equal(await govern('retire',creation),true);
  const old=as(baseline,sender),lp=as(current,sender);
  assert.equal((await lp('pool_terms')).retired,true);
  const close={id:6n,position:1n,op:4,lower:0,upper:0,desired0:0n,desired1:0n,
    other:bytes(Principal.anonymous()),liquidity:frozen.lp.liquidity,minimum0:0n,minimum1:0n,
    fee0:a.fee,fee1:b.fee,limit:0,order:0n,subaccount:[],expires:await deadline(pic)};
  assert.equal(await old('liquidity',close),0);
  const row=await waitFor(pic,lp,6n);
  assert.equal(await lp('liquidity',close),0);
  assert.deepEqual(await old('operation',6n),row);
  assert.deepEqual([row.output.state,row.refund.state],[4,4]);
  for(const [i,coin,leg] of [[0,a,row.output],[1,b,row.refund]]) {
    assert.equal(leg.gross,frozen.lp['principal'+i]+frozen.lp['income'+i]);
    assert.equal(await coin.balance(sender),frozen.wallet[i]+leg.gross-coin.fee);
    assert.equal(await coin.balance(id),frozen.vaults[i]-leg.gross);
  }
  // A direct trade left its output in the owner's available balance. Recover
  // all spendable credits separately from the LP's automatic payout.
  const redeemed=[];
  for(const [i,coin] of [[0,a],[1,b]]) {
    const balance=await lp('balances'), amount=balance['available'+i];
    assert.equal(balance['reserved'+i],0n);
    if(amount<=coin.fee) continue;
    const before=await coin.balance(sender);
    const payout=intent(balance.high+1n,5,amount,{fee0:a.fee,fee1:b.fee,
      zero_for_one:i===0,expires:await deadline(pic)});
    assert.equal(await lp('submit',payout),0);
    const result=await waitFor(pic,old,payout.id);
    assert.deepEqual([result.output.state,result.output.gross],[4,amount]);
    assert.equal(await old('submit',payout),0);
    assert.equal(await coin.balance(sender),before+amount-coin.fee);
    redeemed.push([i,String(amount)]);
  }
  assert.ok(redeemed.some(([i,gross])=>i===1 && gross==='19900'));
  const inventory=(await as(current,gov)('retirement_inventory',creation,0n,0n,16)).some;
  assert.equal(inventory.next,null);
  assert.deepEqual([inventory.can_clear,inventory.position_count,inventory.protocol0,inventory.protocol1],
    [false,0n,0n,0n]);
  for(const [i,coin] of [[0,a],[1,b]]) {
    let owed=0n;
    for(const owner of inventory.owners) {
      assert.equal(owner['reserved'+i],0n);
      assert.ok(owner['available'+i]<=coin.fee);
      owed+=owner['available'+i];
    }
    assert.equal(await coin.balance(id),inventory['inventory'+i]+owed);
  }
  assert.deepEqual(await creditors(),[9n,0n,0n,0n]);
  assert.deepEqual((await fees('logs',0n,1))[0],receipt);
  assert.equal(await index('refresh',address,8),true);
  const final=(await index('metadata',address)).some;
  assert.equal(final.positions,0n);
  assert.equal(final.retired,true);
  assert.deepEqual(await index('totals',address),refreshed);
  const records=await history(as(current,gov),(await lp('metadata')).records);
  assert.deepEqual(records.slice(0,frozen.chain.length),frozen.chain);
  console.log('MARKET_KEEP',JSON.stringify({from:from.digest,to:to.digest,registry:reg,catalog:cat,
    fees:ctx.baseline.wasmSha256,ledger:a.hash,atFreeze:frozen.chain.length,records:records.length,
    gross:[String(row.output.gross),String(row.refund.gross)],receiver:String(receipt.paid),redeemed,
    retained:[String(inventory.inventory0),String(inventory.inventory1)]}));
}
