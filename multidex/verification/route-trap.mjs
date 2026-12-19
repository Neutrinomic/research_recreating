// T-08. Only the baseline is instrumented. The clean rebuild must replay the
// prefix without either interrupted swap, then accept the original intent.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const USD=0, ICP=3, SOL=4, price=100_000_000n;
const input=2_000_000_000n, output=200_000_000n;
const route=(key,deadline,qty=output)=>['cross_swap',SOL,ICP,key,key+1n,input,100n*price,qty,105n*price,deadline];
const client=(ctx,image)=>({
  call:(who,...args)=>ctx.callAs(who,image,...args),
  admin:(...args)=>ctx.call(image,...args),
});
const holdings=(head,k)=>{const a=head.wallet.wallet.assets[k];return [a.free,a.held,a.locked];};

async function read(app,peers){
  const accounts=[];
  for(const who of [alice,bo]){
    const head=await app.call(who,'account_snapshot');
    const {now,...wallet}=head.wallet.wallet;
    assert.ok(now>0n);
    accounts.push({...head,wallet:{...head.wallet,wallet}});
  }
  const reserves=[],blocks=[];
  for(const p of peers){
    const r=await app.admin('reserve_status',p.asset);
    const total=[275_000_000n,0n,0n,output,input][p.asset];
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.locked,r.unresolved,r.revision],
      [true,true,total,total,0n,0,accounts[0].revision]);
    assert.equal(await p.reserve(),total);
    assert.equal(await p.actor.icrc1_total_supply(),total+await p.balance(alice)+await p.balance(bo));
    reserves.push(r);
    blocks.push(await p.blocks());
  }
  assert.equal(accounts[0].revision,accounts[1].revision);
  return {accounts,reserves,blocks};
}

export async function prepare(ctx){
  const app=client(ctx,ctx.baseline), peers=await installLedgers(ctx);
  for(const p of peers)assert.equal(await app.admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  for(const [who,k,amount] of [[alice,SOL,input],[alice,USD,25_000_000n],[bo,USD,250_000_000n],[bo,ICP,output]]){
    const p=peers[k],key=900n+BigInt(k),block=await p.push(who,amount,key);
    await checkReceipt(p,block,{from:who,to:ctx.canisterId,key,amount});
    assert.equal(await app.call(who,'claim_push',k,amount,key,block),0);
  }
  assert.equal(await app.call(bo,'order',SOL,1n,0,input,1001n*price/10n,0,0n),0);
  assert.equal(await app.call(bo,'order',ICP,2n,1,output,999n*price/10n,0,0n),0);
  assert.equal(await app.call(alice,'order',ICP,90n,0,output,10n*price,0,0n),0);
  const deadline=await nowNs(ctx.pic)+600_000_000_000n;
  const before=await read(app,peers);
  assert.deepEqual(holdings(before.accounts[0],USD),[4_980_000n,20_020_000n,0n]);
  assert.ok(before.reserves.every(r=>r.fees===0n));
  return {peers,before,deadline};
}

export async function seed(ctx){
  const app=client(ctx,ctx.baseline);
  const {peers,before,deadline}=await prepare(ctx);
  for(const [key,reason] of [[43n,/LOCAL_TEST_PROJECTED_SALE/],[45n,/LOCAL_TEST_AFTER_RECHAIN/]]){
    await assert.rejects(app.call(alice,...route(key,deadline)),reason);
    assert.deepEqual(await read(app,peers),before,'trapped turn published a partial result');
  }
  const stop=await app.admin('set_dispatch_paused',true);
  assert.deepEqual([stop.paused,stop.pending_call_callbacks,stop.pending_timer_callbacks],[true,0n,0]);
  return {peers,before,deadline};
}

export async function verify(ctx){
  const {state,previous,current}=ctx;
  assert.notEqual(current.wasmSha256,previous.wasmSha256);
  await settle(ctx,current,state);
  return 'Two local traps rolled back the sale projection and completed Rechain dispatch. After KEEP one retry committed two fills and 600000 fee atoms, preserving the 20020000 hold and all five ledger histories.';
}

export async function settle(ctx,image,{peers,before,deadline}){
  const app=client(ctx,image);
  assert.deepEqual(await read(app,peers),before);
  assert.equal(await app.call(alice,...route(45n,deadline)),0);
  const after=await read(app,peers), [taker,maker]=after.accounts;
  assert.equal(taker.revision,before.accounts[0].revision+1n);
  assert.deepEqual(holdings(taker,USD),holdings(before.accounts[0],USD));
  assert.deepEqual(holdings(maker,USD),[249_400_000n,0n,0n]);
  assert.deepEqual(holdings(taker,SOL),[0n,0n,0n]);
  assert.deepEqual(holdings(maker,SOL),[input,0n,0n]);
  assert.deepEqual(holdings(taker,ICP),[output,0n,0n]);
  assert.deepEqual(holdings(maker,ICP),[0n,0n,0n]);
  assert.deepEqual(after.reserves.map(r=>r.fees),[600_000n,0n,0n,0n,0n]);
  assert.deepEqual(after.blocks,before.blocks);
  for(const [k,key,other,qty,gross,fee] of [[SOL,45n,46n,input,200_200_000n,200_200n],[ICP,46n,45n,output,199_800_000n,199_800n]]){
    const book=taker.markets.find(m=>m.asset===k),row=book.orders.find(o=>o.key===key);
    assert.deepEqual([row.status,row.route_peer,row.filled,row.remaining,row.gross,row.fee],[2,other,qty,0n,gross,fee]);
    const peer=maker.markets.find(m=>m.asset===k);
    assert.equal(book.fills.length,1);
    assert.equal(peer.fills.length,1);
    assert.equal(peer.fills[0].id,book.fills[0].id);
    assert.equal(peer.fills[0].fee,gross/2000n);
  }
  assert.equal(await app.call(alice,...route(45n,deadline)),0);
  assert.equal(await app.call(alice,...route(45n,deadline,output-1n)),10);
  assert.deepEqual(await read(app,peers),after,'replay must be read-only');
}
