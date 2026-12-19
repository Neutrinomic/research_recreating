// A helper who did not place any bids discovers the blocked executions
// across two pages. No private journal, privileged method or new debit.
import assert from 'node:assert/strict';
import {setup, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {settlementPage,continueReviewed,printSettlement} from '../examples/settlement-help.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const {config:c,pic,sender,buyers,outsider,call,transfer,advance,balance}=await setup(ctx,{count:4});
  const swap=(...args)=>call('swap',outsider,...args);
  const gov=(...args)=>call('governance',outsider,...args);
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  const [unfunded,done,collecting,other]=buyers;
  const escrow=owner=>swap('deposit_subaccount',owner);
  const stop=canisterId=>pic.stopCanister({canisterId,sender});
  const start=canisterId=>pic.startCanister({canisterId,sender});
  const settle=owner=>swap('settle_buyer',owner);
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await escrow(buyer),3n*UNIT);
    assert.equal(await call('swap',buyer,'confirm_bid'),3n*UNIT);
  }
  await stop(c.token);
  assert.equal(await swap('close_sale'),'Committed');
  const fund=await settle(unfunded);
  await waitForSettlements(pic,swap,[unfunded],[fund],'Fund');
  await start(c.token);
  await stop(c.icp);
  const collect=await settle(collecting);
  await waitForSettlements(pic,swap,[collecting],[collect],'Collect');
  await start(c.icp);
  await waitForSettlements(pic,swap,[done,other],[await settle(done),await settle(other)]);
  async function report() {
    const first=await settlementPage(swap,now,0n,2);
    assert.equal(first.next,2n);
    const last=await settlementPage(swap,now,first.next,2);
    assert.equal(last.next,null);
    const rows=[...first.review,...last.review];
    for(const row of rows) console.log(printSettlement(row));
    return rows;
  }
  const early=await report();
  assert.deepEqual(early.map(r=>r.action),['Wait','Wait']);
  const before=await swap('history_capacity',3);
  await assert.rejects(continueReviewed(swap,early[0],now),/No safe/);
  await assert.rejects(settlementPage(gov,now),/Swap canister/);
  await advance(22n*3600n);
  const rows=await report();
  assert.deepEqual(rows.map(r=>r.execution),[fund,collect]);
  assert.deepEqual(rows.map(r=>r.action),['SameDebit','SameDebit']);
  await assert.rejects(continueReviewed(swap,{...rows[0],operation:rows[1].operation},now),/changed/);
  assert.deepEqual(await swap('history_capacity',3),before);
  for(const row of rows) {
    await continueReviewed(swap,row,now);
    await assert.rejects(continueReviewed(swap,row,now),/changed/);
  }
  await waitForSettlements(pic,swap,[unfunded,collecting],[fund,collect]);
  assert.deepEqual(await report(),[]);
  for(const row of rows) {
    const p=(await swap('payment',row.operation)).some;
    assert.equal(p.attempts,2);
    assert.equal(Buffer.from(p.memo).toString('hex'),row.memo);
    assert.ok(p.block);
  }
  await swap('launch');
  assert.equal((await gov('stats')).live,true);
  assert.equal(await balance(c.icp,c.governance),c.cap-4n*c.icp_fee);
  for(const owner of buyers) {
    assert.equal(await balance(c.icp,c.swap,await escrow(owner)),0n);
    const stake=await balance(c.token,c.governance,await gov('staking_account',owner));
    assert.equal(stake,c.pool/4n-c.token_fee);
    assert.equal((await gov('member',owner)).some.stake,stake);
  }
  console.log('Both interrupted transfers recovered and governance activated.');
  return {settled:4,continued:2};
}
