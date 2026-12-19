// One complete v2 book and one timer per seat. No order update can
// incidentally trigger cleanup between the clock step and receipt reads.
import assert from 'node:assert/strict';
import {alice, bo, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const owners = [alice, bo, ...Array.from({length:14}, (_,i)=>identity(10+i))];
const amount = 100_000_000n;
const held = 80_080_000n;
const call = (ctx, image, who) => (...args)=>ctx.callAs(who,image,...args);

async function wallet(check, expectedHold) {
  const {assets:[cash],paused}=await check('wallet');
  assert.equal(paused,true);
  assert.deepEqual([cash.free,cash.held,cash.locked],[amount-expectedHold,expectedHold,0n]);
}

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const admin=(...args)=>ctx.call(baseline,...args);
  const ledgers = await installLedgers(ctx, owners.slice(2));
  for (const l of ledgers)
    assert.equal(await admin('configure',l.asset,l.canisterId.toUint8Array()),0);
  for(const who of owners) {
    const index=await ledgers[0].push(who,amount,1n);
    assert.equal(await call(ctx,baseline,who)('claim_push',0,amount,1n,index),0);
  }
  const blocks=await Promise.all(ledgers.map(l=>l.blocks()));
  const orders=Array.from({length:8},(_,i)=>({
    key:BigInt(i+2), asset:i%4+1, side:0, amount:ledgers[i%4+1].unit, price:1_000_000_000n,
    post_only:true, deadline_ns:0n,
  }));
  const deadlines=[];
  for(const who of owners) {
    const send=call(ctx,baseline,who);
    assert.equal(await send('cancel_after',0n,{some:60}),0);
    assert.deepEqual([...await send('maker_batch',orders)],Array(8).fill(0));
    deadlines.push((await send('maker_state')).cutoff_ns);
  }
  assert.equal(await admin('pause',true),0);
  for(const who of owners) await wallet(call(ctx,baseline,who),held);
  const before=await admin('reserve_status',0);
  assert.deepEqual([before.exact,before.actual,before.liabilities,before.fees],
    [true,16n*amount,16n*amount,0n]);
  const drain=await admin('set_dispatch_paused',true);
  assert.deepEqual([drain.paused,drain.pending_call_callbacks,drain.pending_timer_callbacks],[true,0n,0]);
  // The installed SDK dispatch switch is separate from the trading pause.
  await pic.advanceTime(61_000);
  await pic.tick(2);
  const unserved=call(ctx,baseline,alice);
  await wallet(unserved,held);
  for(const asset of [1,2,3,4]) {
    const book=await unserved('book',asset);
    assert.equal(book.bids.length,0);
    assert.deepEqual(book.orders.map(t=>[t.status,t.held]),[[4,10_010_000n],[4,10_010_000n]]);
  }
  return {ledgers,blocks,deadlines,revision:before.revision};
}

export async function verify(ctx) {
  const {state,current,pic}=ctx;
  await pic.tick(8);
  const keys=Array.from({length:8},(_,i)=>BigInt(2+i));
  const ids=new Set(), fires=new Set();
  for(const [i,who] of owners.entries()) {
    const read=call(ctx,current,who);
    await wallet(read,0n);
    const c=await read('maker_state');
    assert.deepEqual([c.seconds,c.generation,c.cutoff_ns,c.through],[0,2n,0n,128n]);
    assert.ok(c.fired_ns>=state.deadlines[i]);
    fires.add(c.fired_ns);
    const receipts=await read('order_status',keys);
    for(const [j,item] of receipts.entries()){
      const {asset,order:t}=item.some;
      assert.deepEqual([asset,t.key,t.status,t.held,t.filled,t.fee],[j%4+1,keys[j],4,0n,0n,0n]);
      ids.add(t.id);
    }
    assert.deepEqual(await read('my_fills',0n,200),[]);
  }
  assert.equal(ids.size,128);
  assert.equal(fires.size,1);
  const audit=async()=>ctx.call(current,'reserve_status',0);
  const end=await audit();
  assert.deepEqual([end.exact,end.revision,end.liabilities,end.actual,end.fees],
    [true,state.revision+1n,16n*amount,16n*amount,0n]);
  await pic.advanceTime(61_000);
  await pic.tick(8);
  assert.equal((await audit()).revision,end.revision);
  assert.deepEqual(await Promise.all(state.ledgers.map(l=>l.blocks())),state.blocks);
  return 'After KEEP, one recorded sweep released 128 orders across 16 wallets and four paused books. All five ledger histories stayed unchanged.';
}
