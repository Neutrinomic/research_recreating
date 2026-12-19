// Run on a fresh four-buyer sale. A rejected destination must not consume
// a vote, a proposal fee hold, a history slot or either treasury's budget.
import assert from 'node:assert/strict';
import {setup, DAY} from './harness.mjs';
import {key, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const {pic, config:c, buyers, outsider, call, transfer, balance} = await setup(ctx, {count:4});
  const as = (who,...args) => call('governance',who,...args);
  const gov = (...args) => as(outsider,...args);
  const swap = (...args) => call('swap',outsider,...args);
  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount',owner), c.max_bid);
    assert.equal(await call('swap',owner,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const runs = [];
  for (const buyer of buyers) runs.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic, swap, buyers, runs);
  await swap('launch');

  const assets = [
    {icp:false, ledger:c.token, fee:c.token_fee, owner:buyers[0]},
    {icp:true, ledger:c.icp, fee:c.icp_fee, owner:buyers[1]},
  ];
  const propose = ({icp,owner,gross},recipient) => as(owner,'propose','Recipient validation',
      {tag:'Grant',value:{icp,recipient,gross}});
  const proposal = async id => (await gov('proposal',id)).some;
  // Ensure an ordinary external recipient can still receive both assets.
  for (const asset of assets) {
    asset.before = await balance(asset.ledger,outsider);
    asset.opening = await balance(asset.ledger,c.governance);
    asset.gross = asset.opening / 20n;
    asset.id = await propose(asset,outsider);
    assert.equal(await gov('continue_roll',asset.id,0n),4n);
    for (const voter of buyers) {
      if (voter !== asset.owner) await as(voter,'vote',asset.id,true);
    }
    asset.deadline = (await proposal(asset.id)).deadline;
  }
  assert.equal(assets[0].deadline,assets[1].deadline);
  await pic.setTime(Number(assets[0].deadline)*1000);
  await pic.tick(4);
  for (const {id} of assets) assert.equal(await gov('finalize',id),'Adopted');
  await pic.advanceTime(Number(DAY)*1000);
  await pic.tick(4);
  for (const {id,ledger,fee,before,opening,gross} of assets) {
    const run = await gov('execute_grant',id);
    for (let tick=0; tick<120; tick++) {
      if ((await gov('payment_status',run)).some.status !== 'Pending') break;
      await pic.tick(2);
    }
    const result = (await gov('payment_status',run)).some;
    assert.equal(result.status,'Confirmed');
    const receipt = (await gov('payment',result.operation_id)).some;
    assert.equal(key(receipt.ledger),key(ledger));
    assert.equal(key(receipt.to),key(outsider));
    assert.equal(receipt.block.some,result.block.some);
    assert.equal((await proposal(id)).status,'Executed');
    assert.equal(await gov('execute_grant',id),run);
    assert.equal(await balance(ledger,outsider),before+gross-fee);
    assert.equal(await balance(ledger,c.governance),opening-gross);
  }
  const snapshot = async () => Promise.all([
    gov('stats'), gov('ballot_capacity'), ...[1,3,4].map(chain => gov('history_capacity',chain)),
    ...assets.flatMap(({icp,owner,ledger}) => [
      gov('member',owner), gov('budget',icp), balance(ledger,c.governance),
    ]),
  ]);
  const before = await snapshot();
  let refused = 0;
  for (const asset of assets) {
    for (const role of ['governance','root','swap','icp','token']) {
      await assert.rejects(propose(asset,c[role]), /propose refused: .*recipient|propose refused: .*protected/,
        (asset.icp ? 'ICP' : 'CIV')+' grant to '+role);
      assert.deepEqual(await snapshot(),before);
      refused++;
    }
  }
  assert.equal(refused,10);
  console.log('External grants confirmed and protected destinations refused', {confirmed:2,refused});
  return {confirmed:2,refused};
}
