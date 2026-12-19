// Populate the same financial workload on both releases. A wallet payment
// is held across KEEP and completes after a later trade changes the market.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {bob,deadline,intent,waitFor} from '../../test/rehearse.mjs';
import {flow} from '../../test/transactions/matrix-flow.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {anchor,raw} from './history.mjs';

export const desk = (ctx,image)=>(...args)=>ctx.callAs(bob,image,...args);

async function snapshot(read) {
  const m = await read('metadata'), p = await read('pool_terms');
  return {tick:m.tick,sqrt:m.sqrt,active:p.active,tier:p.fee_ppm,spacing:p.spacing};
}

// Read through each actual owner's view after all prior callbacks, including
// the open BadFee hold before migration. Never query these with a controller
// in place of the owner.
export async function ownerViews(ctx,image,admitted) {
  const owners = new Map(), frames = [];
  for(const row of admitted) {
    const p = Principal.fromUint8Array(row.owner);
    const status = await ctx.callAs(p,image,'operation',row.request.id);
    assert.deepEqual(status,row.status);
    frames.push(image.wire.operation.encodeResponse(status));
    owners.set(p.toText(),p);
  }
  assert.equal(owners.size,4);
  const balances = [0n,0n];
  for(const p of owners.values()) {
    const b = await ctx.callAs(p,image,'balances');
    frames.push(p.toUint8Array(),image.wire.balances.encodeResponse(b));
    balances[0] += b.available0+b.reserved0;
    balances[1] += b.available1+b.reserved1;
  }
  const meta = await raw(ctx,image,'metadata');
  const current = image.wire.metadata.decodeResponse(meta);
  return {frames:[meta,...frames],vaults:[balances[0]+current.inventory0,balances[1]+current.inventory1]};
}

export async function checkVaults(ctx,ledgers,views) {
  for(const [i,t] of ledgers.entries()) {
    assert.equal(await t.balance(ctx.canisterId),views.vaults[i]);
  }
}

export async function fresh(ctx) {
  const market = await flow(ctx);
  return {market,admitted:market.admitted,completed:market.completed};
}

export async function prepare(ctx) {
  const {baseline,pic,canisterId} = ctx;
  const state = await fresh(ctx);
  const {market,admitted} = state;
  const call = desk(ctx,baseline);
  const b = await call('balances');
  const side = b.available1>=100n ? 1 : 0;
  assert.ok(b['available'+side]>=100n);
  const token = market.ledgers[side];
  const receipt = (await token.history()).log_length;
  const request = intent(b.high+1n,5,100n,{...market.terms,expires:await deadline(pic),zero_for_one:side===0});
  // A BadFee hold has no outstanding physical callback. Unlike an
  // unresolved send it can remain open while Takt shuts down for KEEP.
  await token.admin.set_fee(token.fee+1n);
  assert.equal(await call('submit',request),0);
  const status = await waitFor(pic,call,request.id,s=>s.output.state===7);
  assert.equal(status.settled,false);
  assert.equal((await token.history()).log_length,receipt);
  const held = {transaction:admitted.length+1,owner:bob.toUint8Array(),request,status,
    after:{market:await snapshot(call)}};
  admitted.push(held);
  assert.equal((await market.admin('operator_health')).pending_operations,1);
  assert.equal(await market.admin('set_mode',2),true);
  await pic.advanceTime(1001);
  await pic.tick(8);
  assert.equal(await pocket(ctx).pause(canisterId.toText(),true),true);
  const before = await anchor(ctx,baseline);
  assert.equal((await call('operation',request.id)).settled,false);
  const cut = await ownerViews(ctx,baseline,admitted);
  await checkVaults(ctx,market.ledgers,cut);
  return {...state,before,held,receipt,side,cut};
}

export async function finish(ctx) {
  const {baseline,current,pic,state} = ctx;
  const {held,admitted,completed,market,receipt,side} = state;
  const old = desk(ctx,baseline), next = desk(ctx,current);
  const admin = (...args)=>ctx.call(current,...args);
  assert.equal((await admin('operator_health')).dispatch_paused,false);
  assert.deepEqual(await next('operation',held.request.id),held.status);
  assert.equal(await admin('set_mode',0),true);
  const b = await next('balances');
  let trade;
  for(const zero_for_one of [true,false]) {
    const available = zero_for_one ? b.available0 : b.available1;
    const amount = available>100n ? 100n : available;
    if(amount<10n) continue;
    const q = await old('quote',zero_for_one,amount);
    if(q.used===amount && q.gross>0n) {
      trade = intent(b.high+1n,0,amount,{...market.terms,expires:await deadline(pic),zero_for_one,minimum:q.gross});
      break;
    }
  }
  assert.ok(trade,'unavailable post-KEEP trade');
  assert.equal(await old('submit',trade),0);
  const status = await waitFor(pic,next,trade.id);
  const row = {transaction:admitted.length+1,owner:bob.toUint8Array(),request:trade,status,
    after:{market:await snapshot(next)}};
  assert.notDeepEqual(row.after.market.sqrt,held.after.market.sqrt);
  admitted.push(row);
  completed.push(row);
  assert.equal((await old('operation',held.request.id)).settled,false);
  const token = market.ledgers[side];
  await token.admin.set_fee(token.fee);
  assert.equal(await next('resume',held.request.id),true);
  held.status = await waitFor(pic,old,held.request.id);
  assert.equal(held.status.output.block.some,receipt);
  completed.push(held);
  assert.equal(await old('resume',held.request.id),false);
  assert.equal((await market.ledgers[side].history()).log_length,receipt+1n);
  const h = await admin('operator_health');
  assert.deepEqual([h.admissions,h.pending_operations],[admitted.length,0]);
  return state;
}
