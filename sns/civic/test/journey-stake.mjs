// Follow a new owner from a failed claim through a refund, an exact-minimum
// claim, a top-up, an exit with fee debt and a rejoin from surplus alone.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, subaccount, submitBatch, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const MIN = 10n * UNIT;
const MOTION = {tag:'Motion', value:null};

export async function seed(ctx) {
  const env = await setup(ctx, {count:4});
  const {config:c, pic, sender, buyers, outsider:owner, call, advance, transfer, balance} = env;
  const [donor, a, b] = buyers;
  assert.equal(new Set([sender, owner, ...buyers].map(key)).size, 6);
  const swap = (...args) => call('swap', owner, ...args);
  const as = (who, ...args) => call('governance', who, ...args);
  const gov = (...args) => as(owner, ...args);
  const member = async () => (await gov('member', owner))?.some;
  const history = async () => (await gov('history_capacity', 1)).some;
  const proposal = async id => (await gov('proposal', id)).some;
  const top = () => gov('top_up', MIN, UNIT);
  const claim = () => gov('claim', YEAR / 2n);
  async function paid(id) {
    for (let i = 0; i < 100; i++) {
      const row = (await gov('payment_status', id)).some;
      assert.equal(row.id, id);
      if (row.status === 'Confirmed') return;
      assert.equal(row.status, 'Pending');
      await pic.tick(2);
    }
    assert.fail('payment ' + id + ' is still pending');
  }
  async function unavailable(retry) {
    const before = await history();
    await pic.stopCanister({canisterId:c.token, sender});
    try {
      await assert.rejects(retry(), /ledger call unavailable/);
    } finally {
      await pic.startCanister({canisterId:c.token, sender});
    }
    assert.deepEqual(await history(), before);
  }

  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp, buyer, c.swap, await swap('deposit_subaccount', buyer), 3n * UNIT);
    assert.equal(await call('swap', buyer, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const buyer of buyers) ids.push(await swap('settle_buyer', buyer));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  await as(donor, 'start_dissolving');
  await advance(YEAR + DAY);
  await paid(await as(donor, 'disburse'));
  await transfer(c.token, donor, owner, [], 50n * UNIT);

  const account = await gov('staking_account', owner);
  assert.equal(key(account), key(subaccount('stake', owner)));
  const deposit = amount => transfer(c.token, owner, c.governance, account, amount);
  const vault = () => balance(c.token, c.governance, account);
  const wallet = () => balance(c.token, owner);
  const exit = async () => (await gov('stake_exit', owner))?.some;
  const initial = await history();
  await deposit(9n * UNIT);
  await assert.rejects(claim(), /stake out of range/);
  assert.deepEqual(await history(), initial);
  await deposit(UNIT);
  await unavailable(claim);
  assert.equal(await vault(), MIN);
  assert.equal(await member(), undefined);
  const cash = await wallet();
  await paid(await gov('refund_unstaked'));
  assert.equal((await exit()).stage, 'Extra');
  assert.equal(await wallet(), cash + MIN - c.token_fee);
  assert.equal(await vault(), 0n);

  await deposit(MIN);
  await assert.rejects(gov('claim', YEAR / 2n - 1n), /delay out of range/);
  const id = await claim();
  assert.equal(id, 5n);
  assert.equal(key((await member()).owner), key(owner));
  assert.equal((await member()).stake, MIN);
  assert.equal((await member()).delay, YEAR / 2n);
  assert.equal(await exit(), undefined);
  const power = () => gov('voting_power', id);
  assert.equal(await power(), MIN + MIN / 16n);

  await deposit(MIN + UNIT);
  await gov('start_dissolving');
  await advance(DAY);
  await assert.rejects(top(), /locked neuron/);
  await gov('stop_dissolving');
  assert.equal(await power(), 0n, 'short remaining delay is ineligible');
  await gov('extend_delay', YEAR / 2n);
  assert.ok(await power() > 0n);

  // The proposer is eligible at submission. Its temporary fee hold cuts
  // current power proportionately. Its own Yes keeps the full snapshot.
  async function decide(approve) {
    const prior = await power();
    const poll = await gov('propose', 'Owner motion', MOTION);
    assert.equal((await member()).held, UNIT);
    if (approve) {
      assert.ok(await power() > 0n && await power() < prior);
      await assert.rejects(top(), /fee held/);
    }
    assert.equal(await as(a, 'continue_roll', poll, 0n), id);
    const [ballot] = await gov('ballots', poll, id - 1n, 1);
    assert.equal(ballot.id, id);
    assert.equal(ballot.vote, 1);
    assert.equal(ballot.power, prior);
    for (const voter of [a, b]) await as(voter, 'vote', poll, approve);
    assert.equal((await proposal(poll)).status, approve ? 'Adopted' : 'Rejected');
    assert.equal((await member()).held, 0n);
  }
  await decide(true);
  await unavailable(top);
  assert.equal(await vault(), 2n * MIN + UNIT);
  assert.equal(await top(), MIN + UNIT);
  await assert.rejects(top(), /stake changed/);
  assert.equal((await member()).stake, MIN + UNIT);
  await decide(false);
  assert.equal((await member()).fees, UNIT);
  // Keep the entire surplus for the next claim. Only funded increments qualify.
  await assert.rejects(gov('top_up', MIN + UNIT, MIN + 1n), /staking balance/);
  await gov('start_dissolving');
  await advance(YEAR / 2n + DAY);
  const walletBeforeExit = await wallet();
  const treasury = await balance(c.token, c.governance);
  await paid(await gov('disburse'));
  assert.equal((await exit()).stage, 'Fees');
  assert.equal(await balance(c.token, c.governance), treasury + UNIT - c.token_fee);
  assert.equal(await wallet(), walletBeforeExit);
  await paid(await gov('disburse'));
  assert.equal((await exit()).stage, 'Disburse');
  assert.equal(await wallet(), walletBeforeExit + MIN - c.token_fee);
  assert.equal(await vault(), MIN);
  assert.equal((await member()).stake, 0n);

  // The exact surplus funds this owner's next claim, without another send.
  await unavailable(claim);
  assert.equal(await claim(), id);
  assert.equal(await exit(), undefined);
  assert.equal((await member()).fees, 0n);
  assert.equal((await member()).stake, MIN);
  assert.equal((await gov('stats')).neurons, 5n);
  assert.equal(await wallet(), walletBeforeExit + MIN - c.token_fee);
  await deposit(UNIT);
  // Two tabs request parts of one deposit with the same starting stake.
  // Read back the winner and credit only the unused amount, with no transfer.
  const credit = ctx.baseline.wire.top_up;
  const before = await history();
  const increments = [UNIT / 4n, 3n * UNIT / 4n];
  const replies = (await submitBatch(pic, increments.map(increment => ({
    canisterId:c.governance, sender:owner, method:credit.methodName,
    payload:credit.encodeRequest([MIN, increment]),
  })))).map(bytes => credit.decodeResponse(bytes));
  assert.equal(replies.filter(r => 'ok' in r).length, 1);
  const winner = replies.findIndex(r => 'ok' in r);
  assert.match(replies[1 - winner].err, /stake changed/);
  const observed = (await member()).stake;
  assert.equal(observed, MIN + increments[winner]);
  assert.equal(replies[winner].ok, observed);
  assert.equal((await history()).written, before.written + 1n);
  assert.equal(await gov('top_up', observed, increments[1 - winner]), MIN + UNIT);
  assert.equal((await history()).written, before.written + 2n);
  assert.equal(await vault(), MIN + UNIT);
  assert.equal((await member()).stake, MIN + UNIT);
  assert.equal(await wallet(), walletBeforeExit + MIN - UNIT - 2n * c.token_fee);
  await gov('extend_delay', YEAR);
  assert.equal((await member()).delay, YEAR);
  const next = await as(a, 'propose', 'Rejoined member can vote', MOTION);
  await as(a, 'continue_roll', next, 0n);
  await gov('vote', next, true);
  assert.equal((await gov('ballots', next, id - 1n, 1))[0].vote, 1);
  await as(b, 'vote', next, true);
  assert.equal((await proposal(next)).status, 'Adopted');
  await checkClosedHistories(env, ctx.baseline, [['governance', 1], ['governance', 3]]);
  return {seat:id.toString(), rejoined:true, topUps:3, retriedCompetingCredit:true};
}
