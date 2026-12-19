// Separate local capacity copy. Only two ticket holders and four ordinary
// Funds records fit. A buyer can lose admission even after a real transfer.
import assert from 'node:assert/strict';
import {UNIT,DAY} from '../harness.mjs';
import {ticketSetup} from '../tickets.mjs';
import {checkClosedHistories} from '../cert/history.mjs';
import {reachManualClose,waitForSettlements} from '../launch.mjs';
export {args} from '../harness.mjs';

async function run(ctx,commit){
  const e=await ticketSetup(ctx);
  const {buyers:[a,b,d,f,g,h],admin,act,issue,deposit,refund,open,pic,config:c}=e;
  await admin('open_sale');
  const first=await issue(a,UNIT);
  const second=await issue(b,UNIT);
  await assert.rejects(issue(d,UNIT),/ticket history reserved|capacity reached/);
  for(const who of [a,b,d])await deposit(who,UNIT);
  await e.advance(2n*DAY+61n);
  await pic.tick(12);
  assert.equal(await open(a),null);
  assert.equal(await open(b),null);
  await assert.rejects(act(a,'confirm_ticket',first.ticket_id),/changed/);
  await assert.rejects(act(b,'confirm_ticket',second.ticket_id),/changed/);
  const next=await issue(a,UNIT);
  assert.equal(next.ticket_id,2n);
  assert.deepEqual((await act(a,'notify_payment_failure',2n)).some,next);
  const winners=commit?[f,g,h]:[f];
  for(const who of winners){
    await deposit(who,UNIT);
    assert.equal(await act(who,'confirm_bid'),UNIT);
  }
  await reachManualClose(pic,c,admin);
  assert.equal(await admin('close_sale'),commit?'Committed':'Aborted');
  const room=async()=>(await admin('history_capacity',3)).some;
  const before=await room();
  assert.equal(before.remaining,250000n);
  // The committed sale still owes settlement. Once terminal, only
  // actual obligations need protection, so the extra refund can run.
  if(commit){
    await assert.rejects(act(d,'refund'),/history space reserved/);
    assert.deepEqual(await room(),before);
    assert.equal(await e.held(d),UNIT);
  }
  const receipts=new Set([await refund(a,UNIT),await refund(b,UNIT)]);
  assert.equal(receipts.size,2);
  assert.equal((await room()).remaining,249996n);
  assert.equal(await e.held(d),UNIT);
  if(commit){
    const runs=[];
    for(const who of winners)runs.push(await admin('settle_buyer',who));
    await waitForSettlements(pic,admin,winners,runs);
    await admin('launch');
    assert.equal((await admin('sale')).phase,'Live');
  }else{
    await refund(f,UNIT);
  }
  receipts.add(await refund(d,UNIT));
  assert.equal(receipts.size,3);
  assert.equal(await e.held(d),0n);
  await checkClosedHistories(e,ctx.baseline,[['swap',2],['swap',3]]);
  return {protected:2,ordinary:1,held:0,winners:winners.length};
}
export async function seed(ctx){
  const result={committed:await run(ctx,true),aborted:await run(ctx,false)};
  console.log('Protected ticket refunds',JSON.stringify(result));
  return result;
}
