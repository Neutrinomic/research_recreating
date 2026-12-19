// A full Takt settlement queue must leave the next accepted bidder on
// the waiting list with their escrow and all four swap records intact.
import assert from 'node:assert/strict';
import {setup, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const count = 129;
  const {pic, config: c, buyers, outsider, sender, call, advance, transfer, balance} =
    await setup(ctx, {count, max_bid: UNIT, cap: BigInt(count) * UNIT});
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const history = async chain => (await swap('history_capacity', chain)).some;
  const settle = owner => swap('settle_buyer', owner);
  const group = buyers.slice(0, 128);
  const last = buyers[128];
  const escrow = [];
  await swap('open_sale');
  for (const owner of buyers) {
    const sub = await swap('deposit_subaccount', owner);
    escrow.push(sub);
    await transfer(c.icp, owner, c.swap, sub, UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), UNIT);
  }
  await pic.stopCanister({canisterId: c.token, sender});
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const owner of group) ids.push(await settle(owner));
  const blocked = await waitForSettlements(pic, swap, group, ids, 'Fund');
  const book = await swap('sale');
  const before = await swap('buyer', last);
  const saleLog = await history(2);
  const fundsLog = await history(3);
  assert.equal(book.settled, 0n);
  assert.equal(before.execution, null);
  assert.equal(before.accepted, UNIT);
  assert.equal(saleLog.reserved, 128n * 3n + 4n + 2n);
  assert.equal(fundsLog.written, 128n);
  assert.equal(fundsLog.reserved, 128n * 3n);
  assert.equal(await settle(group[0]), ids[0]);
  await assert.rejects(settle(last), /^Error: settle_buyer refused: settlement queue full$/);
  await assert.rejects(call('swap', last, 'refund'), /must be swept/);
  await assert.rejects(swap('launch'), /incomplete/);
  assert.deepEqual(await swap('buyer', last), before);
  assert.deepEqual(await swap('sale'), book);
  assert.deepEqual(await history(2), saleLog);
  assert.deepEqual(await history(3), fundsLog);
  assert.equal(await gov('member', last), null);
  assert.equal(await balance(c.icp, c.swap, escrow[128]), UNIT);
  assert.equal(await balance(c.icp, c.governance), 0n);

  await pic.startCanister({canisterId: c.token, sender});
  await advance(301n);
  assert.equal(await balance(c.token, c.swap), c.pool);
  await swap('resume_settlement', ids[0]);
  await waitForSettlements(pic, swap, [group[0]], [ids[0]]);
  const fresh = await settle(last);
  assert.equal(await settle(last), fresh);
  await waitForSettlements(pic, swap, [last], [fresh]);
  assert.equal((await history(3)).reserved, 127n * 3n);
  for (const id of ids.slice(1)) await swap('resume_settlement', id);
  ids.push(fresh);
  const completed = await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(new Set(completed.map(row => row.neuron)).size, count);
  const stake = c.pool / BigInt(count) - c.token_fee;
  const operations = new Set();
  for (const [i, owner] of buyers.entries()) {
    const buyer = await swap('buyer', owner);
    const member = (await gov('member', owner)).some;
    assert.equal(buyer.execution.some, ids[i]);
    assert.equal(member.id, completed[i].neuron);
    assert.equal(member.stake, stake);
    assert.equal(buyer.swept, true);
    assert.equal(buyer.sweep_operation.some, completed[i].operation_id.some);
    if (i < blocked.length) assert.equal(buyer.funding_operation.some, blocked[i].operation_id.some);
    operations.add(buyer.funding_operation.some);
    operations.add(buyer.sweep_operation.some);
    assert.equal(await balance(c.icp, c.swap, escrow[i]), 0n);
    assert.equal(await balance(c.token, c.governance, await gov('staking_account', owner)), stake);
  }
  assert.equal(operations.size, count * 2);
  assert.equal((await history(3)).reserved, 0n);
  assert.equal((await history(2)).reserved, 2n);
  assert.equal(await swap('launch'), null);
  assert.equal((await swap('sale')).phase, 'Live');
  assert.equal((await history(2)).reserved, 0n);
  const net = BigInt(count) * (UNIT - c.icp_fee);
  assert.equal((await gov('stats')).icp_treasury, net);
  assert.equal(await balance(c.icp, c.governance), net);
  assert.equal(await balance(c.token, c.swap), c.pool % BigInt(count));
  return {blocked: blocked.length, settled: completed.length, operations: operations.size};
}
