// One Civic settlement crosses two separately observed, recoverable ledger
// outages. The lifecycle model sees Takt acceptance, while this adapter
// checks exact escrow, stake, identities and receipts using installed Wasm.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {setup, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const {pic, config: c, sender, buyers, call, transfer, balance, advance} =
    await setup(ctx, {count: 4});
  const swap = (...args) => call('swap', sender, ...args);
  const gov = (...args) => call('governance', sender, ...args);
  const start = canisterId => pic.startCanister({canisterId, sender});
  const stop = canisterId => pic.stopCanister({canisterId, sender});
  const bid = 3n * UNIT;
  const owner = buyers[0];
  const stake = await gov('staking_account', owner);
  const escrow = await swap('deposit_subaccount', owner);
  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp, buyer, c.swap, await swap('deposit_subaccount', buyer), bid);
    assert.equal(await call('swap', buyer, 'confirm_bid'), bid);
  }
  await stop(c.token);
  assert.equal(await swap('close_sale'), 'Committed');

  // Admit every buyer before advancing virtual time. The sale timer cannot
  // select a fresh buyer while the observed execution is recovering.
  const executions = [];
  for (const buyer of buyers) executions.push(await swap('settle_buyer', buyer));
  const [id] = executions;
  await waitForSettlements(pic, swap, buyers, executions, 'Fund');
  const checkpoints = [];
  async function observe(stage) {
    const [row] = await waitForSettlements(pic, swap, [owner], [id], stage);
    const buyer = await swap('buyer', owner);
    const member = (await gov('member', owner))?.some;
    const paid = (await swap('payment', row.operation_id.some)).some;
    assert.equal(buyer.execution.some, row.id);
    assert.equal(buyer.accepted, bid);
    assert.equal(member?.id ?? 0n, row.neuron);
    assert.equal(buyer.neuron, row.neuron);
    assert.equal(row.operation_id.some, paid.id);
    assert.equal(paid.failed, false);
    assert.equal(paid.block !== null, row.stage === 'Done');
    assert.equal(paid.gross, row.stage === 'Fund' ? c.pool / 4n : bid);
    assert.equal(paid.attempts, row.stage === 'Done' ? 2 : 1);
    const staked = await balance(c.token, c.governance, stake);
    assert.equal(staked, buyer.stake);
    assert.equal(staked, member?.stake ?? 0n);
    if (member) {
      assert.deepEqual(member.owner, row.owner);
      const funding = (await swap('payment', buyer.funding_operation.some)).some;
      assert.equal(typeof funding.block.some, 'bigint');
      assert.equal(funding.gross - funding.fee, staked);
      assert.deepEqual(funding.sub, stake);
      assert.deepEqual(paid.from, escrow);
      assert.notEqual(funding.id, paid.id);
    }
    const settled = buyer.swept;
    assert.equal((await swap('sale')).settled, settled ? 1n : 0n);
    if (settled) assert.equal(buyer.sweep_operation.some, paid.id);
    else await assert.rejects(swap('resume_settlement', id), /retry delay/);
    checkpoints.push({
      step: row.stage, execution: String(row.id), status: row.status,
      bid: Number(buyer.accepted), funded: buyer.funding_operation !== null,
      registered: !!member, swept: settled, stake: String(staked),
      escrow: Number(await balance(c.icp, c.swap, escrow)),
      treasury: Number(await balance(c.icp, c.governance)),
    });
  }
  await start(c.token);
  await observe('Fund');
  await stop(c.icp);
  await advance(360n);
  await swap('resume_settlement', id);
  await waitForSettlements(pic, swap, [owner], [id], 'Collect');
  await start(c.icp);
  await observe('Collect');
  await advance(360n);
  await swap('resume_settlement', id);
  await observe('Done');
  assert.equal(await swap('settle_buyer', owner), id);
  assert.equal((await gov('stats')).live, false);
  assert.equal(await balance(c.icp, c.swap, escrow), 0n);
  assert.equal(await balance(c.icp, c.governance), bid - c.icp_fee);
  assert.equal(await balance(c.token, c.governance, stake), c.pool / 4n - c.token_fee);
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow: 'civic.settlement', version: 1, execution: String(id), checkpoints,
    }), {flag: 'wx'});
  }
  return {id};
}
