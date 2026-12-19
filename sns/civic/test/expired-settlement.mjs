// The same buyer-facing outcome after an outage can mean two different
// things. First there was no ledger debit. Then all sixteen did post.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements, transferBatch, submitBatch} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {archiveRecovery} from './archive.mjs';
import {inspectSettlement, recoverReviewed, printSettlement} from '../examples/settlement-help.mjs';
export {args} from './harness.mjs';

export async function recoverInterrupted(ctx, env, swap, gov) {
  const {config:c,pic,sender,buyers,outsider,call,transfer,advance,balance}=env;
  const [unfunded,registered,...rest]=buyers;
  const bid=3n*UNIT;
  const escrow=owner=>swap('deposit_subaccount',owner);
  const stop=canisterId=>pic.stopCanister({canisterId,sender});
  const start=canisterId=>pic.startCanister({canisterId,sender});
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await escrow(buyer),bid);
    assert.equal(await call('swap',buyer,'confirm_bid'),bid);
  }
  await stop(c.token);
  assert.equal(await swap('close_sale'),'Committed');
  const stalled=await swap('settle_buyer',unfunded);
  await waitForSettlements(pic,swap,[unfunded],[stalled],'Fund');
  await start(c.token);
  await stop(c.icp);
  const collecting=await swap('settle_buyer',registered);
  await waitForSettlements(pic,swap,[registered],[collecting],'Collect');
  await start(c.icp);
  const cleared=[];
  for(const owner of rest) cleared.push(await swap('settle_buyer',owner));
  await waitForSettlements(pic,swap,rest,cleared);
  const collection=(await swap('settlement_status',collecting)).some.operation_id.some;
  const held=(await swap('payment',collection)).some;
  const request=['recover_settlement',collecting,collection,held.created_at_time];
  await assert.rejects(swap(...request),/still open/);
  await assert.rejects(gov(...request),/wrong role/);
  await assert.rejects(call('swap',Principal.anonymous(),...request),/authentication/);
  // An unrelated payment with an exact copy of the amount, fee, timestamp,
  // and memo must neither be credited nor obstruct the legitimate collection.
  const blob=IDL.Vec(IDL.Nat8);
  const arg=IDL.Record({from_subaccount:IDL.Opt(blob),
      to:IDL.Record({owner:IDL.Principal,subaccount:IDL.Opt(blob)}),
      amount:IDL.Nat,fee:IDL.Opt(IDL.Nat),memo:IDL.Opt(blob),created_at_time:IDL.Opt(IDL.Nat64)});
  const res=await pic.updateCall({sender:outsider,canisterId:c.icp,method:'icrc1_transfer',
    arg:IDL.encode([arg],[{from_subaccount:[],to:{owner:rest[0],subaccount:[]},
      amount:held.gross-held.fee,fee:[held.fee],memo:[held.memo],created_at_time:[held.created_at_time]}])});
  const [unrelated]=IDL.decode([IDL.Variant({Ok:IDL.Nat,Err:IDL.Reserved})],res);
  assert.ok('Ok' in unrelated);
  await assert.rejects(swap('reconcile_payment',collection,unrelated.Ok),/does not match/);
  for(let page=0;page<4;page++)
    await transferBatch(pic,Array.from({length:36},(_,i)=>[c.icp,outsider,rest[0],[],BigInt(1+i),c.icp_fee]));
  await advance(DAY);
  await pic.tick(80);
  const before=await swap('history_capacity',3);
  assert.equal((await swap('sale')).settled,2n);
  assert.equal((await gov('stats')).live,false);
  assert.equal(await balance(c.icp,c.governance),2n*(bid-c.icp_fee));
  const rows=[];
  for(const [owner,id,stage] of [[unfunded,stalled,'Fund'],[registered,collecting,'Collect']]) {
    const row=await inspectSettlement(swap,id,now);
    assert.equal(row.action,'FindReceipt');
    assert.equal(row.stage,stage);
    assert.equal(row.attempts,1);
    assert.equal(await swap('settle_buyer',owner),id);
    await assert.rejects(swap('resume_settlement',id),/retry expired/);
    assert.equal(await balance(c.icp,c.swap,await escrow(owner)),bid);
    const stake=await balance(c.token,c.governance,await gov('staking_account',owner));
    assert.equal(stake,stage==='Fund'?0n:c.pool/4n-c.token_fee);
    assert.equal((await gov('member',owner))?.some?.stake??0n,stake);
    rows.push(row);
    console.log(printSettlement(row));
  }
  const [fund,sweep]=rows;
  await assert.rejects(recoverReviewed(swap,{...fund,created:fund.created+1n},now),/changed/);
  await assert.rejects(swap('recover_settlement',stalled,collection,sweep.created),/operation changed/);
  await assert.rejects(swap('recover_settlement',collecting,collection,sweep.created+1n),/payment changed/);
  assert.deepEqual(await swap('history_capacity',3),before);
  // First pass must persist progress without renewing. A provider outage
  // on the next call must preserve the exact cursor, hold and history.
  const page=await recoverReviewed(swap,sweep,now);
  assert.equal(page.status,'Scanning');
  assert.ok(page.next_end>0n);
  assert.equal(page.block,null);
  assert.deepEqual((await swap('payment',collection)).some,held);
  const partial=await swap('history_capacity',3);
  assert.equal(partial.some.written,before.some.written+1n);
  assert.equal(partial.some.reserved,before.some.reserved);
  await stop(c.icp);
  await assert.rejects(recoverReviewed(swap,sweep,now),/unavailable/);
  assert.deepEqual(await swap('history_capacity',3),partial);
  assert.deepEqual((await swap('payment',collection)).some,held);
  await start(c.icp);
  // Tip growth cannot invalidate or extend an already anchored snapshot.
  await transfer(c.icp,outsider,registered,[],1n);
  const m=ctx.baseline.wire.recover_settlement;
  const replies=await submitBatch(pic,[outsider,registered].map(sender=>({
    canisterId:c.swap,sender,method:m.methodName,payload:m.encodeRequest(request.slice(1))
  })));
  const results=replies.map(bytes=>m.decodeResponse(bytes));
  assert.equal(results.filter(r=>r.ok?.status==='Renewed').length,1,JSON.stringify(results,(_,v)=>typeof v==='bigint'?String(v):v));
  assert.equal(results.filter(r=>r.err && /changed|advanced|awaiting/.test(r.err)).length,1);
  const paid=await recoverReviewed(swap,fund,now);
  assert.equal(paid.status,'Renewed');
  assert.ok(paid.block);
  await waitForSettlements(pic,swap,[unfunded,registered],[stalled,collecting]);
  for(const row of rows) {
    await assert.rejects(recoverReviewed(swap,row,now),/changed/);
    const p=(await swap('payment',row.operation)).some;
    assert.equal(p.attempts,2);
    assert.ok(p.block);
    assert.equal(p.last_attempt,p.created_at_time);
    assert.ok(p.created_at_time>=row.expires);
    assert.equal(Buffer.from(p.memo).toString('hex'),row.memo);
    assert.equal(p.gross,row===fund?c.pool/4n:bid);
    assert.equal(p.fee,row===fund?c.token_fee:c.icp_fee);
  }
  assert.equal((await swap('sale')).settled,4n);
  await swap('launch');
  assert.equal((await gov('stats')).live,true);
  assert.equal(await balance(c.icp,c.governance),c.cap-4n*c.icp_fee);
  assert.equal(await balance(c.token,c.swap),0n);
  assert.equal(await balance(c.token,c.governance),c.reserve);
  for(const owner of buyers) {
    assert.equal(await balance(c.icp,c.swap,await escrow(owner)),0n);
    const stake=await balance(c.token,c.governance,await gov('staking_account',owner));
    assert.equal(stake,c.pool/4n-c.token_fee);
    assert.equal((await gov('member',owner)).some.stake,stake);
  }
  const actions=[];
  for(let i=0n;;) {
    const history=await swap('history_page',3,i,16);
    for(const {block} of history.blocks) actions.push(block.disclosure.value.payload[5]);
    i+=BigInt(history.blocks.length);
    if(i===history.log_length) break;
    assert.ok(history.blocks.length);
  }
  assert.equal(actions.filter(k=>k===7).length,1);
  assert.equal(actions.filter(k=>k===8).length,2);
  assert.equal(actions.filter(k=>k===3).length,8);
  await checkClosedHistories(env,ctx.baseline,[['swap',3],['swap',2]]);
  console.log('After 24 hours both missing transfers posted once. All four buyers settled and governance activated.');
}

export async function seed(ctx) {
  const env=await setup(ctx,{count:4});
  const swap=(...args)=>env.call('swap',env.outsider,...args);
  const gov=(...args)=>env.call('governance',env.outsider,...args);
  await recoverInterrupted(ctx,env,swap,gov);
  const found=await archiveRecovery(ctx,true);
  console.log('Original receipts recovered with no new sends',found);
  return {renewed:2,...found};
}
