// The same owner must retain the right bid, staking account and frozen voting
// power when registration order differs from sale rank. The two histories
// have identical deposits, total votes and supporter count. Which second
// owner says Yes determines whether the first ICP grant may be paid.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const key = p => Buffer.from(p.toUint8Array?.() ?? p).toString('hex');
const subaccount = (domain, owner) => createHash('sha256')
  .update('civic/' + domain + '/v1\0').update(owner.toUint8Array()).digest();

async function exercise(ctx, approved) {
  const {config: c, pic, buyers, outsider, call, balance, transfer, advance} =
    await setup(ctx, {count: 3, min_buyers: 2n, min_bid: UNIT, max_bid: 5n * UNIT,
      cap: 9n * UNIT, pool: 180n * UNIT});
  const swap = (...args) => call('swap', outsider, ...args);
  const as = (owner, ...args) => call('governance', owner, ...args);
  const read = (...args) => as(outsider, ...args);
  const member = async owner => (await read('member', owner)).some;
  const treasury = () => balance(c.icp, c.governance);
  const recipient = () => balance(c.icp, outsider);
  const before = await recipient();
  const deposits = [6n * UNIT, 3n * UNIT, 2n * UNIT];
  const accepted = [5n * UNIT, 3n * UNIT, UNIT];
  const wallets = await Promise.all(buyers.map(p => balance(c.icp, p)));
  const escrows = buyers.map(p => subaccount('swap', p));
  const accounts = buyers.map(p => subaccount('stake', p));
  const stakes = accepted.map(bid => c.pool * bid / c.cap - c.token_fee);
  const opening = c.cap - 3n * c.icp_fee;
  const gross = opening / 20n;
  // Compare exact e8s arithmetic with the bounded LaunchVote projection.
  assert.deepEqual(stakes, [999999n, 599999n, 199999n].map(n => n * 10000n));
  assert.equal(opening, 1799940n * 500n);
  assert.equal(gross, 89997n * 500n);

  const blocks = new Set();
  const operations = new Set();
  async function checkReceipt(role, id, ledger, from, to, sub, amount) {
    const service = role === 'swap' ? swap : read;
    const payment = (await service('payment', id)).some;
    assert.equal(payment.id, id);
    assert.equal(payment.failed, false);
    assert.equal(payment.attempts, 1);
    assert.equal(key(payment.sender), key(c[role]));
    assert.equal(key(payment.ledger), key(ledger));
    assert.equal(key(payment.from), key(from));
    assert.equal(key(payment.to), key(to));
    assert.equal(key(payment.sub), key(sub));
    assert.equal(payment.gross, amount);
    assert.equal(payment.fee, ledger === c.icp ? c.icp_fee : c.token_fee);
    const block = payment.block.some;
    assert.equal(await service('reconcile_payment', id, block), block);
    assert.ok(!blocks.has(key(ledger) + '/' + block));
    blocks.add(key(ledger) + '/' + block);
    assert.ok(!operations.has(role + '/' + id));
    operations.add(role + '/' + id);
    return block;
  }
  async function complete(service, id) {
    for (let i = 0; i < 120; i++) {
      await pic.tick(4);
      const p = (await service('payment_status', id)).some;
      assert.equal(p.id, id);
      if (p.status === 'Pending') continue;
      assert.equal(p.status, 'Confirmed');
      return p;
    }
    assert.fail('payment did not complete');
  }

  await swap('open_sale');
  for (const [i, owner] of buyers.entries()) {
    assert.equal(key(await swap('deposit_subaccount', owner)), key(escrows[i]));
    assert.equal(key(await read('staking_account', owner)), key(accounts[i]));
    await transfer(c.icp, owner, c.swap, escrows[i], deposits[i]);
    assert.equal(await call('swap', owner, 'confirm_bid'), accepted[i]);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  await assert.rejects(call('swap', buyers[2], 'refund'), /must be swept/);
  const order = [2, 0, 1];
  const neurons = [];
  let net = 0n;
  for (const [rank, i] of order.entries()) {
    const owner = buyers[i];
    const id = await swap('settle_buyer', owner);
    const [done] = await waitForSettlements(pic, swap, [owner], [id]);
    const buyer = await swap('buyer', owner);
    const n = await member(owner);
    assert.equal(n.id, BigInt(rank + 1));
    assert.equal(key(n.owner), key(owner));
    assert.equal(n.id, done.neuron);
    assert.equal(n.id, buyer.neuron);
    assert.equal(buyer.execution.some, id);
    assert.equal(buyer.accepted, accepted[i]);
    assert.equal(buyer.sweep_operation.some, done.operation_id.some);
    assert.equal(buyer.stake, stakes[i]);
    assert.equal(n.stake, stakes[i]);
    assert.equal(n.delay, YEAR);
    assert.equal(n.unlock, 0n);
    assert.equal(await balance(c.token, c.governance, accounts[i]), stakes[i]);
    assert.equal(await balance(c.icp, c.swap, escrows[i]), deposits[i] - accepted[i]);
    await checkReceipt('swap', buyer.funding_operation.some, c.token, [], c.governance,
      accounts[i], stakes[i] + c.token_fee);
    await checkReceipt('swap', buyer.sweep_operation.some, c.icp, escrows[i],
      c.governance, [], accepted[i]);
    net += accepted[i] - c.icp_fee;
    assert.equal(await treasury(), net);
    assert.equal((await read('stats')).live, false);
    neurons[i] = n;
  }
  assert.equal(await balance(c.token, c.swap), 0n);
  assert.equal(await swap('launch'), null);
  const stats = await read('stats');
  assert.equal(stats.live, true);
  assert.equal(stats.neurons, 3n);
  assert.equal(stats.icp_treasury, opening);
  assert.equal((await swap('sale')).allocated, c.pool);

  for (const [i, owner] of buyers.entries()) {
    const surplus = deposits[i] - accepted[i];
    if (surplus > 0n) {
      const paid = await complete(swap, await call('swap', owner, 'refund'));
      const row = await swap('buyer', owner);
      assert.equal(paid.operation_id, row.refund_operation.some);
      assert.equal(row.last_refund, surplus - c.icp_fee);
      assert.equal(paid.block.some, await checkReceipt('swap', paid.operation_id, c.icp,
        escrows[i], owner, [], surplus));
    }
    assert.equal(await balance(c.icp, c.swap, escrows[i]), 0n);
    assert.equal(await balance(c.icp, owner),
      wallets[i] - accepted[i] - c.icp_fee * (surplus ? 2n : 1n));
    await assert.rejects(call('swap', owner, 'refund'), /above fee/);
  }
  assert.equal(await treasury(), opening);
  assert.equal((await swap('payments', 1n, 64)).length, 8);
  assert.equal(blocks.size, 8);
  const budget = () => read('budget', true);
  assert.equal((await budget()).single, gross);
  const [a, b, d] = buyers;
  const propose = debit => as(a, 'propose', 'First ICP allocation',
    {tag: 'Grant', value: {icp: true, recipient: outsider, gross: debit}});
  await assert.rejects(propose(gross + 1n), /5%/);
  const id = await propose(gross);
  assert.equal(id, 1n);
  const proposal = async () => (await read('proposal', id)).some;
  const initial = await proposal();
  assert.equal(initial.proposer, neurons[0].id);
  assert.equal(initial.action.tag, 'Grant');
  assert.equal(initial.action.value.gross, gross);
  assert.equal(key(initial.action.value.recipient), key(outsider));
  assert.equal(initial.action.value.icp, true);
  assert.equal((await member(a)).held, initial.fee);
  await as(d, 'extend_delay', 8n * YEAR);
  assert.equal(await read('continue_roll', id, 0n), 3n);
  const power = neurons.map(n => {
    const base = n.stake + n.stake * n.delay / (8n * YEAR);
    return base + base * (initial.created - n.since) / (16n * YEAR);
  });
  assert.deepEqual(power, [8999991n, 5399991n, 1799991n].map(n => n * 1250n));
  const current = await read('voting_power', neurons[2].id);
  assert.ok(current > power[2]);
  assert.ok((power[0] + current) * 33n > power[1] * 67n,
    'using new weight would reverse the rejected vote');
  assert.equal((await proposal()).yes, power[0]);
  await assert.rejects(as(a, 'vote', id, false), /already voted/);
  await as(b, 'vote', id, approved);
  await as(d, 'vote', id, !approved);
  const ballots = await read('ballots', id, 0n, 3);
  assert.equal(ballots.length, 3);
  for (const [rank, i] of order.entries()) {
    const ballot = ballots[rank];
    assert.equal(ballot.id, neurons[i].id);
    assert.equal(key(ballot.owner), key(buyers[i]));
    assert.equal(ballot.power, power[i]);
    assert.equal(ballot.vote, i === (approved ? 2 : 1) ? 2 : 1);
    assert.equal(ballot.copied, false);
  }
  const voted = await proposal();
  assert.equal(voted.status, 'Open');
  assert.equal(voted.supporters, 2n);
  assert.equal(voted.yes, power[0] + power[approved ? 1 : 2]);
  assert.equal(voted.no, power[approved ? 2 : 1]);
  assert.equal(voted.total, voted.yes + voted.no);
  assert.equal(voted.yes * 100n > 67n * voted.total, approved);
  await pic.setTime(Number(voted.deadline) * 1000);
  assert.equal(await read('finalize', id), approved ? 'Adopted' : 'Rejected');
  assert.equal((await member(a)).held, 0n);
  assert.equal((await member(a)).fees, approved ? 0n : initial.fee);
  const execute = () => read('execute_grant', id);
  if (approved) await assert.rejects(execute(), /timelock/);
  await advance(DAY + 1n);
  if (approved) {
    const execution = await execute();
    const paid = await complete(read, execution);
    assert.equal(await as(d, 'execute_grant', id), execution);
    assert.equal(paid.block.some, await checkReceipt('governance', paid.operation_id,
      c.icp, [], outsider, [], gross));
    const grant = (await read('grant', id)).some;
    assert.equal(grant.status, 'Confirmed');
    assert.equal(grant.execution, execution);
    assert.equal(grant.operation_id.some, paid.operation_id);
    assert.equal(grant.block.some, paid.block.some);
    assert.equal((await proposal()).status, 'Executed');
  } else {
    await assert.rejects(execute(), /no execution authority/);
    assert.equal(await read('grant', id), null);
  }
  assert.equal((await read('payments', 1n, 64)).length, approved ? 1 : 0);
  assert.equal(await treasury(), opening - (approved ? gross : 0n));
  assert.equal(await recipient(), before + (approved ? gross - c.icp_fee : 0n));
  assert.equal((await budget()).spent, approved ? gross : 0n);
  assert.equal((await budget()).reserved, 0n);
  assert.equal(await balance(c.token, c.governance), c.reserve);
  for (const [i, owner] of buyers.entries()) {
    assert.equal((await member(owner)).stake, stakes[i]);
    assert.equal(await balance(c.token, c.governance, accounts[i]), stakes[i]);
  }
  return {outcome: (await proposal()).status, verifiedReceipts: blocks.size};
}

export async function seed(ctx) {
  return [await exercise(ctx, false), await exercise(ctx, true)];
}
