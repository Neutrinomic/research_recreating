// A buyer pauses an unlock and resumes it later. A second member stakes
// the minimum, loses a proposal and must still be able to withdraw.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const MINIMUM = 10n * UNIT;
const motion = {tag: 'Motion', value: null};

export async function seed(ctx) {
  const {pic, config: c, buyers, outsider: small, sender, call, transfer, balance, advance} =
    await setup(ctx, {count: 4});
  const [donor, large, first, second] = buyers;
  assert.equal(new Set([sender, ...buyers, small].map(p => p.toText())).size, 6);
  const swap = (...args) => call('swap', small, ...args);
  const as = (who, ...args) => call('governance', who, ...args);
  const read = (...args) => as(first, ...args);
  const member = async who => (await read('member', who)).some;
  const wallet = who => balance(c.token, who);
  const vault = async who => balance(c.token, c.governance, await read('staking_account', who));
  const now = async () => BigInt(Math.floor(await pic.getTime() / 1000));
  const proposal = async id => (await read('proposal', id)).some;
  const disburse = who => as(who, 'disburse');
  const history = async domain => (await read('history_capacity', domain)).some;
  const blocks = new Set();

  async function wait(id, expected) {
    for (let round = 0; round < 120; round++) {
      const row = (await read('payment_status', id)).some;
      assert.equal(row.id, id);
      if (row.status === expected) return row;
      assert.equal(row.status, 'Pending');
      await pic.tick(4);
    }
    assert.fail('payment ' + id + ' did not reach ' + expected);
  }

  async function receipt(who, id, stage, generation, gross) {
    const row = await wait(id, 'Confirmed');
    const exit = (await read('stake_exit', who)).some;
    const payment = (await read('payment', row.operation_id)).some;
    assert.equal(exit.execution, id);
    assert.equal(exit.operation_id, row.operation_id);
    assert.equal(exit.stage, stage);
    assert.equal(exit.generation, generation);
    assert.deepEqual(exit.block, row.block);
    assert.deepEqual(payment.block, row.block);
    assert.equal(typeof row.block.some, 'bigint');
    assert.ok(!blocks.has(row.block.some), 'each exit leg has its own CIV receipt');
    blocks.add(row.block.some);
    assert.equal(key(payment.to), key(stage === 'Fees' ? c.governance : who));
    assert.equal(key(payment.from), key(await read('staking_account', who)));
    assert.equal(key(payment.ledger), key(c.token));
    assert.equal(payment.gross, gross);
    assert.equal(payment.fee, c.token_fee);
    return payment;
  }

  async function publish(who, title, action = motion) {
    const id = await as(who, 'propose', title, action);
    const p = await proposal(id);
    if (p.status === 'Building') await read('continue_roll', id, p.cursor);
    assert.equal((await proposal(id)).status, 'Open');
    return id;
  }

  await swap('open_sale');
  for (const who of buyers) {
    await transfer(c.icp, who, c.swap, await swap('deposit_subaccount', who), 3n * UNIT);
    assert.equal(await call('swap', who, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const who of buyers) ids.push(await swap('settle_buyer', who));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  const allocation = c.pool / 4n - c.token_fee;
  assert.equal((await member(large)).stake, allocation);
  assert.equal(await vault(large), allocation);

  await as(donor, 'start_dissolving');
  await as(large, 'start_dissolving');
  const started = await member(large);
  assert.equal(started.since, 0n);
  assert.equal(started.delay, 0n);
  await assert.rejects(as(large, 'start_dissolving'), /already dissolving/);
  await advance(30n * DAY);
  await as(large, 'stop_dissolving');
  const paused = await member(large);
  assert.equal(paused.unlock, 0n);
  assert.equal(paused.delay, started.unlock - paused.since);
  assert.ok(paused.delay > YEAR / 2n && paused.delay < YEAR);
  await advance(YEAR);
  await assert.rejects(disburse(large), /locked/);
  assert.deepEqual(await member(large), paused);
  await receipt(donor, await disburse(donor), 'Disburse', 1n, allocation);
  assert.equal(await wallet(donor), allocation - c.token_fee);

  const sub = await read('staking_account', small);
  await transfer(c.token, donor, c.governance, sub, MINIMUM);
  const seat = await as(small, 'claim', YEAR / 2n);
  const initial = await member(small);
  assert.equal(initial.id, seat);
  assert.equal(initial.stake, MINIMUM);
  assert.ok(await read('voting_power', seat) > 0n);
  await transfer(c.token, donor, c.governance, sub, UNIT);
  assert.equal(await vault(small), MINIMUM + UNIT);

  // The rejection hold reduces new voting power for this small stake.
  // Earlier rolls still accept its vote, including after dissolution starts.
  const a = await publish(first, 'Earlier motion A');
  const b = await publish(second, 'Earlier motion B');
  const own = await publish(small, 'Small member motion');
  const big = await publish(large, 'Large member motion');
  assert.equal((await read('stats')).open, 4n);
  assert.equal((await member(small)).held, UNIT);
  const currentPower = await read('voting_power', seat);
  assert.ok(currentPower > 0n);
  assert.equal((await read('ballots', big, seat-1n, 1))[0].power, currentPower);
  assert.ok(currentPower < (await read('ballots', own, seat-1n, 1))[0].power);
  await assert.rejects(as(small, 'top_up', MINIMUM, UNIT), /fee held/);
  await as(small, 'start_dissolving');
  const start = await now();
  await as(large, 'start_dissolving');
  const resumed = await member(large);
  assert.equal(resumed.since, 0n);
  assert.ok(start <= resumed.unlock - paused.delay && resumed.unlock - paused.delay <= await now());
  await as(small, 'vote', a, true);
  await as(small, 'vote', b, false);
  for (const [id, vote] of [[a, 1], [b, 2]]) {
    const [frozen] = await read('ballots', id, seat - 1n, 1);
    assert.equal(frozen.id, seat);
    assert.ok(frozen.power > 0n);
    assert.equal(frozen.vote, vote);
  }
  for (const voter of [first, second]) await as(voter, 'vote', own, false);
  assert.equal(await read('finalize', own), 'Rejected');
  assert.equal(await read('finalize', own), 'Rejected');
  await as(small, 'stop_dissolving');
  const owing = await member(small);
  assert.equal(owing.unlock, 0n);
  assert.ok(await read('voting_power', seat) > 0n);
  // Preserve the deposit for surplus recovery. The charge must stay
  // collectible even though a funded top-up is allowed.
  await assert.rejects(as(small, 'top_up', MINIMUM, UNIT+1n), /staking balance/);
  assert.deepEqual(await member(small), owing);
  await as(small, 'start_dissolving');
  const charged = await member(small);
  assert.equal(charged.fees, UNIT);
  assert.equal(charged.held, 0n);
  assert.equal(charged.stake, MINIMUM);
  await as(first, 'vote', big, true);
  assert.equal(await read('finalize', big), 'Adopted');
  assert.equal((await member(large)).held, 0n);
  assert.equal((await member(large)).fees, 0n);
  await as(large, 'vote', a, true);
  await as(large, 'vote', b, false);
  await as(first, 'vote', b, false);
  await advance(7n * DAY);
  assert.equal(await read('finalize', a), 'Adopted');
  assert.equal(await read('finalize', b), 'Rejected');

  // Additional unrelated business can remain open throughout the exit.
  // The unlock instant is inclusive. A refusal one second early is inert.
  await pic.setTime(Number(charged.unlock - 1n) * 1000);
  await pic.tick(4);
  const other = await publish(first, 'Concurrent critical vote', {
    tag: 'Grant', value: {icp: false, recipient: donor, gross: UNIT},
  });
  assert.equal(await now(), charged.unlock - 1n);
  await assert.rejects(disburse(small), /locked/);
  assert.equal(await read('stake_exit', small), null);
  assert.deepEqual(await member(small), charged);
  await advance(1n);
  assert.equal(await now(), charged.unlock);
  await assert.rejects(as(small, 'stop_dissolving'), /already unlocked/);
  const prior = await wallet(c.governance);
  await pic.stopCanister({canisterId: c.token, sender});
  const feeId = await disburse(small);
  const blocked = await wait(feeId, 'Blocked');
  assert.equal(blocked.stage, 'Transfer');
  const original = (await read('payment', blocked.operation_id)).some;
  assert.equal(original.attempts, 1);
  assert.equal(original.block, null);
  assert.equal(await disburse(small), feeId);
  assert.equal((await member(small)).fees, UNIT);
  await assert.rejects(as(small, 'refund_unstaked'), /in progress/);
  await pic.startCanister({canisterId: c.token, sender});
  await advance(301n);
  await as(second, 'resume_payment', feeId);
  const fee = await receipt(small, feeId, 'Fees', 1n, UNIT);
  assert.deepEqual({...fee}, {
    ...original, attempts: 2, last_attempt: fee.last_attempt, block: fee.block,
  });
  assert.equal(await wallet(c.governance), prior + UNIT - c.token_fee);
  assert.equal(await wallet(small), 0n);
  assert.equal(await vault(small), MINIMUM);
  const paired = await member(small);
  assert.equal(paired.fees, 0n);
  assert.equal(paired.stake, MINIMUM - UNIT);
  assert.equal(paired.withdrawing, true);
  await assert.rejects(as(small, 'claim', YEAR), /in progress/);
  await assert.rejects(as(small, 'refund_unstaked'), /in progress/);

  const payout = await disburse(small);
  assert.notEqual(payout, feeId);
  await receipt(small, payout, 'Disburse', 2n, MINIMUM - UNIT);
  assert.equal(await wallet(small), MINIMUM - UNIT - c.token_fee);
  assert.equal(await vault(small), UNIT);
  assert.equal((await member(small)).stake, 0n);
  await receipt(small, await as(small, 'refund_unstaked'), 'Extra', 3n, UNIT);
  assert.equal(await vault(small), 0n);
  assert.equal(await wallet(small), MINIMUM - 2n * c.token_fee);
  assert.equal(await disburse(small), payout);
  await assert.rejects(as(small, 'refund_unstaked'), /above fee/);
  assert.equal((await proposal(other)).status, 'Open');
  assert.equal(await wallet(c.governance), prior + UNIT - c.token_fee);

  // Restaking uses the same seat. The older receipt cannot satisfy a new
  // withdrawal, and the previous fee does not follow the member back in.
  await transfer(c.token, donor, c.governance, sub, MINIMUM);
  assert.equal(await as(small, 'claim', YEAR), seat);
  assert.equal(await read('stake_exit', small), null);
  assert.equal((await member(small)).fees, 0n);
  assert.ok(await read('voting_power', seat) > 0n);
  await assert.rejects(disburse(small), /locked/);

  await pic.setTime(Number(resumed.unlock) * 1000);
  await pic.tick(4);
  await read('finalize', other);
  await receipt(large, await disburse(large), 'Disburse', 1n, allocation);
  assert.equal(await wallet(large), allocation - c.token_fee);
  assert.equal(await vault(large), 0n);
  assert.equal((await member(large)).stake, 0n);
  assert.equal(await wallet(c.governance), prior + UNIT - c.token_fee);
  assert.equal((await history(1)).reserved, 0n);
  assert.equal((await history(3)).reserved, 0n);
  assert.equal(blocks.size, 5);
  return {priorPolls: 4, confirmed: blocks.size, feeRetries: 1, sameSeat: true};
}
