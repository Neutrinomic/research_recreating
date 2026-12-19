// One real ledger deposit, two competing owner requests, one Council credit.
// The previous poll keeps its original power. Only the next poll sees the increase.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lebEncode} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {submitBatch, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const YEAR = DAY * 365n + DAY / 4n;
const motion = {tag:'Motion', value:null};
function power(n, at) {
  const age = at - n.since;
  const base = n.stake + n.stake * n.delay / (8n * YEAR);
  return base + base * (age > 4n * YEAR ? 4n * YEAR : age) / (16n * YEAR);
}

export async function seed(ctx) {
  const env = await setup(ctx, {count:4});
  const {pic, config:c, buyers, outsider, sender, call, transfer, balance, advance} = env;
  const [donor, owner, proposer, follower] = buyers;
  const as = (who, ...args) => call('governance', who, ...args);
  const read = (...args) => as(outsider, ...args);
  const swap = (...args) => call('swap', outsider, ...args);
  const member = async who => (await read('member', who)).some;
  const proposal = async id => (await read('proposal', id)).some;
  const history = async () => (await read('history_capacity', 1)).some;
  const top = (who, old, inc) => as(who, 'top_up', old, inc);
  const now = async () => BigInt(Math.floor(await pic.getTime()/1000));
  async function paid(id) {
    for (let i = 0; i < 100; i++) {
      const row = (await read('payment_status', id)).some;
      if (row.status === 'Confirmed') return;
      assert.equal(row.status, 'Pending');
      await pic.tick(2);
    }
    assert.fail('payment still pending');
  }
  async function publish(id) {
    const p = await proposal(id);
    if (p.status === 'Building') await read('continue_roll', id, p.cursor);
    return proposal(id);
  }

  await assert.rejects(top(owner, 1n, 1n), /inactive/);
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
  const old = (await member(owner)).stake;
  await as(donor, 'start_dissolving');
  await assert.rejects(top(donor, old, UNIT), /locked/);
  await advance(7n * YEAR);
  await assert.rejects(top(donor, old, UNIT), /locked/);
  await paid(await as(donor, 'disburse'));
  await assert.rejects(top(donor, 0n, UNIT), /inactive/);
  await as(follower, 'follow', (await member(owner)).id);
  await as(owner, 'follow', (await member(follower)).id);
  const original = await member(owner);
  const vault = await read('staking_account', owner);
  const held = () => balance(c.token, c.governance, vault);
  const ballot = async id => (await read('ballots', id, original.id - 1n, 1))[0];

  const before = await history();
  await assert.rejects(top(Principal.anonymous(), old, 1n), /auth|anonymous/i);
  await assert.rejects(top(outsider, old, 1n), /unknown neuron/);
  await assert.rejects(top(owner, old - 1n, 1n), /changed/);
  await assert.rejects(top(owner, old, 0n), /invalid top-up/);
  await assert.rejects(top(owner, old, (1n << 64n) - 1n), /invalid top-up/);
  await assert.rejects(top(owner, old, 1n), /staking balance/);
  const deposit = 3n * UNIT;
  await transfer(c.token, donor, c.governance, vault, deposit);
  await assert.rejects(top(owner, old, deposit + 1n), /staking balance/);
  await assert.rejects(top(follower, old, 1n), /staking balance/);
  await pic.stopCanister({canisterId:c.token, sender});
  await assert.rejects(top(owner, old, UNIT), /ledger call unavailable/);
  await pic.startCanister({canisterId:c.token, sender});
  assert.deepEqual(await history(), before);
  assert.deepEqual(await member(owner), original);
  assert.equal(await held(), old + deposit);

  const first = await as(proposer, 'propose', 'Keep the earlier voting roll', motion);
  await assert.rejects(top(proposer, old, 1n), /fee held/);
  const pending = await history();
  const funds = await read('history_capacity', 3);
  const method = ctx.baseline.wire.top_up;
  const increments = [UNIT, 2n * UNIT];
  const start = await now();
  const replies = (await submitBatch(pic, increments.map(increment => ({
    canisterId:c.governance, sender:owner, method:method.methodName,
    payload:method.encodeRequest([old, increment]),
  })))).map(bytes => method.decodeResponse(bytes));
  const end = await now();
  assert.equal(replies.filter(r => 'ok' in r).length, 1);
  const winner = replies.findIndex(r => 'ok' in r);
  const increment = increments[winner];
  assert.equal(replies[winner].ok, old + increment);
  assert.match(replies[1 - winner].err, /stake changed/);
  await assert.rejects(top(owner, old, increment), /stake changed/);
  const after = await history();
  assert.equal(after.written, pending.written + 1n);
  assert.equal(after.reserved, pending.reserved);
  const [entry] = (await read('history_page', 1, pending.written, 1)).blocks;
  const payload = Buffer.from(entry.block.disclosure.value.payload);
  assert.equal(payload[5], 15);
  assert.equal(payload.readBigUInt64BE(6), original.id);
  assert.equal(payload.readInt32BE(14), 0);
  assert.deepEqual(await read('history_capacity', 3), funds);
  const credited = await member(owner);
  // Reconstruct Member.Refresh from independently known request and ledger
  // terms. The owner has had no withdrawal or top-up since registration.
  const principal = owner.toUint8Array();
  const commitment = (amount, creditedAt) => createHash('sha256').update('civic/action/v1\0')
    .update(payload.subarray(4, 18))
    .update(Buffer.concat([lebEncode(0n), lebEncode(9n), lebEncode(BigInt(principal.length)),
      principal, ...[original.id, 0n, old, original.delay, original.since, amount,
        c.pool + c.reserve, old + deposit, creditedAt].map(value => lebEncode(value))]))
    .digest();
  // Find the unique callback second in the observed PocketIC interval.
  // Age and stake are then checked independently of the action digest.
  assert.ok(end >= start && end - start <= 10n);
  const hits = [];
  for (let t=start; t<=end; t++) {
    if (payload.subarray(18).equals(commitment(increment, t))) hits.push(t);
    assert.notDeepEqual(payload.subarray(18), commitment(increments[1 - winner], t));
  }
  assert.equal(hits.length, 1);
  const [creditedAt] = hits;
  const diluted = (creditedAt - original.since) * old / (old + increment);
  assert.equal(credited.since, creditedAt - diluted);
  assert.ok(diluted > 4n * YEAR);
  assert.deepEqual({...credited}, {...original, stake:old + increment, since:credited.since});
  assert.equal(await held(), old + deposit);

  const frozen = await publish(first);
  assert.equal(frozen.status, 'Open');
  const earlier = await ballot(first);
  assert.equal(earlier.power, power(original, frozen.created));
  assert.equal(earlier.follow, original.follow);
  assert.deepEqual(earlier.followers, original.followers);
  await as(owner, 'vote', first, false);
  assert.equal((await proposal(first)).status, 'Rejected');
  assert.equal((await member(proposer)).fees, UNIT);
  await assert.rejects(top(proposer, old, UNIT), /staking balance/);
  const debtor = await read('staking_account', proposer);
  await transfer(c.token, donor, c.governance, debtor, UNIT);
  assert.equal(await top(proposer, old, UNIT), old + UNIT);
  assert.equal((await member(proposer)).fees, UNIT);
  assert.equal(await balance(c.token, c.governance, debtor), old + UNIT);
  const second = await as(owner, 'propose', 'Use the increased stake', motion);
  const newer = await publish(second);
  assert.equal(newer.status, 'Adopted');
  const later = await ballot(second);
  assert.equal(later.power, power(credited, newer.created));
  assert.ok(later.power > earlier.power);
  assert.equal((await ballot(first)).power, earlier.power);

  await as(owner, 'start_dissolving');
  await assert.rejects(top(owner, credited.stake, 1n), /locked/);
  await advance(YEAR + DAY);
  const cash = await balance(c.token, owner);
  await paid(await as(owner, 'disburse'));
  assert.equal(await balance(c.token, owner), cash + credited.stake - c.token_fee);
  assert.equal(await held(), deposit - increment);
  await paid(await as(owner, 'refund_unstaked'));
  assert.equal(await held(), 0n);
  assert.equal(await balance(c.token, owner), cash + old + deposit - 2n * c.token_fee);
  await checkClosedHistories(env, ctx.baseline, [['governance', 1], ['governance', 3]]);
  return {competingRequests:2, credits:1, credited:increment.toString(),
          surplus:(deposit - increment).toString(), ageSeconds:diluted.toString()};
}
