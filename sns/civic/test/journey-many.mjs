// One ordinary installation, two full rounds. Ingress is queued before the
// first tick in each race. A refused member must retry when a slot is free.
// This exercises progress under delivered timers, not FIFO admission.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, subaccount, submitBatch, transferBatch, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const motion = {tag:'Motion', value:null};
const size = 32n;
const ok = result => {
  assert.ok('ok' in result, result.err);
  return result.ok;
};

export async function seed(ctx) {
  const {pic, config:c, buyers, outsider, sender, call, advance, balance} =
    await setup(ctx, {count:Number(size), cap:size*UNIT, max_bid:UNIT});
  assert.equal(new Set([...buyers, outsider, sender].map(key)).size, buyers.length+2);
  const swap = (...args) => call('swap', outsider, ...args);
  const as = (who,...args) => call('governance', who, ...args);
  const read = (...args) => as(outsider, ...args);
  const stats = () => read('stats');
  const history = async () => (await read('history_capacity', 1)).some;
  const proposal = async id => (await read('proposal', id)).some;
  const member = async owner => (await read('member', owner)).some;
  async function race(rows, canisterId = c.governance) {
    const methods = rows.map(([,name]) => ctx.baseline.wire[name]);
    const replies = await submitBatch(pic, rows.map(([sender,,...args], i) => ({
      canisterId, sender, method:methods[i].methodName, payload:methods[i].encodeRequest(args),
    })));
    return replies.map((bytes, i) => methods[i].decodeResponse(bytes));
  }
  // Active rolls need room for ballots and a decision. A separate reserve
  // covers execution, surviving adoption until it is spent or expires.
  const cost = {Motion:0n, ChangeFee:1n, Grant:2n};
  let executionSlots = 0n;
  async function checkQueue(open, builder, written, ballotSlots) {
    const s = await stats(), h = await history();
    assert.equal(s.open, open);
    assert.equal(s.builder, builder);
    assert.equal(h.reserved, ballotSlots + executionSlots);
    assert.equal(h.written, written);
    assert.equal((await read('history_stats', 1)).some.next_index, written);
    assert.equal((await read('ballot_capacity')).submitted, s.proposals * size);
  }

  async function consumed(expected) {
    const page = await read('history_page', 1, written, expected.length);
    const records = page.blocks.map(({block}) => {
      const payload = Buffer.from(block.disclosure.value.payload);
      return [payload[5], payload.readBigUInt64BE(6), payload.readInt32BE(14)];
    });
    // Independent executions can be observed in either order. The record
    // kind, proposal and negative reservation delta must all match.
    const byKindAndId = (a,b) => a[0]-b[0] || Number(a[1]-b[1]);
    assert.deepEqual(records.sort(byKindAndId), expected.sort(byKindAndId));
    written += BigInt(expected.length);
  }

  await swap('open_sale');
  await transferBatch(pic, buyers.map(who =>
    [c.icp, who, c.swap, subaccount('swap', who), UNIT, c.icp_fee]));
  const bids = await race(buyers.map(who => [who, 'confirm_bid']), c.swap);
  for (const bid of bids) assert.equal(ok(bid), UNIT);
  assert.equal(await swap('close_sale'), 'Committed');
  const executions = await race(buyers.map(who => [who, 'settle_buyer', who.toUint8Array()]), c.swap);
  await waitForSettlements(pic, swap, buyers, executions.map(ok));
  await swap('launch');
  assert.equal((await stats()).live, true);
  const original = await Promise.all(buyers.map(member));
  const stake = c.pool / size - c.token_fee;
  for (const [i,n] of original.entries()) {
    assert.equal(key(n.owner), key(buyers[i]));
    assert.equal(n.stake, stake);
    assert.equal(await balance(c.token, c.governance, subaccount('stake', buyers[i])), stake);
  }
  let written = size + 1n;
  await checkQueue(0n, 0n, written, 0n);

  // The competing proposals include a pair of executable fee revisions,
  // both treasury assets, and some rejected proposals of every kind.
  const polls = buyers.slice(0,16).map((owner, i) => {
    const action = i < 8 ? motion : i < 12
      ? {tag:'ChangeFee', value:{revision:0n, fee:BigInt(i-6)*UNIT}}
      : {tag:'Grant', value:{icp:i<14, gross:UNIT, recipient:outsider.toUint8Array()}};
    return {owner, i, title:'Round one '+i, action, yes:i%2 === 0};
  });
  const requests = polls.map(p => [p.owner, 'propose', p.title, p.action]);
  const results = await race(requests);
  const winner = results.findIndex(r => 'ok' in r);
  assert.notEqual(winner, -1);
  for (const [i, result] of results.entries()) {
    if (i === winner) assert.equal(ok(result), 1n);
    else assert.match(result.err, /roll already building/);
    assert.deepEqual({...await member(buyers[i])}, {...original[i], held:i === winner ? UNIT : 0n});
  }
  polls[winner].id = 1n;
  executionSlots = cost[polls[winner].action.tag];
  await checkQueue(1n, 1n, ++written, size+1n);
  // No proposer continuation. Clock delivery alone publishes the first roll.
  await advance(61n);
  await pic.tick(4);
  await checkQueue(1n, 0n, ++written, size);
  for (const p of polls) {
    if (p.i === winner) continue;
    p.id = ok((await race([requests[p.i]]))[0]);
    executionSlots += cost[p.action.tag];
    await checkQueue(p.id, p.id, written+1n, p.id*size+1n);
    assert.equal(await read('continue_roll', p.id, 0n), size);
    written += 2n;
  }
  assert.equal(executionSlots, 12n);
  await checkQueue(16n, 0n, written, 16n*size);
  const waiting = [buyers[16], 'propose', 'Waiting member', motion];
  await assert.rejects(as(...waiting), /proposal limit/);
  assert.deepEqual(await member(buyers[16]), original[16]);
  await checkQueue(16n, 0n, written, 16n*size);

  // Every voter interleaves all 16 polls. No proposal may take a vote or
  // a reserved history slot from a neighbor. Check all 512 cells.
  const voters = buyers.slice(16,23);
  for (const who of voters) {
    const votes = await race(polls.map(p => [who, 'vote', p.id, p.yes]));
    for (const v of votes) assert.equal(ok(v), null);
    written += 16n;
  }
  const voted = new Set(voters.map(key));
  for (const p of polls) {
    const row = await proposal(p.id);
    assert.equal(row.status, 'Open');
    assert.equal(row.title, p.title);
    assert.equal(row.action.tag, p.action.tag);
    assert.equal(row.proposer, original[p.i].id);
    assert.equal((await member(p.owner)).held, UNIT);
    const seats = await read('ballots', p.id, 0n, 128);
    assert.equal(seats.length, Number(size));
    const sums = [0n,0n,0n];
    for (const seat of seats) {
      const expected = key(seat.owner) === key(p.owner) ? 1 :
        voted.has(key(seat.owner)) ? (p.yes ? 1 : 2) : 0;
      assert.equal(seat.vote, expected);
      assert.equal(seat.copied, false);
      sums[expected] += seat.power;
    }
    assert.equal(row.yes, sums[1]);
    assert.equal(row.no, sums[2]);
    assert.equal(row.total, sums[0]+sums[1]+sums[2]);
    assert.equal(row.supporters, p.yes ? 8n : 1n);
  }
  for (const result of await race(polls.map(p => [voters[0], 'vote', p.id, !p.yes]))) {
    assert.match(result.err, /already voted/);
  }
  await checkQueue(16n, 0n, written, 16n*(size-7n));
  // One decisive motion frees one slot, without waiting for any deadline.
  // The number required depends on which proposer won the first race.
  // Other proposers' existing holds reduce their power in later snapshots.
  const early = polls[0].id;
  const beforeClose = await proposal(early);
  const lastVoters = buyers.slice(23);
  const extra = await race(lastVoters.map(who => [who, 'vote', early, true]));
  const ballots = await read('ballots', early, 0n, 128);
  const weight = ballots.find(b => key(b.owner) === key(lastVoters[0])).power;
  const accepted = Number((beforeClose.total/2n - beforeClose.yes) / weight + 1n);
  assert.equal(extra.filter(r => 'ok' in r).length, accepted);
  for (const [i,result] of extra.entries()) {
    const seat = ballots.find(b => key(b.owner) === key(lastVoters[i]));
    assert.equal(seat.power, weight);
    assert.equal(seat.vote, 'ok' in result ? 1 : 0);
    if ('err' in result) assert.match(result.err, /not open/);
  }
  written += BigInt(accepted);
  const closed = await proposal(early);
  assert.equal(closed.status, 'Adopted');
  assert.equal(closed.yes, beforeClose.yes + BigInt(accepted)*weight);
  assert.equal((await member(polls[0].owner)).held, 0n);
  await checkQueue(15n, 0n, written, 15n*(size-7n));
  const abandoned = await as(...waiting);
  assert.equal(abandoned, 17n);
  await checkQueue(16n, abandoned, ++written, 15n*(size-7n)+size+1n);

  // When all 15 older proposals have expired they take priority over a
  // builder. Each successful timer wake must remove exactly one. A delayed
  // wake cancels the last roll, a timely wake below publishes it instead.
  async function drain(builder, seconds, perPoll, fee, cancel) {
    const due = (await read('proposals', builder-17n, 17)).filter(p => p.status === 'Open');
    assert.equal(due.length, 15);
    for (let i=0; i<=15; i++) {
      await advance(i === 0 ? seconds : 61n);
      await pic.tick(4);
      const left = BigInt(15-i);
      if (i < 15) {
        const closed = await proposal(due[i].id);
        assert.ok(['Adopted','Rejected'].includes(closed.status));
        if (closed.status === 'Rejected') executionSlots -= cost[closed.action.tag];
        assert.equal((await read('get_neuron', closed.proposer)).some.held, 0n);
        await checkQueue(left, builder, ++written, (left-1n)*perPoll+size+1n);
        assert.equal((await member(buyers[16])).held, fee);
      } else {
        await checkQueue(cancel ? 0n : 1n, 0n, ++written, cancel ? 0n : size);
        assert.equal((await proposal(builder)).status, cancel ? 'Cancelled' : 'Open');
      }
    }
  }
  await drain(abandoned, 6n*DAY, size-7n, UNIT, true);
  assert.equal(executionSlots, 6n); // Two fees and two grants.
  assert.deepEqual(await member(buyers[16]), original[16]);
  for (const p of polls) {
    const expected = p.yes ? 'Adopted' : 'Rejected';
    assert.equal((await proposal(p.id)).status, expected);
    assert.equal(await read('finalize', p.id), expected);
    assert.deepEqual({...await member(p.owner)}, {...original[p.i], fees:p.yes ? 0n : UNIT});
  }
  await checkQueue(0n, 0n, written, 0n);

  // Two competing changes to the same revision, two independent ledgers.
  // Funded members continue with a second full round under the new fee.
  const grants = [polls[12], polls[14]];
  const fees = [polls[8], polls[10]];
  const assets = [c.icp, c.token];
  const before = await Promise.all(assets.map(id => balance(id, outsider)));
  const treasury = await Promise.all(assets.map(id => balance(id, c.governance)));
  for (const grant of grants) await assert.rejects(read('execute_grant', grant.id), /timelock/);
  await advance(DAY);
  const attempts = await race([
    ...fees.map(p => [p.owner, 'execute_fee', p.id]),
    ...grants.map(p => [p.owner, 'execute_grant', p.id]),
  ]);
  const chosen = attempts.slice(0,2).findIndex(r => 'ok' in r);
  assert.notEqual(chosen, -1);
  assert.match(attempts[1-chosen].err, /stale policy revision/);
  const newFee = fees[chosen].action.value.fee;
  assert.equal((await stats()).fee, newFee);
  assert.equal((await stats()).revision, 1n);
  assert.equal((await proposal(fees[chosen].id)).status, 'Executed');
  assert.equal((await proposal(fees[1-chosen].id)).status, 'Adopted');
  const tasks = attempts.slice(2).map(ok);
  assert.notEqual(tasks[0], tasks[1]);
  for (const [i,p] of grants.entries()) {
    for (let n=0; n<120; n++) {
      if ((await read('payment_status', tasks[i])).some.status !== 'Pending') break;
      await pic.tick(4);
    }
    const task = (await read('payment_status', tasks[i])).some;
    const grant = (await read('grant', p.id)).some;
    assert.equal(task.status, 'Confirmed');
    assert.equal(grant.status, 'Confirmed');
    assert.equal(grant.execution, tasks[i]);
    assert.equal(grant.operation_id.some, task.operation_id);
    assert.equal(grant.block.some, task.block.some);
    assert.equal(key(grant.recipient), key(outsider));
    assert.equal(grant.icp, i === 0);
    assert.equal((await proposal(p.id)).status, 'Executed');
    assert.equal(await read('execute_grant', p.id), tasks[i]);
    assert.equal(await balance(assets[i], outsider), before[i]+UNIT-(i ? c.token_fee : c.icp_fee));
    assert.equal(await balance(assets[i], c.governance), treasury[i]-UNIT);
    assert.equal((await read('budget', i === 0)).reserved, 0n);
  }
  await consumed([
    [30, fees[chosen].id, -1],
    ...grants.flatMap(p => [[31, p.id, -1], [35, p.id, -1]]),
  ]);
  executionSlots -= 5n;
  assert.equal(executionSlots, 1n); // Stale adoption remains reserved through expiry.
  await checkQueue(0n, 0n, written, 0n);
  const retained = await read('proposals', 0n, 17);
  assert.equal(retained.length, 17);

  // All 15 published motions reach their deadline together. Just before
  // that, let the cancelled member refile. No manual continuation or
  // finalization is allowed to hide a timer stall in this round.
  for (const owner of buyers.slice(0,15)) {
    const id = await as(owner, 'propose', 'Second round', motion);
    assert.equal(await read('continue_roll', id, 0n), size);
    assert.equal((await member(owner)).held, newFee);
    written += 2n;
  }
  await advance(4n*DAY-61n);
  const retry = await as(...waiting);
  assert.equal(retry, 33n);
  await checkQueue(16n, retry, ++written, 16n*size+1n);
  await drain(retry, 61n, size, newFee, false);
  const published = await proposal(retry);
  assert.equal(published.opened - published.created, 16n*61n);
  assert.equal((await member(buyers[16])).held, newFee);
  // One Yes out of 32 exceeds the 3% floor. Without further votes the
  // last motion also settles and the member is free to propose again.
  await advance(4n*DAY);
  await pic.tick(4);
  // The same wake must service the last motion and release the expired
  // fee mandate. Neither action may monopolize the timer.
  const stale = fees[1-chosen].id;
  await consumed([[23, retry, -Number(size)], [36, stale, -1]]);
  executionSlots -= 1n;
  assert.equal(executionSlots, 0n);
  await assert.rejects(read('execute_fee', stale), /execution window expired/);
  await checkQueue(0n, 0n, written, 0n);
  const second = await read('proposals', 17n, 16);
  assert.equal(second.length, 16);
  for (const row of second) {
    assert.equal(row.status, 'Adopted');
    assert.equal(row.fee, newFee);
  }
  assert.deepEqual(await read('proposals', 0n, 17), retained);
  for (const [i,owner] of buyers.entries()) {
    assert.deepEqual({...await member(owner)}, {...original[i], fees:i<16 && i%2 ? UNIT : 0n});
  }
  return {members:size, rounds:2, proposals:retry, firstBatchVotes:112+accepted,
    concurrentExecutions:tasks, cancelled:abandoned, recovered:retry, councilRecords:written};
}
