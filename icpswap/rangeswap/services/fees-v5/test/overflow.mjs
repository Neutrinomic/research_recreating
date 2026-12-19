import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client,install} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {activeMarket} from './registry.mjs';
export {args} from '../../../test/chunked.mjs';

const label=n=>Principal.selfAuthenticating(Uint8Array.of(42,n));
async function replacement(ctx,f) {
  const {pic,sender}=ctx;
  const {bank,token,gov,govern,creation,registry,registryWire}=f;
  const {wire,wasm,arg}=await loadPool();
  const id=await install(ctx,wasm,arg);
  assert.equal(await client(pic,id,wire,sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({canisterId:id,sender,controllers:[gov,registry]});
  assert.equal(await govern('queue_pool',bytes(id)),0);
  const owner=label(111);
  const user=client(pic,registry,registryWire,owner);
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  await bank.mint(owner,12n);
  await bank.approve(owner,10n);
  assert.equal((await user('move_funds',1n,2,8n,2n,expires)).state,2);
  const pass=await user('issue',2n,bytes(bank.id),bytes(token.id),3000,3n,expires);
  assert.equal(pass.state,4);
  const created=await user('create_pool',3n,pass.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(created.state,2);
  assert.ok(created.creation>creation);
  return {id,creation:created.creation};
}

export async function seed(ctx) {
  const {pic,canisterId:self,call,baseline}=ctx;
  const f=await activeMarket(ctx);
  const {gov,govern,registry,registryHash,id,wire,bank,found,creation}=f;
  console.log('Verified registry and pool',registryHash,Buffer.from(found.hash).toString('hex'));
  const invoke=(method,...args)=>call(baseline,method,...args);
  const status=()=>invoke('status');
  const next=()=>invoke('advance');
  const complete=async id=>{
    for(let i=0;i<32 && (await status()).completed<id;i++) {await next(); await pic.tick(4);}
    const [row]=await invoke('logs',id-1n,1);
    assert.equal(row?.code,0);
    return row;
  };
  await assert.rejects(ctx.callAs(gov,baseline,'route_capacity'),/controller required/);
  assert.equal(await client(pic,id,wire,gov)('set_mode',0),true);
  assert.equal(await invoke('configure',found.ledger1,found.ledger0,bytes(gov)),true);
  assert.equal(await invoke('bind_registry',bytes(registry)),true);
  assert.equal(await invoke('start',true),true);
  assert.equal(await next(),true);
  const initial=await status();
  assert.equal(initial.phase,1);
  assert.equal(await invoke('recover_worker',initial.generation,1,0n,true),true);
  const first=await invoke('route',0);
  assert.equal(first.listed,true);
  // Fill the other 127 slots with disabled standalone recovery addresses.
  // These synthetic labels cannot be contacted by the cycle.
  for(let i=1;i<=127;i++){
    assert.equal(await invoke('register',bytes(label(i)),found.ledger0,found.ledger1,3000,false,false,false),true);
  }
  const before=await invoke('routes');
  const full=await invoke('route_capacity');
  assert.deepEqual([full.limit,full.used,full.remaining,full.listed,full.ready],[128,128,0,1,true]);
  const side=Principal.fromUint8Array(found.ledger0).toText()===bank.id.toText()?0:1;
  const manual=(nonce,kind)=>invoke('request',nonce,kind,0,side,0n,2,0n,bytes(gov));
  const sub=new Uint8Array(32);
  sub[0]=bytes(self).length; sub.set(bytes(self),1);
  await bank.admin.mint({owner:id,subaccount:[sub]},100n);
  assert.equal(await manual(1n,5),true);
  assert.equal((await complete(1n)).deposited,98n);
  assert.equal(await govern('retire',creation),true);
  const newer=await replacement(ctx,f);
  const active=await govern('pools',3,0n,32);
  assert.equal(active.length,1);
  assert.deepEqual([...active[0].id],[...bytes(newer.id)]);
  assert.equal(await invoke('start',true),true);
  assert.equal(await next(),false);
  const rejected=await invoke('route_capacity');
  assert.deepEqual([rejected.ready,rejected.failed,rejected.last_sync_code.some,rejected.listed],[false,true,7,1]);
  assert.equal(rejected.last_success,initial.synced);
  assert.equal((await status()).phase,0);
  assert.deepEqual(await invoke('routes'),before);
  assert.deepEqual(await invoke('tokens'),[]);
  assert.deepEqual((await invoke('balances',0,side)).some,[0n,0n,98n,2n]);
  assert.equal(await manual(2n,2),false);
  assert.equal(await manual(2n,3),false);
  assert.equal(await manual(2n,1),true);
  const withdrawal=await complete(2n);
  assert.equal(withdrawal.paid,96n);
  assert.equal(await bank.balance(self),96n);
  assert.deepEqual((await invoke('balances',0,side)).some,[96n,0n,0n,2n]);
  const log=await invoke('debug_log',0n,32);
  assert.ok(log.some(r=>r.event===7 && r.code===7));
  // Once the offered snapshot fits, a full refresh is allowed. Old keys
  // are still present for late arrivals. Removed listings stay disabled.
  assert.equal(await govern('retire',newer.creation),true);
  assert.equal(await invoke('start',true),true);
  assert.equal(await next(),true);
  const recovered=await invoke('route_capacity');
  assert.deepEqual([recovered.ready,recovered.failed,recovered.last_sync_code.some,recovered.listed,recovered.used],
    [true,false,0,0,128]);
  assert.equal((await invoke('route',0)).listed,false);
  assert.deepEqual([...(await invoke('route',0)).pool],[...bytes(id)]);
  assert.equal(await bank.balance(self),96n);
  console.log('Full lifetime route budget, atomic refusal, retired-pool exit and recovery verified.',withdrawal.paid);
}
