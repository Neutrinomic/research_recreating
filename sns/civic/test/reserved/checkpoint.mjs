// Two durable cursors precede the exhausted quota. Continue from exactly
// that frontier through an archive, a concurrent request and an outage.
import assert from 'node:assert/strict';
import {launch} from '../sns-rewards.mjs';
import {paid} from '../merge.mjs';
import {transferBatch,submitBatch} from '../launch.mjs';
import {checkClosedHistories} from '../cert/history.mjs';
import {DAY} from '../harness.mjs';
export {args} from '../harness.mjs';

export async function seed(ctx) {
  const env=await launch(ctx,{count:4,archive:true});
  const {config:c,pic,sender,buyers:[a,b,d],id,advance,balance,supply,read,as}=env;
  const quota=async()=>(await read('history_capacity',3)).some;
  const row=async who=>(await read('get_neuron',id(who))).some;
  for(const buyer of [a,d]) await as(buyer,'start_dissolving');
  await advance(366n*DAY);
  await paid(env,await as(d,'disburse'));
  const principal=(await row(a)).stake;
  await pic.stopCanister({canisterId:c.token,sender});
  const run=await as(a,'disburse');
  const held=await paid(env,run,'Blocked');
  const p=(await read('payment',held.operation_id)).some;
  await pic.startCanister({canisterId:c.token,sender});
  await advance(DAY);
  for(let j=0;j<12;j++){
    await transferBatch(pic,Array.from({length:36},(_,k)=>
      [c.token,d,b,[],1n+BigInt(j*36+k),c.token_fee]));
    await pic.tick(10);
  }
  const issued=await supply();
  assert.equal((await quota()).written,3n);
  const check=()=>as(a,'recover_withdrawal',p.id,p.created_at_time);
  let page=await check();
  assert.equal(page.status,'Scanning');
  assert.equal((await quota()).written,4n);
  const first=page.next_end;
  page=await check();
  assert.equal(page.status,'Scanning');
  assert.equal(page.next_end,first-128n);
  const full=await quota();
  assert.equal(full.written,5n);
  assert.equal(full.reserved,1n);
  const method=ctx.baseline.wire.recover_withdrawal;
  const replies=await submitBatch(pic,[0,1].map(()=>({
    canisterId:c.governance,sender:a,method:method.methodName,
    payload:method.encodeRequest([p.id,p.created_at_time])})));
  const both=replies.map(bytes=>method.decodeResponse(bytes));
  const ok=both.filter(r=>r.ok);
  assert.equal(ok.length,1);
  assert.equal(both.filter(r=>r.err && /changed/.test(r.err)).length,1);
  assert.equal(ok[0].ok.status,'Scanning');
  assert.equal(ok[0].ok.next_end,first-256n);
  assert.deepEqual(await quota(),full);
  await pic.stopCanister({canisterId:c.token,sender});
  await assert.rejects(check(),/unavailable/);
  await pic.startCanister({canisterId:c.token,sender});
  await assert.rejects(as(b,'recover_withdrawal',p.id,p.created_at_time),/owner/);
  assert.deepEqual(await quota(),full);
  assert.equal((await check()).status,'Released');
  await paid(env,run,'Declined');
  assert.equal((await quota()).written,6n);
  assert.equal((await quota()).reserved,0n);
  assert.equal((await row(a)).stake,principal);
  assert.equal(await supply(),issued);
  await paid(env,await as(a,'disburse'));
  assert.equal(await balance(c.token,a),principal-c.token_fee);
  assert.equal((await row(a)).stake,0n);
  assert.equal(await supply(),issued-c.token_fee);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('Verified 2 durable checkpoints, 1 cached page, 1 decline and 1 fresh payout.');
  return {durable:2,cached:1,held:0,paid:1};
}
