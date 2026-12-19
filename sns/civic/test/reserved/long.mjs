// The reduced capacity candidate uses the exact same setup through record six.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {launch,snapshot} from '../sns-rewards.mjs';
import {paid} from '../merge.mjs';
import {transferBatch,submitBatch} from '../launch.mjs';
import {checkClosedHistories} from '../cert/history.mjs';
import {DAY,UNIT} from '../harness.mjs';
export {args} from '../harness.mjs';

export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {config:c,pic,sender,buyers:[a,b,d,f],id,advance,balance,supply,read,as}=env;
  const stop=canisterId=>pic.stopCanister({canisterId,sender});
  const start=canisterId=>pic.startCanister({canisterId,sender});
  const quota=async()=>(await read('history_capacity',3)).some;
  const row=async who=>(await read('get_neuron',id(who))).some;
  for(const buyer of env.buyers) await as(buyer,'start_dissolving');
  await advance(366n*DAY);
  await paid(env,await as(d,'disburse'));
  assert.equal((await quota()).written,2n);
  async function block(owner) {
    await stop(c.token);
    const run=await as(owner,'disburse');
    const flow=await paid(env,run,'Blocked');
    const payment=(await read('payment',flow.operation_id)).some;
    await start(c.token);
    return {owner,run,payment};
  }
  const posted=await block(b);
  await stop(c.governance);
  const saved=await snapshot(env,'take_canister_snapshot');
  const [{id:point}]=IDL.decode([IDL.Record({id:IDL.Vec(IDL.Nat8)})],saved);
  await start(c.governance);
  await advance(360n);
  await read('resume_payment',posted.run);
  const original=(await paid(env,posted.run)).block.some;
  await stop(c.governance);
  await snapshot(env,'load_canister_snapshot',point);
  await snapshot(env,'delete_canister_snapshot',point);
  await start(c.governance);
  const unsent=await block(a);
  await advance(DAY);
  for(let j=0;j<250;j++) await transferBatch(pic,Array.from({length:40},(_,k)=>
    [c.token,d,f,[],1n+BigInt(j*40+k),c.token_fee]));
  const before=await quota();
  assert.equal(before.written,4n);
  assert.equal(before.reserved,2n);
  assert.equal(before.remaining,249994n);
  const issued=await supply();
  const paidB=await balance(c.token,b);
  const check=({owner,payment:p})=>as(owner,'recover_withdrawal',p.id,p.created_at_time);
  // Examine both operations before either terminal record consumes its reservation.
  for(const job of [posted,unsent]) {
    const first=await check(job);
    assert.equal(first.status,'Scanning');
    assert.ok(first.next_end>0n);
    assert.deepEqual(await quota(),before);
    await paid(env,job.run,'Blocked');
  }
  await stop(c.token);
  await assert.rejects(check(unsent),/unavailable/);
  await start(c.token);
  assert.deepEqual(await quota(),before);
  await assert.rejects(as(f,'recover_withdrawal',unsent.payment.id,unsent.payment.created_at_time),/owner/);
  const method=ctx.baseline.wire.recover_withdrawal;
  for(let turn=2;turn<79;turn++) {
    for(const job of [posted,unsent]) {
      const expected=original+10001n-128n*BigInt(turn);
      let result;
      if(turn===3 || turn===77) {
        const {owner,payment:p}=job;
        const replies=await submitBatch(pic,[0,1].map(()=>({
          canisterId:c.governance,sender:owner,method:method.methodName,
          payload:method.encodeRequest([p.id,p.created_at_time])})));
        const results=replies.map(bytes=>method.decodeResponse(bytes));
        const wins=results.filter(r=>r.ok);
        assert.equal(wins.length,1);
        assert.equal(results.filter(r=>r.err && /changed/.test(r.err)).length,1);
        result=wins[0].ok;
      } else result=await check(job);
      assert.equal(result.status,'Scanning');
      assert.equal(result.next_end,expected);
    }
    assert.deepEqual(await quota(),before);
  }
  const found=await check(posted);
  assert.equal(found.status,'Receipt');
  assert.equal(found.block.some,original);
  assert.equal((await paid(env,posted.run)).block.some,original);
  assert.equal(await balance(c.token,b),paidB);
  assert.equal((await row(b)).stake,0n);
  assert.equal(await supply(),issued);
  assert.equal((await quota()).reserved,1n);
  await assert.rejects(as(f,'disburse_neuron',id(f),{some:5n*UNIT},0n,null),/history capacity/);
  const wallet=await balance(c.token,f),stake=(await row(f)).stake;
  await paid(env,await as(f,'disburse'));
  assert.equal(await balance(c.token,f),wallet+stake-c.token_fee);
  await transferBatch(pic,Array.from({length:36},(_,k)=>[c.token,d,f,[],10001n+BigInt(k),c.token_fee]));
  const result=await check(unsent);
  assert.equal(result.status,'Released');
  assert.equal(result.block,null);
  await paid(env,unsent.run,'Declined');
  await assert.rejects(check(unsent),/review/);
  assert.equal((await row(a)).withdrawing,false);
  assert.equal((await row(a)).stake,stake);
  assert.equal(await balance(c.token,a),0n);
  assert.equal(await balance(c.token,c.governance,(await read('neuron_account',id(a))).some),stake);
  assert.equal(await supply(),issued-37n*c.token_fee);
  assert.equal((await quota()).reserved,0n);
  assert.equal((await quota()).written,8n);
  await assert.rejects(as(a,'disburse_neuron',id(a),null,0n,null),/stale/);
  await paid(env,await as(a,'disburse_neuron',id(a),null,1n,null));
  assert.equal(await balance(c.token,a),stake-c.token_fee);
  assert.equal((await row(a)).stake,0n);
  assert.equal(await supply(),issued-38n*c.token_fee);
  assert.equal((await quota()).written,10n);
  assert.equal((await quota()).reserved,0n);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('10,000 transfers, 79 rounds and four concurrent pairs. Six ordinary slots consumed. Recovered both withdrawals with no intermediate journal record. Both final exits paid once.');
  return {held:0,settled:3};
}
