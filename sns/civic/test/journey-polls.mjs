// Follow two owners across the six-month eligibility cutoff. The prior
// decision, next publication, motion votes and fee vote all share a clock.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, subaccount, transferBatch, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const year = 365n * DAY + DAY / 4n;
const motion = {tag:'Motion', value:null};
const fee = {tag:'ChangeFee', value:{revision:0n, fee:2n * UNIT}};

export async function seed(ctx) {
  const count = 132;
  const {pic, config:c, buyers, outsider, call} = await setup(ctx,
    {count, cap:BigInt(count) * UNIT, max_bid:UNIT});
  const swap = (...args) => call('swap', outsider, ...args);
  const read = (...args) => call('governance', outsider, ...args);
  const owner = new Map();
  const act = (seat, ...args) => call('governance', owner.get(seat), ...args);
  const poll = async id => (await read('proposal', id)).some;
  const neuron = async seat => (await read('get_neuron', BigInt(seat))).some;
  const capacity = async () => (await read('history_capacity', 1)).some;
  const ballot = async (id, seat) => (await read('ballots', id, BigInt(seat-1), 1))[0];
  const scan = (id, cursor) => read('continue_roll', id, cursor);
  const file = (seat, action = motion) => act(seat, 'propose', 'Vote across deadlines', action);
  const vote = (seat, id, yes) => act(seat, 'vote', id, yes);
  async function at(second) {
    assert.ok(second > BigInt(Math.floor(await pic.getTime()/1000)));
    await pic.setTime(Number(second) * 1000);
    await pic.tick(6);
    assert.equal(BigInt(Math.floor(await pic.getTime()/1000)), second);
  }
  async function open(seat) {
    const id = await file(seat);
    assert.equal(await scan(id, 0n), 128n);
    assert.equal(await scan(id, 128n), BigInt(count));
    assert.equal((await poll(id)).status, 'Open');
    return id;
  }
  async function checkTotals(id) {
    const seats = [...await read('ballots', id, 0n, 128), ...await read('ballots', id, 128n, 128)];
    const p = await poll(id);
    const total = choice => seats.reduce((sum,b) =>
      sum + (choice === undefined || b.vote === choice ? b.power : 0n), 0n);
    assert.equal(p.total, total());
    assert.equal(p.yes, total(1));
    assert.equal(p.no, total(2));
    assert.equal(p.supporters, BigInt(seats.filter(b => b.vote === 1 && !b.copied).length));
    return seats;
  }

  await swap('open_sale');
  for (let i=0; i<count; i+=40) {
    const group = buyers.slice(i,i+40);
    await transferBatch(pic, group.map(b => [c.icp,b,c.swap,subaccount('swap',b),UNIT,c.icp_fee]));
    for (const b of group) assert.equal(await call('swap', b, 'confirm_bid'), UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  for (let i=0; i<count; i+=40) {
    const group = buyers.slice(i,i+40);
    const ids = [];
    for (const b of group) ids.push(await swap('settle_buyer', b));
    const settled = await waitForSettlements(pic, swap, group, ids);
    for (const row of settled) owner.set(Number(row.neuron), group.find(b => key(b) === key(row.owner)));
  }
  assert.equal(owner.size, count);
  assert.equal(await swap('launch'), null);
  for (const seat of [130,132]) await act(seat, 'start_dissolving');
  const cutoff = (await neuron(130)).unlock - year/2n;
  assert.equal((await neuron(132)).unlock, cutoff + year/2n);
  await at(cutoff - 4n*DAY);
  const prior = await open(131);
  assert.equal((await poll(prior)).deadline, cutoff);
  await at(cutoff - 61n);
  for (let i=1; i<=63; i++) await act(i, 'follow', 130n);
  await act(128, 'follow', 130n);
  await act(64, 'follow', 1n);
  await assert.rejects(act(132, 'follow', 130n), /follower capacity/);
  assert.equal(await act(130, 'set_motion_key', 0n, {some:outsider}), 1n);
  const frozen = await read('voting_power', 130n);
  const cross = await file(129);
  assert.equal(await scan(cross, 0n), 128n);
  await assert.rejects(vote(132, cross, true), /not open/);
  await assert.rejects(file(65), /roll already building/);
  // Move both sides of a cross-page follow while the target is unscanned.
  await act(128, 'follow', 0n);
  await act(132, 'follow', 130n);
  assert.equal(await act(130, 'set_motion_key', 1n, null), 2n);
  assert.equal(await act(130, 'set_motion_key', 2n, {some:outsider}), 3n);
  await at(cutoff);
  // One wake closes the older proposal. The builder is still recoverable.
  assert.equal((await poll(prior)).status, 'Rejected');
  assert.equal((await neuron(131)).fees, UNIT);
  assert.equal((await neuron(131)).held, 0n);
  assert.equal((await read('stats')).builder, cross);
  assert.equal((await poll(cross)).status, 'Building');
  assert.ok(await read('voting_power', 130n) > 0n);
  await at(cutoff + 61n);
  const published = await poll(cross);
  assert.equal(published.status, 'Open');
  assert.equal(published.opened, cutoff + 61n);
  assert.equal(published.deadline, published.opened + 4n*DAY);
  await assert.rejects(scan(cross, 128n), /stale cursor/);
  const lead = await ballot(cross,130);
  assert.ok(frozen > 0n);
  assert.equal(lead.power, frozen);
  assert.equal(lead.followers.length, 64);
  assert.ok(lead.followers.includes(128n) && !lead.followers.includes(132n));
  for (const seat of [130,132]) assert.equal(await read('voting_power', BigInt(seat)), 0n);
  await vote(2, cross, false);
  const before = await capacity();
  await assert.rejects(read('vote_motion', cross, 130n, 1n, true), /not authorized/);
  assert.deepEqual(await capacity(), before);
  await read('vote_motion', cross, 130n, 3n, true);
  const rows = await checkTotals(cross);
  assert.equal(rows.length, count);
  assert.equal(rows.filter(b => b.copied).length, 63);
  for (const [seat, choice, copied] of [
    [2,2,false], [64,0,false], [128,1,true], [130,1,false], [132,0,false],
  ]) {
    assert.equal(rows[seat-1].vote, choice);
    assert.equal(rows[seat-1].copied, copied);
  }
  await vote(132, cross, true); // Current power is zero, frozen vote still works.
  await assert.rejects(vote(130, cross, false), /already voted/);
  assert.equal((await poll(cross)).status, 'Open');

  // A prior rejection does not prevent resubmission. Closing the motion
  // releases its fee while a different roll still needs its first image.
  const critical = await file(131, fee);
  const heldPower = await read('voting_power', 129n);
  assert.equal(await scan(critical, 0n), 128n);
  await vote(131, cross, true);
  assert.equal((await poll(cross)).status, 'Adopted');
  assert.equal((await neuron(129)).held, 0n);
  assert.ok(await read('voting_power', 129n) > heldPower);
  await checkTotals(cross);
  assert.equal(await scan(critical, 128n), BigInt(count));
  assert.equal((await ballot(critical,129)).power, heldPower);
  assert.equal((await ballot(critical,131)).vote, 1);
  for (const seat of [130,132]) {
    assert.equal(await ballot(critical,seat), undefined);
    await act(seat, 'extend_delay', year);
    assert.ok(await read('voting_power', BigInt(seat)) > 0n);
    await assert.rejects(vote(seat, critical, true), /ineligible voter/);
  }
  await assert.rejects(read('vote_motion', critical, 130n, 3n, true), /critical/);
  assert.equal(await act(130, 'set_motion_key', 3n, null), 4n);
  const late = await open(129);
  assert.ok((await ballot(late,130)).power > 0n);
  const start = (await poll(late)).opened;
  assert.equal((await poll(critical)).opened, start);

  // The proposer and seats 65–67 have the same weight. Two last-second
  // ties extend the motion from four days to five, then five and a half.
  await at(start + 4n*DAY - 1n);
  await vote(65, late, false);
  assert.equal((await poll(late)).yes, (await poll(late)).no);
  assert.equal((await poll(late)).deadline, start + 5n*DAY);
  await at(start + 4n*DAY);
  await assert.rejects(read('finalize', late), /deadline not reached/);
  await vote(66, late, true);
  await at(start + 5n*DAY - 1n);
  await vote(67, late, false);
  await vote(68, critical, false);
  const motionEnd = start + 11n*DAY/2n;
  const firstExtension = start + 15n*DAY/2n;
  assert.equal((await poll(late)).deadline, motionEnd);
  assert.equal((await poll(critical)).deadline, firstExtension);
  await at(start + 5n*DAY);
  await vote(69, critical, true);
  assert.equal((await poll(critical)).deadline, firstExtension);
  await at(motionEnd-1n);
  await at(motionEnd);
  await assert.rejects(vote(70, late, true), /past deadline/);
  assert.equal(await read('finalize', late), 'Rejected');
  assert.equal((await neuron(129)).fees, UNIT);
  assert.equal((await neuron(129)).held, 0n);
  await checkTotals(late);

  // The later proposal is still open while a third builder times out.
  const abandoned = await file(129);
  await scan(abandoned, 0n);
  await at(motionEnd + DAY);
  assert.equal((await poll(abandoned)).status, 'Cancelled');
  assert.equal((await neuron(129)).fees, UNIT);
  assert.equal((await neuron(129)).held, 0n);
  assert.equal((await read('stats')).open, 1n);
  await at(firstExtension-1n);
  await vote(70, critical, true);
  const end = start + 35n*DAY/4n;
  assert.equal((await poll(critical)).deadline, end);
  await at(firstExtension);
  for (let i=1; i<=25; i++) await vote(i, critical, true);
  const direct = await checkTotals(critical);
  assert.equal(direct.length, count-2);
  assert.ok(direct.every(b => !b.copied && b.follow === 0n && b.followers.length === 0));
  assert.equal((await poll(critical)).supporters, 28n);
  await at(end-1n);
  await assert.rejects(read('finalize', critical), /deadline not reached/);
  await at(end);
  await assert.rejects(vote(71, critical, true), /past deadline/);
  assert.equal(await read('finalize', critical), 'Adopted');
  assert.equal((await poll(critical)).decided, end);
  assert.equal((await neuron(131)).fees, UNIT);
  assert.equal((await neuron(131)).held, 0n);
  assert.equal((await read('stats')).open, 0n);
  assert.equal((await capacity()).reserved, 1n);
  await at(end + DAY - 1n);
  await assert.rejects(read('execute_fee', critical), /timelock/);
  await at(end + DAY);
  await read('execute_fee', critical);
  assert.equal((await capacity()).reserved, 0n);
  assert.equal((await poll(critical)).status, 'Executed');
  assert.equal((await read('stats')).fee, 2n*UNIT);
  // The target has no room for an additional reverse edge. A split
  // cannot evict an existing follower or require the parent to unfollow.
  const full = (await neuron(130)).followers;
  assert.equal(full.length,64);
  assert.equal((await neuron(1)).follow,130n);
  const payment = await act(1,'split_neuron',1n,20n*UNIT,7n);
  for(let turn=0;turn<100;turn++) {
    const row=(await read('payment_status',payment)).some;
    if (row.status==='Confirmed') break;
    assert.equal(row.status,'Pending');
    await pic.tick(3);
  }
  const split=(await read('split_status',owner.get(1),7n)).some;
  assert.equal(split.status,'Confirmed');
  assert.equal(split.child,133n);
  assert.equal((await neuron(133)).stake,20n*UNIT-c.token_fee);
  assert.equal((await neuron(133)).follow,0n);
  assert.equal((await neuron(1)).follow,130n);
  assert.deepEqual((await neuron(130)).followers,full);
  assert.deepEqual((await ballot(cross,130)).followers,lead.followers);
  assert.equal((await capacity()).reserved,0n);
  return {seats:count, directChild:split.child, frozenCopies:63, motionSeconds:motionEnd-start,
    criticalSeconds:end-start, prior, cross, critical, late, abandoned};
}
