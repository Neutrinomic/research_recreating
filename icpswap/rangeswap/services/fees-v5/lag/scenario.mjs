// Compare identical local bridge setups at three explicitly chosen sample ages.
// No manual advance calls until the price-protected cycle is already over.
import assert from 'node:assert/strict';
import {fixture,nextBlock} from '../test/rehearse.mjs';
import {bytes} from '../../registry/test/wallet.mjs';
export {args} from '../../../test/chunked.mjs';

const MS = 1_000_000n;
const AGE = {fresh:2_000_000, expired:86_401_000, deposited:86_270_750};
const GAP = 60_250;
const mode = process.env.RANGESWAP_LAG_MODE;
assert.ok(Object.hasOwn(AGE,mode));

export async function seed(ctx) {
  const {pic,canisterId:self,baseline,call,sender} = ctx;
  const {a,b,pool,asPoolOwner:invoke} = await fixture(ctx);
  const fees = (name,...args)=>call(baseline,name,...args);
  const status = ()=>fees('status');
  const blocks = async()=>[await nextBlock(a),await nextBlock(b)];
  const wallets = async()=>[await a.balance(self),await b.balance(self)];
  const balances = async()=>[await a.balance(pool),await b.balance(pool)];
  const custody = async()=>(await fees('balances',0,0)).some;
  const receipt = async()=> {
    const rows = await fees('events',2,0n,8);
    assert.equal(rows.length,1);
    const [row] = rows;
    assert.deepEqual([row.id,row.stage,row.kind,row.route,row.side,row.choice,row.forced,row.allowance],
      [3n,6,2,0,0,0,false,false]);
    assert.deepEqual([row.amount,row.quoted_input,row.fee0,row.fee1],[100n,96n,2n,3n]);
    // Distinguish stale-price refusal from an empty route, deviation or zero minimum.
    assert.equal(row.reference,95n);
    assert.equal(row.quote,quote.gross);
    assert.ok(row.quote*10_000n>=row.reference*9_000n);
    assert.ok((row.quote*9_500n/10_000n)*94n/96n>0n);
    assert.equal((await status()).active.id,0n);
    return row;
  };
  const at = async ms=>{
    assert.ok(ms>await pic.getTime());
    await pic.setTime(ms);
    await pic.tick(40);
    return status();
  };
  const advanceClock = async()=>at((await pic.getTime())+GAP);
  assert.equal(await fees('configure',bytes(a.id),bytes(b.id),bytes(sender)),true);
  assert.equal(await fees('register',bytes(pool),bytes(a.id),bytes(b.id),3000,false,false,true),true);
  assert.equal(await invoke('set_fee_receiver',bytes(self)),true);
  const quote = await invoke('quote',true,96n);
  assert.equal(quote.used,96n);
  await a.mint(self,100n);
  const [debit,payout] = await blocks();
  const [left,right] = await balances();
  assert.deepEqual([left,right],[2996n,2996n]);
  assert.deepEqual(await wallets(),[100n,0n]);
  assert.deepEqual(await custody(),[100n,0n,0n,2n]);
  const {policy} = await status();
  assert.deepEqual([policy.delay,policy.max_age,policy.deviation,policy.slippage],
    [1800n,86400n,1000,500]);
  assert.equal(await fees('set_policy',{...policy,automatic:true,to_ics:true}),true);
  const first = await advanceClock();
  assert.deepEqual([first.phase,first.completed],[1,1n]);
  const {sampled} = await fees('route',0);
  assert.ok(sampled>0n);
  assert.equal((await advanceClock()).completed,2n);
  const delayed = await advanceClock();
  assert.deepEqual([delayed.phase,delayed.next_swap-delayed.last_icp],[2,1800n*1000n*MS]);
  assert.equal((await at(Number(delayed.next_swap/MS)+1)).phase,4);
  assert.equal((await fees('route',0)).sampled,sampled);
  const zero = Number(sampled/MS);
  const target = AGE[mode];
  const prepared = await at(zero+target);
  const age = now=>Number(now-sampled)/Number(MS);
  const close = (val,want)=>assert.ok(Math.abs(val-want)<1,String(val)+'ms vs '+want+'ms');
  let result;
  if (mode==='expired') {
    // All 100 atoms remain in the receiver. sent_amount can be a plan.
    result = await receipt();
    assert.equal(prepared.completed,3n);
    assert.deepEqual([result.code,result.sent_at,result.wallet_ok,result.deposited,
      result.output,result.paid,result.minimum],[3,0n,false,0n,0n,0n,0n]);
    assert.ok(age(result.started)>86_400_000);
    assert.deepEqual(await wallets(),[100n,0n]);
    assert.deepEqual(await custody(),[100n,0n,0n,2n]);
    assert.deepEqual(await balances(),[left,right]);
    assert.deepEqual(await blocks(),[debit,payout]);
    assert.equal((await advanceClock()).phase,0);
    assert.deepEqual(await blocks(),[debit,payout]);
  } else {
    assert.equal(prepared.completed,2n);
    const sent = prepared.active;
    close(age(sent.started),target);
    assert.deepEqual([sent.id,sent.stage,sent.wallet_ok,sent.wallet_block,sent.sent_amount],
      [3n,3,true,debit,98n]);
    assert.ok(sent.minimum>0n && age(sent.sent_at)<86_400_000);
    assert.deepEqual(await custody(),[0n,98n,0n,2n]);
    assert.deepEqual(await blocks(),[debit+1n,payout]);
    const submission = await at(zero+target+GAP);
    assert.equal(submission.active.stage,3);
    const credited = await at(zero+target+2*GAP);
    assert.deepEqual([credited.active.stage,credited.active.deposited],[4,94n]);
    assert.deepEqual(await custody(),[0n,2n,94n,2n]);
    const reviewed = await at(zero+target+3*GAP);
    if (mode==='deposited') {
      result = await receipt();
      close(age(result.completed),86_451_500);
      assert.equal(reviewed.completed,3n);
      assert.deepEqual([result.code,result.deposited,result.staged_residual,result.expires,
        result.output,result.paid,result.wallet_block],[3,94n,2n,0n,0n,0n,debit]);
      assert.deepEqual(await wallets(),[0n,0n]);
      assert.deepEqual(await custody(),[0n,2n,94n,2n]);
      assert.deepEqual(await balances(),[left+94n,right]);
      assert.deepEqual(await blocks(),[debit+2n,payout]);
      assert.equal((await advanceClock()).phase,0);
      assert.deepEqual(await custody(),[0n,2n,94n,2n]);
      // Claim the unchanged pool credit separately. No second funding or swap.
      assert.equal(await fees('set_policy',policy),true);
      assert.equal(await fees('request',1n,1,0,0,0n,0,0n,bytes(sender)),true);
      for (let i=0;i<8 && (await status()).completed<4n;i++) {
        await fees('advance');
        await pic.tick(8);
      }
      const [exit] = await fees('logs',3n,1);
      assert.deepEqual([exit.id,exit.kind,exit.code,exit.amount,exit.paid,exit.payout_block],
        [4n,1,0,94n,92n,debit+2n]);
      assert.deepEqual(await custody(),[92n,2n,0n,2n]);
      assert.deepEqual(await balances(),[left,right]);
      assert.deepEqual(await blocks(),[debit+3n,payout]);
      assert.deepEqual(await receipt(),result);
    } else {
      assert.equal(reviewed.active.stage,4);
      assert.ok(reviewed.active.expires>0n);
      for(let i=0;i<4;i++) await advanceClock();
      result = await receipt();
      assert.equal((await status()).phase,0);
      assert.deepEqual([result.code,result.deposited,result.staged_residual,result.payout_block],
        [0,94n,2n,payout]);
      assert.ok(result.minimum>0n && result.output>=result.minimum);
      assert.equal(result.paid,result.output-3n);
      assert.deepEqual(await wallets(),[0n,result.paid]);
      assert.deepEqual(await custody(),[0n,2n,0n,2n]);
      assert.deepEqual(await balances(),[left+94n,right-result.output]);
      assert.deepEqual(await blocks(),[debit+2n,payout+1n]);
    }
  }
  close(age(result.started),target);
  console.log('J19_LAG',JSON.stringify({mode,hash:baseline.wasmSha256,
    startMs:Math.round(age(result.started)),endMs:Math.round(age(result.completed)),
    code:result.code,quote:result.quote,deposited:result.deposited,paid:result.paid,
    custody:await custody(),blocks:[await nextBlock(a)-debit,await nextBlock(b)-payout]},
    (_,v)=>typeof v==='bigint'?String(v):v));
}
