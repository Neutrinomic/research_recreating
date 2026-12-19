import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {openMarket,fundMarket} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';
const bytes=p=>p.toUint8Array();
export async function seed(ctx) {
  const {a,b,id:pool,asPoolOwner}=await openMarket(ctx);
  return protocol(ctx,{a,b,pool,asPoolOwner});
}
export async function protocol(ctx,{a,b,pool,asPoolOwner:invoke,registry,gov}) {
  const {pic,sender,canisterId,call,baseline}=ctx;
  const fees=(name,...args)=>call(baseline,name,...args);
  const ics=registry?a.id:Principal.selfAuthenticating(Uint8Array.of(42));
  assert.equal(await fees('configure',bytes(b.id),bytes(ics),bytes(gov??sender)),true);
  if(registry) assert.equal(await fees('bind_registry',bytes(registry)),true);
  else assert.equal(await fees('register',bytes(pool),bytes(a.id),bytes(b.id),3000,false,false,true),true);
  assert.equal(await invoke('set_fee_receiver',bytes(canisterId)),true);
  assert.equal(await invoke('collect_protocol'),false);
  const {terms,position,settled}=await fundMarket(ctx,{a,b,pool,asPoolOwner:invoke},50000n,30000n,10000000n);
  const {fee0}=terms;
  const quote=await invoke('quote',true,20000n);
  assert.equal(quote.used,20000n);
  assert.equal(await invoke('submit',{...terms,id:4n,amount:20000n,route:0,zero_for_one:true,minimum:quote.gross,partial:false}),0);
  assert.equal((await settled(4n)).decision,2);
  assert.equal(await invoke('liquidity',{...position,id:5n,position:1n,op:3,lower:0,upper:0,desired0:0n,desired1:0n,liquidity:[]}),0);
  await settled(5n);
  const accrued=(await invoke('pool_terms')).protocol0;
  assert.ok(accrued>fee0);
  const pre=await a.balance(pool);
  assert.equal(await a.balance(canisterId),0n);
  // A real timer owns this claim. No actor submits it on the receiver's behalf.
  const policy=(await fees('status')).policy;
  assert.equal(await fees('set_policy',{...policy,automatic:true}),true);
  for(let i=0;i<12 && (await fees('status')).completed===0n;i++) {
    await pic.advanceTime(61000);
    await pic.tick(32);
  }
  const [record]=await fees('logs',0n,1);
  assert.equal(record.kind,1);
  assert.equal(record.code,0);
  assert.equal(record.amount,accrued);
  assert.equal(record.paid,accrued-fee0);
  assert.equal(await a.balance(canisterId),record.paid);
  assert.equal(await a.balance(pool),pre-accrued);
  assert.equal((await invoke('pool_terms')).protocol0,0n);
  assert.equal(await invoke('collect_protocol'),false);
  const page=await fees('debug_log',0n,32);
  assert.ok(page.some(row=>row.event===14 && row.kind===1 && row.code===0));
  assert.ok(page.some(row=>row.event===6 && row.code===0));
  if(registry) {
    assert.ok(page.some(row=>row.event===7 && row.code===0));
    const init=(await fees('init_args')).some;
    assert.deepEqual([...init.registry.some],[...bytes(registry)]);
    assert.deepEqual([...init.ics],[...bytes(a.id)]);
  }
  console.log('Protocol principal, LP fee split and timed withdrawal verified',accrued,record.paid);
}
