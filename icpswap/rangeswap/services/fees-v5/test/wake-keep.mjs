// V4 has submitted an automatic withdrawal and the ledger has paid it.
// KEEP must preserve the unresolved command and restore a timer to book it.
import assert from 'node:assert/strict';
import {fundMarket,nextBlock} from './rehearse.mjs';
import {around,changed,elapse,receiver} from './wake.mjs';
export {args} from '../../../test/chunked.mjs';

const V4='dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89';

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,V4);
  const {pic,canisterId:self}=ctx;
  const market=await receiver(ctx);
  const {a,pool,asPoolOwner:invoke,fees}=market;
  const {terms,position,settled}=await fundMarket(ctx,market,50_000n,30_000n,10_000_000n);
  const amount=20_000n;
  const quote=await invoke('quote',true,amount);
  assert.equal(quote.used,amount);
  assert.equal(await invoke('submit',{...terms,id:4n,amount,route:0,zero_for_one:true,
    minimum:quote.gross,partial:false}),0);
  assert.equal((await settled(4n)).decision,2);
  assert.equal(await invoke('liquidity',{...position,id:5n,position:1n,op:3,lower:0,upper:0,
    desired0:0n,desired1:0n,liquidity:[]}),0);
  await settled(5n);
  const gross=(await invoke('pool_terms')).protocol0;
  assert.ok(gross>terms.fee0);
  const before=await a.balance(pool), block=await nextBlock(a), net=gross-terms.fee0;
  assert.equal(await a.balance(self),0n);
  const paidOnce=async()=>{
    assert.equal(await a.balance(self),net);
    assert.equal(await a.balance(pool),before-gross);
    assert.equal(await nextBlock(a),block+1n);
    assert.equal((await invoke('pool_terms')).protocol0,0n);
  };
  const policy=(await fees('status')).policy;
  assert.equal(await fees('set_policy',{...policy,automatic:true,delay:127n}),true);
  await elapse(pic,61_000);
  const saved=await fees('status');
  const c=saved.active;
  assert.deepEqual([saved.phase,saved.cursor,saved.completed,saved.lease,saved.automatic_id],
    [1,1,0n,0n,1n]);
  assert.deepEqual([c.id,c.kind,c.stage,c.side,c.amount,c.forced],[1n,1,5,0,gross,false]);
  assert.ok(c.pool_id>0n && c.expires>saved.last_check && saved.last_check>0n);
  assert.deepEqual(await fees('logs',0n,8),[]);
  await paidOnce();
  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  assert.equal((await fees('info')).paused,true);
  const [prior]=await fees('debug_log',0n,1);
  return {saved,paidOnce,prior,block,net,routes:await fees('routes')};
}

export async function verify({state,call,baseline,current,pic}) {
  assert.notEqual(current.wasmSha256,V4);
  const {saved,paidOnce,prior,block,net,routes}=state;
  const old=(...args)=>call(baseline,...args), next=(...args)=>call(current,...args);
  const both=async(status,logs)=>{
    for (const fees of [old,next]) {
      assert.equal((await fees('info')).paused,false);
      assert.deepEqual(await fees('status'),status);
      assert.deepEqual(await fees('logs',0n,8),logs);
      assert.equal(await fees('route_cursor'),status.cursor);
    }
    await paidOnce();
  };
  await both(saved,[]);
  assert.deepEqual(await old('routes'),routes);
  assert.deepEqual(await next('routes'),routes);
  const [previous,restore]=await old('debug_log',0n,2);
  assert.deepEqual(previous,prior);
  assert.deepEqual([restore.event,restore.seq],[1,prior.seq+1n]);

  // Neither client advances the receiver. Its first restored wake reads
  // the retained pool operation and records the existing payout block.
  await around(pic,restore.at+60_000_000_000n,()=>both(saved,[]));
  const booked=await next('status');
  assert.deepEqual([booked.phase,booked.cursor,booked.completed,booked.active.id,booked.lease],
    [1,1,1n,0n,0n]);
  const [claim]=await next('logs',0n,8);
  assert.deepEqual(claim,changed(saved.active,{stage:6,code:0,paid:net,payout_block:block,completed:claim.completed}));
  assert.ok(claim.completed>=restore.at+60_000_000_000n && claim.completed<saved.active.expires);
  await both(booked,[claim]);
  await elapse(pic,61_000);
  const [empty]=await old('logs',1n,8);
  assert.deepEqual([empty.id,empty.side,empty.kind,empty.code,empty.paid],[2n,1,1,1,0n]);
  await elapse(pic,61_000);
  const wait=await next('status');
  assert.deepEqual([wait.phase,wait.completed],[2,2n]);
  await around(pic,wait.next_swap,()=>both(wait,[claim,empty]));
  const idle=await old('status');
  assert.deepEqual([idle.phase,idle.completed,idle.last_check],[0,2n,saved.last_check]);
  await both(idle,[claim,empty]);
  // The supported original client can still disable future work after KEEP.
  const policy=changed(idle.policy,{automatic:false});
  assert.equal(await old('set_policy',policy),true);
  await elapse(pic,86_401_000);
  await both(changed(idle,{policy}),[claim,empty]);
  console.log('J19_WAKE_KEEP',JSON.stringify({poolRequest:String(claim.pool_id),gross:String(claim.amount),
    net:String(net),payoutBlock:String(block),completed:Number(idle.completed)}));
  return 'The restored timer booked the pre-upgrade withdrawal once. Both clients read the ledger block and the completed cycle.';
}
