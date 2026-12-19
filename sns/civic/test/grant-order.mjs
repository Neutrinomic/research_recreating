// Two five-percent grants and a later approval with one day of overlap.
// The later grant can wait for the first charge to age out. The older
// grant expires exactly at that boundary, so letting the later one race
// for the last allowance would discard a valid decision.
import assert from 'node:assert/strict';
import {setup, DAY} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const {pic, config:c, buyers, outsider, call, transfer, balance, advance}=await setup(ctx,{count:4});
  const [a,b,d,e]=buyers;
  const swap=(...args)=>call('swap',outsider,...args);
  const as=(who,...args)=>call('governance',who,...args);
  const gov=(...args)=>as(outsider,...args);
  const proposal=async id=>(await gov('proposal',id)).some;
  for(const name of ['root','swap','governance']) {
    assert.equal(await call(name,outsider,'role'),name);
    if(name!=='swap') await assert.rejects(call(name,outsider,'deposit_subaccount',a),/wrong Civic query role/);
    if(name!=='governance') await assert.rejects(call(name,outsider,'staking_account',a),/wrong Civic query role/);
  }
  assert.equal(await swap('residue_execution'),null);
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),c.max_bid);
    assert.equal(await call('swap',buyer,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const runs=[];
  for(const buyer of buyers) runs.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers,runs);
  await swap('launch');
  const gross=c.reserve/20n;
  const file=async (owner,recipient)=>{
    const id=await as(owner,'propose','Overlapping grant',{tag:'Grant',value:{icp:false,recipient,gross}});
    await gov('continue_roll',id,0n);
    for(const who of buyers) if(who!==owner) await as(who,'vote',id,true);
    return id;
  };
  const at=async second=>{
    await pic.setTime(Number(second)*1000);
    await pic.tick(6);
    assert.equal(BigInt(Math.floor(await pic.getTime()/1000)),second);
  };
  const pay=async (id,to)=>{
    const run=await gov('execute_grant',id);
    for(let i=0;i<60;i++) {
      const row=(await gov('payment_status',run)).some;
      if(row.status==='Confirmed') {
        assert.equal(await balance(c.token,to),gross-c.token_fee);
        const item=(await gov('grant',id)).some;
        assert.equal(item.block.some,row.block.some);
        return item;
      }
      assert.equal(row.status,'Pending');
      await pic.tick(4);
    }
    assert.fail('grant did not settle');
  };
  const first=await file(a,d), older=await file(b,e);
  // Two maximum requests cannot stop a third, independent proposal.
  // Leave the alternative without a second supporter to prove it reserves nothing.
  const alternative=await as(d,'propose','Competing use',{tag:'Grant',value:{icp:false,recipient:b,gross}});
  await gov('continue_roll',alternative,0n);
  assert.equal((await gov('budget',false)).reserved,0n);
  await advance(5n*DAY+1n);
  for(const id of [first,older]) assert.equal(await gov('finalize',id),'Adopted');
  assert.equal(await gov('finalize',alternative),'Rejected');
  const expires=(await proposal(older)).decided+8n*DAY;
  await advance(DAY);
  const prior=await pay(first,d);
  assert.equal(prior.confirmed+7n*DAY,expires);
  const later=await file(a,outsider);
  await advance(5n*DAY+1n);
  assert.equal(await gov('finalize',later),'Adopted');
  await advance(DAY);
  assert.equal((await gov('budget',false)).spent,gross);
  await assert.rejects(pay(later,outsider),/earlier grant/);
  assert.equal(await gov('grant',later),null);
  assert.equal(await balance(c.token,outsider),0n);
  const second=await pay(older,e);
  await assert.rejects(pay(later,outsider),/rolling seven-day treasury cap/);
  await at(expires);
  const third=await pay(later,outsider);
  assert.equal(new Set([prior,second,third].map(p=>p.block.some)).size,3);
  assert.equal((await gov('budget',false)).spent,2n*gross);
  assert.equal(await balance(c.token,c.governance),c.reserve-3n*gross);
  for(const id of [first,older,later]) assert.equal((await proposal(id)).status,'Executed');
  console.log('Older approval protected. All three grants paid once inside their respective windows.');
  return {overlap:true,executed:3};
}
