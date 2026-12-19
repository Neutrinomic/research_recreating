// Use the same second for one proposal's expiry and another's first
// authorized execution. Keep two motions open across that fee change.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const COUNCIL = 1;
const change = (fee, revision = 0n) => ({tag: 'ChangeFee', value: {fee, revision}});
const motion = {tag: 'Motion', value: null};

export async function seed(ctx) {
  const {pic, config: c, buyers, outsider, call, transfer} = await setup(ctx, {count: 4});
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const as = (owner, ...args) => call('governance', owner, ...args);
  const proposal = async id => (await gov('proposal', id)).some;
  const member = async owner => (await gov('member', owner)).some;
  const seconds = async () => BigInt(Math.floor(await pic.getTime() / 1000));
  const capacity = async () => (await gov('history_capacity', COUNCIL)).some;
  const [a, b, d, e] = buyers;
  async function at(second) {
    assert.ok(second > await seconds());
    await pic.setTime(Number(second) * 1000);
    // Let due keepers run before submitting the next operation. A timer
    // and finalize may close the same poll, which has one visible outcome.
    await pic.tick(4);
    assert.equal(await seconds(), second);
  }

  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), c.max_bid);
    assert.equal(await call('swap', owner, 'confirm_bid'), c.max_bid);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const settlements = [];
  for (const owner of buyers) settlements.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, settlements);
  await swap('launch');
  assert.equal((await gov('stats')).live, true);
  assert.equal((await gov('stats')).fee, UNIT);

  async function file(owner, action, fee, unanimous = false) {
    const before = await capacity();
    const id = await as(owner, 'propose', 'Policy vote', action);
    // One roll page, three other votes and a decision. A fee change
    // also protects one Council record for its eventual execution.
    const extra = action.tag === 'ChangeFee' ? 1n : 0n;
    assert.equal((await capacity()).reserved, before.reserved + 5n + extra);
    assert.equal((await member(owner)).held, fee);
    assert.equal(await gov('continue_roll', id, 0n), 4n);
    if (unanimous) {
      for (const voter of buyers) if (voter !== owner) await as(voter, 'vote', id, true);
    }
    const p = await proposal(id);
    assert.equal(p.status, 'Open');
    assert.equal(p.fee, fee);
    assert.equal(p.supporters, unanimous ? 4n : 1n);
    if (unanimous) assert.equal(p.yes, p.total);
    return id;
  }
  async function decide(id, expected) {
    const before = await proposal(id);
    assert.equal(before.deadline, before.opened + 5n * DAY);
    assert.equal(await gov('finalize', id), expected);
    const p = await proposal(id);
    assert.equal(p.status, expected);
    assert.equal(p.decided, p.deadline);
    return p.decided;
  }
  async function snapshot() {
    const history = (await gov('history_stats', COUNCIL)).some;
    const quota = await capacity();
    assert.equal(history.next_index, quota.written);
    return {
      stats: await gov('stats'), polls: await gov('proposals', 0n, 16),
      members: await gov('neurons', 0n, 4), history, quota,
    };
  }
  async function refuse(id, reason) {
    const before = await snapshot();
    await assert.rejects(gov('execute_fee', id), reason);
    assert.deepEqual(await snapshot(), before);
  }
  async function consumed(before, after, id, kind) {
    assert.equal(after.quota.written, before.quota.written + 1n);
    assert.equal(after.quota.reserved, before.quota.reserved - 1n);
    assert.equal(after.quota.remaining, before.quota.remaining);
    const page = await gov('history_page', COUNCIL, before.quota.written, 1);
    assert.equal(page.blocks.length, 1);
    const record = Buffer.from(page.blocks[0].block.disclosure.value.payload);
    assert.equal(record[5], kind);
    assert.equal(record.readBigUInt64BE(6), id);
    assert.equal(record.readInt32BE(14), -1);
  }
  async function expire(id) {
    // The timer woke one second before expiry and will wake again
    // within the next minute. Authorization already ended at expiry.
    const before = await snapshot();
    await at((await seconds()) + 60n);
    const after = await snapshot();
    await consumed(before, after, id, 36);
    assert.deepEqual(after.polls, before.polls);
    assert.deepEqual(after.members, before.members);
    assert.deepEqual(after.stats, before.stats);
    assert.equal((await proposal(id)).status, 'Adopted');
    await refuse(id, /execution window expired/);
  }
  async function applyFee(id, second, cost, revision) {
    assert.equal(await seconds(), second);
    const before = await snapshot();
    const p = await proposal(id);
    assert.equal(p.status, 'Adopted');
    assert.equal(p.action.value.revision, revision);
    assert.equal(p.action.value.fee, cost);
    assert.equal(before.stats.revision, revision);
    await gov('execute_fee', id);
    assert.equal(await seconds(), second);
    const after = await snapshot();
    assert.deepEqual({...after.stats}, {...before.stats, fee: cost, revision: revision + 1n});
    assert.deepEqual(after.members, before.members);
    assert.deepEqual(after.polls.map(row => ({...row})),
      before.polls.map(row => ({...row, status: row.id === id ? 'Executed' : row.status})));
    await consumed(before, after, id, 30);
    await refuse(id, /already executed/);
  }

  const expired = await file(a, change(3n * UNIT), UNIT, true);
  await at((await proposal(expired)).deadline);
  const initial = await decide(expired, 'Adopted');
  assert.equal((await capacity()).reserved, 1n);
  await at(initial + 2n * DAY);
  const winner = await file(b, change(2n * UNIT), UNIT, true);
  const rival = await file(d, change(4n * UNIT), UNIT, true);
  const rejected = await file(e, change(5n * UNIT), UNIT);
  await at(initial + 7n * DAY);
  const decision = await decide(winner, 'Adopted');
  assert.equal(await decide(rival, 'Adopted'), decision);
  assert.equal(await decide(rejected, 'Rejected'), decision);
  assert.equal((await capacity()).reserved, 3n);
  assert.equal((await member(e)).fees, UNIT);
  await refuse(rejected, /no execution authority/);

  const lost = await file(a, motion, UNIT);
  const won = await file(b, motion, UNIT);
  await at(decision + DAY - 1n);
  await refuse(winner, /timelock/);
  assert.equal(await seconds(), decision + DAY - 1n);
  const boundary = initial + 8n * DAY;
  assert.equal(boundary, decision + DAY);
  await at(boundary);
  // Expiry must be the reason even though the revision is still current.
  await refuse(expired, /window expired/);
  await applyFee(winner, boundary, 2n * UNIT, 0n);
  await refuse(rival, /stale policy revision/);
  await expire(expired);

  // The earlier terms survive into both outcomes. The losing proposer
  // then files again at the new price while the original fee is unswept.
  async function finish(id, owner, cost, yes, assessed) {
    const before = await member(owner);
    assert.equal(before.held, cost);
    for (const voter of buyers) {
      if (voter !== owner && (await proposal(id)).status === 'Open') {
        await as(voter, 'vote', id, yes);
      }
    }
    const p = await proposal(id);
    assert.equal(p.status, yes ? 'Adopted' : 'Rejected');
    assert.equal(p.fee, cost);
    assert.ok(p.decided < p.deadline);
    const account = await member(owner);
    assert.equal(account.stake, before.stake);
    assert.equal(account.held, 0n);
    assert.equal(account.fees, assessed);
    assert.equal(account.fees - before.fees, yes ? 0n : cost);
  }
  await finish(lost, a, UNIT, false, UNIT);
  await finish(won, b, UNIT, true, 0n);
  const repriced = await file(a, motion, 2n * UNIT);
  await finish(repriced, a, 2n * UNIT, false, 3n * UNIT);
  assert.equal((await capacity()).reserved, 1n, 'only the stale fee mandate remains');

  const last = await file(d, change(3n * UNIT, 1n), 2n * UNIT, true);
  await at((await proposal(last)).deadline);
  const lastDecision = await decide(last, 'Adopted');
  assert.equal((await capacity()).reserved, 2n);
  await at(decision + 8n * DAY - 1n);
  await refuse(rival, /stale policy revision/);
  await at(decision + 8n * DAY);
  await refuse(rival, /execution window expired/);
  await expire(rival);
  assert.equal((await capacity()).reserved, 1n, 'the current fee mandate stays protected');
  const lastSecond = lastDecision + 8n * DAY - 1n;
  await at(lastSecond);
  await applyFee(last, lastSecond, 3n * UNIT, 1n);
  assert.equal((await gov('stats')).open, 0n);
  assert.equal((await capacity()).reserved, 0n);
  return {expired, winner, rival, rejected, lost, won, repriced, last, boundary, lastSecond};
}
