// Changed-image KEEP. Start on artifacts/operations, where neither account
// query exists. Compare its original generated client with the new one on
// the same canister before allowing any further economic action.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD=0, BTC=1, P=100_000_000n;
const cash=250_000_000n, paid=3_000_000n, pending=10_000_000n;
const max=(1n<<64n)-1n, payoutKey=51n;
const owners=[alice,bo,cy];
const sortKey=(x,y)=>x.key<y.key?-1:x.key>y.key?1:0;
const order=(key,side,lots,price)=>['order',BTC,key,side,lots*P,price*P,0,0n];
const withoutClock=({wallet:{now,...wallet},frozen})=>({wallet,frozen});
const sum=values=>values.reduce((a,b)=>a+b,0n);

function client(ctx,image) {
  const as=(who,...args)=>ctx.callAs(who,image,...args);
  const admin=(...args)=>ctx.call(image,...args);
  return {as,admin};
}
const histories=ledgers=>Promise.all(ledgers.map(l=>l.blocks()));

async function legacy({as},who) {
  const wallet=withoutClock(await as(who,'wallet_status'));
  const markets=[];
  for(const asset of [1,2,3,4]){
    const {now_ns,...book}=await as(who,'book',asset);
    assert.equal(book.asset,asset);
    markets.push(book);
  }
  const inbox=await as(who,'transfer_inbox');
  assert.deepEqual(inbox.map(t=>t.receipt),await as(who,'my_transfers'));
  const retired=await as(who,'my_retired_transfers',0n,64);
  if(who===alice){
    assert.equal(retired.length,64);
    const tail=await as(who,'my_retired_transfers',retired.at(-1).key,64);
    assert.ok(tail.length===1 || tail.length===2);
    retired.push(...tail);
  }
  return {wallet,markets,inbox,retired};
}

async function compare({as},who,saved,revision) {
  const head=await as(who,'account_snapshot');
  assert.deepEqual([...head.owner],[...who.toUint8Array()]);
  assert.equal(head.revision,who===cy?0n:revision);
  assert.deepEqual(withoutClock(head.wallet),saved.wallet);
  assert.deepEqual(head.inbox,saved.inbox);
  assert.deepEqual(head.markets.map(m=>({...m})),saved.markets.map(({asset,orders,fills})=>({asset,orders,fills})));
  assert.deepEqual(head.retired,saved.retired.slice(0,64));
  assert.equal(head.has_more,who===alice);
  if(who===alice){
    const cursor=head.retired.at(-1).key;
    const tail=await as(who,'account_retired',revision,cursor);
    assert.deepEqual([tail.code,tail.revision,tail.has_more,[...tail.owner]],[0,revision,false,[...head.owner]]);
    assert.deepEqual(tail.retired,saved.retired.slice(64));
    assert.deepEqual([tail.retired.at(-1).key,tail.retired.at(-1).status],[max,4]);
    const hidden=await as(bo,'account_retired',revision,cursor);
    assert.deepEqual([hidden.code,hidden.has_more,hidden.retired],[2,false,[]]);
    return cursor;
  }
}

// Prepare, settle and check real ICRC-3 receipts. Repeat calls after KEEP
// must reuse these exact paid blocks and may never debit the sender again.
async function pay(ctx,api,usd,key,debit) {
  const {as}=api;
  const before=await as(alice,'transfer_status',key);
  assert.deepEqual([before.status,before.attempts,before.amount,before.fee],[1,0,debit-usd.fee,usd.fee]);
  const index=BigInt((await usd.blocks()).length);
  assert.equal(await as(alice,'execute_transfer',key),0);
  for(let i=0;i<50;i++){
    const row=await as(alice,'transfer_status',key);
    if(row.status===4){
      assert.deepEqual({...row},{...before,status:4,attempts:1,block:index});
      await checkReceipt(usd,index,{from:ctx.canisterId,to:alice,key,amount:row.amount,created:row.created});
      return row;
    }
    assert.equal(row.status,2);
    await ctx.pic.tick(2);
  }
  assert.fail('No final posting for '+key);
}

// Hand-calculated partial execution at 100, followed by a maker fill at
// 101 on the new image. On each side, check available, order and payout
// balances independently of the pre-upgrade memory snapshot.
async function audit(app,s,rows,completed=false) {
  const [buyer,seller,outsider]=rows;
  assert.deepEqual(outsider.inbox,[]);
  assert.deepEqual(outsider.retired,[]);
  assert.ok(outsider.markets.every(m=>!m.orders.length&&!m.fills.length));
  const after=completed;
  const expected=[
    [[after?35_849_500n:35_799_000n,after?0n:101_101_000n,after?0n:pending],
      [after?2n*P:P,0n,0n]],
    [[after?200_849_000n:99_950_000n,0n,0n],[after?0n:P,0n,0n]],
  ];
  for (const [i,row] of [buyer,seller].entries()) {
    assert.deepEqual(row.wallet.wallet.assets.map(a=>[a.free,a.held,a.locked]),
      [...expected[i],[0n,0n,0n],[0n,0n,0n],[0n,0n,0n]]);
    const fills=row.markets[0].fills;
    const executions=[[1n,7n,!!i,100n*P,P,i?50_000n:100_000n]];
    if(after) executions.push([2n,i?8n:7n,!i,101n*P,P,i?101_000n:50_500n]);
    assert.deepEqual(fills.map(f=>[f.id,f.key,f.maker,f.price,f.amount,f.fee]),executions);
  }
  const [bid]=buyer.markets[0].orders;
  assert.deepEqual([bid.status,bid.key,bid.filled,bid.remaining,bid.held,bid.fee],
    after?[2,7n,2n*P,0n,0n,150_500n]:[1,7n,P,P,101_101_000n,100_000n]);
  assert.deepEqual(buyer.retired,[...s.archive].sort(sortKey));
  assert.deepEqual(seller.retired,[s.other]);
  let revision;
  for(const p of s.ledgers){
    const fee=p.asset===USD?(after?301_500n:150_000n):0n;
    const total=p.asset===USD?cash-paid-(after?pending:0n):p.asset===BTC?2n*P:0n;
    const positions=rows.map(r=>r.wallet.wallet.assets[p.asset]);
    assert.equal(sum(positions.map(a=>a.free+a.held+a.locked))+fee,total);
    const r=await app.admin('reserve_status',p.asset);
    revision??=r.revision;
    assert.deepEqual([r.revision,r.valid,r.exact,r.actual,r.liabilities,r.fees,r.locked,r.unresolved],
      [revision,true,true,total,total,fee,p.asset===USD&&!after?pending:0n,0]);
    assert.equal(await p.reserve(),total);
    const debit=p.asset===USD?total+(after?4n:3n)*p.fee:0n;
    assert.equal(await p.balance(alice),p.initial-debit);
    assert.equal(await p.balance(bo),p.initial-(p.asset===BTC?total+p.fee:0n));
    assert.equal(await p.actor.icrc1_total_supply(),total+await p.balance(alice)+await p.balance(bo));
  }
  return revision;
}

export async function seed(ctx) {
  assert.ok(ctx.baseline.wire.transfer_inbox && !ctx.baseline.wire.account_snapshot && !ctx.baseline.wire.account_retired);
  const ledgers=await installLedgers(ctx), [usd,btc]=ledgers;
  const app=client(ctx,ctx.baseline), {as,admin}=app;
  for(const p of ledgers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  for(const [who,p,amount] of [[alice,usd,cash],[bo,btc,2n*btc.unit]]){
    const block=await p.push(who,amount,1n);
    await checkReceipt(p,block,{from:who,to:ctx.canisterId,key:1n,amount});
    assert.equal(await as(who,'claim_push',p.asset,amount,1n,block),0);
  }
  assert.equal(await as(bo,...order(7n,1,1n,100n)),0);
  assert.equal(await as(alice,...order(7n,0,2n,101n)),0);
  const until=await nowNs(ctx.pic)+600_000_000_000n;
  for(let key=100n;key<146n;key++)assert.equal(await as(bo,'prepare_pull',USD,1n,key,until),0);
  const reserve=async (who,key,amount)=>{
    assert.equal(await as(who,'prepare_withdraw',USD,amount-usd.fee,key,until),0);
  };
  const cancel=async (who,key)=>{
    assert.equal(await as(who,'cancel_transfer',key),0);
    const t=await as(who,'transfer_status',key);
    assert.deepEqual([t.status,t.attempts,t.block],[6,0,0n]);
    return t;
  };
  // Both owners use the same exit keys. Bo's max key was cancelled
  // while Alice's was actually paid. Her second paid key sorts first.
  await reserve(bo,max,usd.unit);
  const other=await cancel(bo,max);
  await reserve(bo,payoutKey,usd.unit);
  await cancel(bo,payoutKey);
  const archive=[];
  for(const [key,debit] of [[max,usd.unit],[20n,2n*usd.unit]]){
    await reserve(alice,key,debit);
    archive.push(await pay(ctx,app,usd,key,debit));
  }
  for(let key=262n;key>=200n;key--){
    await reserve(alice,key,usd.unit);
    archive.push(await cancel(alice,key));
  }
  await reserve(alice,payoutKey,pending);
  const live=await as(alice,'transfer_status',payoutKey);
  assert.deepEqual([live.status,live.amount,live.fee,live.attempts],[1,pending-usd.fee,usd.fee,0]);
  const saved=await Promise.all(owners.map(who=>legacy(app,who)));
  const state={ledgers,archive,other,live,until,saved,blocks:await histories(ledgers)};
  state.revision=await audit(app,state,saved);
  const stop=await admin('set_dispatch_paused',true);
  assert.deepEqual([stop.paused,stop.pending_call_callbacks,stop.pending_timer_callbacks],[true,0n,0]);
  return state;
}

export async function verify(ctx) {
  const {state:s,previous,current}=ctx;
  assert.equal(ctx.step,1);
  assert.notEqual(current.wasmSha256,previous.wasmSha256);
  assert.ok(current.wire.account_snapshot&&current.wire.account_retired);
  const old=client(ctx,previous), next=client(ctx,current), [usd]=s.ledgers;
  const read=app=>Promise.all(owners.map(who=>legacy(app,who)));
  assert.deepEqual(await read(old),s.saved);
  assert.deepEqual(await read(next),s.saved);
  const cursors=await Promise.all(owners.map((who,i)=>compare(next,who,s.saved[i],s.revision)));
  assert.equal(await audit(next,s,s.saved),s.revision);
  assert.deepEqual(await histories(s.ledgers),s.blocks);
  for(const api of [old,next]){
    assert.deepEqual(await api.as(alice,'transfer_status',payoutKey),s.live);
    for(const t of s.archive.slice(0,2)){
      assert.deepEqual(await api.as(alice,'transfer_status',t.key),t);
      assert.equal(await api.as(alice,'execute_transfer',t.key),0);
      assert.equal(await api.as(alice,'reconcile',t.key,t.block),0);
    }
    assert.equal(await api.as(bo,'execute_transfer',max),13);
  }
  assert.deepEqual(await histories(s.ledgers),s.blocks);

  // The old generated order method still works on the upgraded image.
  // An old snapshot must not silently receive data from a later revision.
  assert.equal(await old.as(bo,...order(8n,1,1n,101n)),0);
  const stale=await next.as(alice,'account_retired',s.revision,cursors[0]);
  assert.deepEqual([stale.code,stale.revision,stale.retired,stale.has_more],[10,s.revision+1n,[],false]);
  assert.deepEqual(await next.as(alice,'transfer_status',payoutKey),s.live);
  const posted=await pay(ctx,next,usd,payoutKey,pending);
  s.archive.push(posted);
  // Retire this new receipt between keys from before the upgrade.
  assert.equal(await old.as(alice,'prepare_withdraw',USD,usd.unit-usd.fee,99n,s.until),0);
  assert.equal(await next.as(alice,'cancel_transfer',99n),0);
  assert.equal(await old.as(alice,'execute_transfer',payoutKey),0);
  assert.equal(await next.as(alice,'reconcile',payoutKey,posted.block),0);
  const final=await read(next);
  assert.deepEqual(await read(old),final);
  const revision=await audit(next,s,final,true);
  for(const [i,who] of owners.entries())await compare(next,who,final[i],revision);
  const blocks=await histories(s.ledgers);
  assert.deepEqual(blocks.slice(1),s.blocks.slice(1));
  assert.deepEqual(blocks[USD].slice(0,-1),s.blocks[USD]);
  assert.equal(posted.block,BigInt(s.blocks[USD].length));
  return 'Changed-image KEEP preserved a partial fill, 65 retired withdrawals and a pending payout. A new fill invalidated the old cursor. Both clients agreed after one payout and the new account query returned all 66 retired receipts.';
}
