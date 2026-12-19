// Exercise two treasuries on one governance canister. A CIV payment
// stalls, another caller retries the rival proposal, and a later vote
// spends exactly the allowance that ages out of the rolling window.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, submitBatch, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const {pic, config: c, sender, buyers, outsider, call, transfer, balance} =
    await setup(ctx, {count: 4});
  const [a, b, d, e] = buyers;
  assert.equal(new Set([sender, ...buyers, outsider].map(key)).size, 6);
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const member = (owner, ...args) => call('governance', owner, ...args);
  const proposal = async id => (await gov('proposal', id)).some;
  const capacity = async () => (await gov('history_capacity', 1)).some;
  const payment = async op => (await gov('payment', op)).some;
  const execute = id => gov('execute_grant', id);
  const seconds = async () => BigInt(Math.floor(await pic.getTime() / 1000));
  async function at(second, offsetMs = 0) {
    assert.ok(second > await seconds());
    await pic.setTime(Number(second) * 1000 + offsetMs);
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
  assert.equal(await swap('launch'), null);
  const icpOpening = 4n * (c.max_bid - c.icp_fee);
  assert.equal((await gov('stats')).icp_treasury, icpOpening);
  assert.equal(await balance(c.icp, c.governance), icpOpening);
  assert.equal(await balance(c.token, c.governance), c.reserve);

  const gross = icp => (icp ? icpOpening : c.reserve) / 20n;
  const grant = (recipient, icp = false) => ({
    tag: 'Grant', value: {icp, recipient, gross: gross(icp)},
  });
  const change = (revision, fee) => ({tag: 'ChangeFee', value: {revision, fee}});
  async function file(owner, action, fee = UNIT) {
    const before = await capacity();
    const id = await member(owner, 'propose', 'Execute ' + action.tag, action);
    // Four seats and a single roll page, plus the execution records.
    const execution = action.tag === 'Grant' ? 2n : 1n;
    assert.equal((await capacity()).reserved, before.reserved + 5n + execution);
    assert.equal(await gov('continue_roll', id, 0n), 4n);
    for (const voter of buyers) if (owner !== voter) await member(voter, 'vote', id, true);
    const p = await proposal(id);
    assert.equal(p.status, 'Open');
    assert.equal(p.yes, p.total);
    assert.equal(p.fee, fee);
    assert.equal(p.deadline, p.opened + 5n * DAY);
    return id;
  }
  async function adopt(...ids) {
    const decided = (await proposal(ids[0])).deadline;
    await at(decided);
    for (const id of ids) {
      assert.equal(await gov('finalize', id), 'Adopted');
      assert.equal((await proposal(id)).decided, decided);
    }
    assert.equal((await gov('stats')).open, 0n);
    return decided + DAY;
  }
  async function feeChange(id, revision, fee) {
    assert.equal((await gov('stats')).revision, revision);
    await gov('execute_fee', id);
    assert.equal((await proposal(id)).status, 'Executed');
    await assert.rejects(gov('execute_fee', id), /already executed/);
    const stats = await gov('stats');
    assert.equal(stats.fee, fee);
    assert.equal(stats.revision, revision + 1n);
  }
  async function race(ids) {
    const m = ctx.baseline.wire.execute_grant;
    const replies = await submitBatch(pic, ids.map((id, i) => ({
      canisterId: c.governance, sender: buyers[i], method: m.methodName,
      payload: m.encodeRequest([id]),
    })));
    return replies.map(bytes => m.decodeResponse(bytes));
  }
  // Pause the dispatcher between the treasury read and admission. This
  // approval will outlive the 23-hour cutoff for its first ledger request.
  async function pauseBeforeSend(id) {
    const {execute_grant: start, set_dispatch_paused: pause} = ctx.baseline.wire;
    const submit = (method, sender, args) => pic.client.submitCall({
      canisterId: c.governance, sender, method: method.methodName, payload: method.encodeRequest(args),
    });
    const reply = async (method, ticket) =>
      method.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
    const request = await submit(start, outsider, [id]);
    await pic.tick();
    const gate = await submit(pause, sender, [true]);
    assert.equal((await reply(pause, gate)).paused, true);
    const result = await reply(start, request);
    assert.ok('ok' in result, result.err);
    return result.ok;
  }
  async function wait(execution, expected) {
    for (let round = 0; round < 120; round++) {
      const row = (await gov('payment_status', execution)).some;
      assert.equal(row.id, execution);
      if (row.status !== 'Pending') {
        assert.equal(row.status, expected);
        assert.equal(row.stage, expected === 'Blocked' ? 'Transfer' : 'Done');
        return row;
      }
      await pic.tick(2);
    }
    assert.fail('payment ' + execution + ' never reached ' + expected);
  }
  async function budget(icp, spent, pending = null) {
    const book = await gov('budget', icp);
    assert.equal(book.opening, icp ? icpOpening : c.reserve);
    assert.equal(book.limit, 2n * gross(icp));
    assert.equal(book.spent, spent * gross(icp));
    assert.equal(book.reserved, pending === null ? 0n : gross(icp));
    assert.equal(book.pending?.some ?? null, pending);
  }
  const operations = new Map(), blocks = new Set();
  async function paid(id, execution, recipient, icp = false, attempts = 1) {
    const row = await wait(execution, 'Confirmed');
    const receipt = await payment(row.operation_id);
    const payout = (await gov('grant', id)).some;
    assert.equal(payout.id, id);
    assert.equal(payout.status, 'Confirmed');
    assert.equal(payout.execution, execution);
    assert.equal(payout.operation_id.some, row.operation_id);
    assert.equal(payout.icp, icp);
    assert.equal(payout.confirmed, await seconds());
    assert.equal(payout.block.some, row.block.some);
    assert.equal(receipt.failed, false);
    assert.equal(receipt.block.some, row.block.some);
    assert.equal(receipt.attempts, attempts);
    assert.equal(key(receipt.ledger), key(icp ? c.icp : c.token));
    assert.equal(key(receipt.sender), key(c.governance));
    assert.equal(key(receipt.to), key(recipient));
    assert.equal(key(payout.recipient), key(recipient));
    assert.equal(receipt.gross, gross(icp));
    assert.equal(receipt.fee, icp ? c.icp_fee : c.token_fee);
    assert.equal((await proposal(id)).status, 'Executed');
    assert.equal(await execute(id), execution);
    operations.set(id, row.operation_id);
    blocks.add(key(receipt.ledger) + '/' + row.block.some);
    return payout.confirmed;
  }

  const ids = [await file(a, grant(d)), await file(b, grant(e))];
  const independent = await file(d, grant(outsider, true));
  const firstFee = await file(e, change(0n, 2n * UNIT));
  const unlock = await adopt(...ids, independent, firstFee);
  assert.equal((await capacity()).reserved, 7n, 'three grants and a fee change');
  await at(unlock - 1n);
  await assert.rejects(execute(ids[0]), /timelock/);
  await assert.rejects(gov('execute_fee', firstFee), /timelock/);
  await budget(false, 0n);
  await at(unlock);

  // Submit both mandates before either ledger balance read returns.
  // Stop the CIV ledger only after the winning Takt admission.
  const results = await race(ids);
  assert.equal(results.filter(r => 'ok' in r).length, 1);
  const winner = results.findIndex(r => 'ok' in r);
  const first = ids[winner], second = ids[1 - winner];
  const run = results[winner].ok;
  assert.match(results[1 - winner].err, /pending grant|treasury changed/);
  await pic.stopCanister({canisterId: c.token, sender});
  const held = await wait(run, 'Blocked');
  await pic.startCanister({canisterId: c.token, sender});
  const before = await payment(held.operation_id);
  assert.equal(before.attempts, 1);
  const retryWindow = (await gov('payment_retry_window',run)).some;
  assert.equal(retryWindow.earliest_ns,before.last_attempt+300_000_000_000n);
  assert.equal(retryWindow.expires_ns,before.created_at_time+23n*3600n*1_000_000_000n);
  assert.equal(before.block, null);
  assert.equal(await execute(first), run);
  assert.equal((await gov('grant', first)).some.status, 'Pending');
  await assert.rejects(execute(second), /pending grant/);
  assert.equal(await gov('grant', second), null);
  await assert.rejects(gov('resume_payment', run), /retry delay/);
  await budget(false, 0n, first);
  assert.equal((await capacity()).reserved, 6n, 'the blocked grant still owns its receipt');

  const wallet = await balance(c.icp, outsider);
  await paid(independent, await execute(independent), outsider, true);
  await budget(true, 1n);
  assert.equal(await balance(c.icp, outsider), wallet + gross(true) - c.icp_fee);
  assert.equal(await balance(c.icp, c.governance), icpOpening - gross(true));
  await feeChange(firstFee, 0n, 2n * UNIT);
  assert.equal((await capacity()).reserved, 3n, 'one blocked and one unstarted CIV grant');
  const later = await file(a, grant(outsider), 2n * UNIT);
  const nextFee = await file(b, change(1n, 3n * UNIT), 2n * UNIT);
  const rival = await file(d, change(1n, 4n * UNIT), 2n * UNIT);
  const queued = await file(e, grant(a, true), 2n * UNIT);
  await budget(false, 0n, first);
  assert.deepEqual(await payment(held.operation_id), before);
  assert.equal(await balance(c.token, c.governance), c.reserve);

  // The retry delay uses nanoseconds. Stay in the first eligible second.
  await at(unlock + 300n, 500);
  await gov('resume_payment', run);
  const confirmed = await paid(first, run, [d, e][winner], false, 2);
  assert.equal(await gov('payment_retry_window',run),null);
  const after = await payment(held.operation_id);
  assert.ok(after.last_attempt - before.last_attempt >= 300_000_000_000n);
  assert.deepEqual({...after}, {...before, attempts: 2, last_attempt: after.last_attempt, block: after.block});
  await budget(false, 1n);
  await at(unlock + 360n);
  const [retry, duplicate] = await race([second, second]);
  assert.ok('ok' in retry && 'ok' in duplicate);
  assert.equal(retry.ok, duplicate.ok);
  const secondConfirmed = await paid(second, retry.ok, [d, e][1 - winner]);
  await budget(false, 2n);
  for (const recipient of [d, e]) assert.equal(await balance(c.token, recipient), gross(false) - c.token_fee);

  const laterUnlock = await adopt(later, nextFee, rival, queued);
  assert.equal((await capacity()).reserved, 6n, 'two new grants and two fee revisions');
  await at(laterUnlock);
  await assert.rejects(execute(later), /rolling seven-day treasury cap/);
  await feeChange(nextFee, 1n, 3n * UNIT);
  await assert.rejects(gov('execute_fee', rival), /stale policy revision/);
  const beforeAttempt = await capacity();
  assert.equal(beforeAttempt.reserved, 5n);

  const previousBalance = await balance(c.icp, a);
  const oldRun = await pauseBeforeSend(queued);
  await budget(true, 1n, queued);
  assert.equal((await capacity()).reserved, 4n);
  await at(laterUnlock + DAY);
  const waiting = (await gov('payment_status', oldRun)).some;
  assert.equal(waiting.status, 'Pending');
  assert.equal(waiting.stage, 'Authorize');
  assert.equal((await member(sender, 'set_dispatch_paused', false)).paused, false);
  const declined = await wait(oldRun, 'Declined');
  assert.equal(declined.block, null);
  assert.equal((await payment(declined.operation_id)).failed, true);
  assert.equal((await gov('grant', queued)).some.status, 'Declined');
  assert.equal((await proposal(queued)).status, 'Adopted');
  await budget(true, 0n);
  assert.equal(await balance(c.icp, a), previousBalance);
  const afterDecline = await capacity();
  assert.equal(afterDecline.reserved, 3n, 'the declined grant spent its first receipt');
  const replacement = await execute(queued);
  assert.notEqual(replacement, oldRun);
  await paid(queued, replacement, a, true);
  const afterRetry = await capacity();
  assert.equal(afterRetry.reserved, afterDecline.reserved);
  assert.equal(afterRetry.remaining, afterDecline.remaining - 2n, 'fresh payment uses ordinary capacity');
  const attempts = await gov('history_page', 1, beforeAttempt.written, 4);
  assert.deepEqual(attempts.blocks.map(({block}) => {
    const record = Buffer.from(block.disclosure.value.payload);
    assert.equal(record.readBigUInt64BE(6), queued);
    return [record[5], record.readInt32BE(14)];
  }), [[31, -1], [33, -1], [31, 1], [35, -1]]);
  assert.deepEqual((await gov('payment_status', oldRun)).some, declined);
  assert.ok(operations.get(queued) > declined.operation_id);
  assert.equal(await balance(c.icp, a), previousBalance + gross(true) - c.icp_fee);
  assert.equal(await balance(c.icp, c.governance), icpOpening - 2n * gross(true));

  await at(confirmed + 7n * DAY - 1n);
  await assert.rejects(execute(later), /rolling seven-day treasury cap/);
  assert.equal(await gov('grant', later), null);
  assert.equal((await proposal(later)).status, 'Adopted');
  await budget(false, 2n);
  assert.equal(await balance(c.token, outsider), 0n);

  // One charge expires while the second is still active. The same
  // proposal must work immediately, without a new vote or fee.
  await at(confirmed + 7n * DAY);
  await budget(false, 1n);
  await budget(true, 1n);
  await paid(later, await execute(later), outsider);
  await budget(false, 2n);
  await at(secondConfirmed + 7n * DAY);
  await budget(false, 1n);
  assert.equal(await balance(c.token, outsider), gross(false) - c.token_fee);
  assert.equal(await balance(c.token, c.governance), c.reserve - 3n * gross(false));
  assert.equal(new Set([...operations.values(), declined.operation_id]).size, 6);
  assert.equal(blocks.size, 5);
  // Only the stale fee revision still owns a slot. The next due keeper
  // retires it at expiry without changing the historical vote.
  const beforeExpiry = await capacity();
  assert.equal(beforeExpiry.reserved, 1n);
  const mandate = await proposal(rival);
  assert.equal(mandate.status, 'Adopted');
  await at(mandate.decided + 8n * DAY);
  await assert.rejects(gov('execute_fee', rival), /execution window expired/);
  assert.deepEqual(await proposal(rival), mandate);
  assert.equal((await capacity()).written, beforeExpiry.written + 1n);
  const expiry = await gov('history_page', 1, beforeExpiry.written, 1);
  const released = Buffer.from(expiry.blocks[0].block.disclosure.value.payload);
  assert.equal(released[5], 36);
  assert.equal(released.readBigUInt64BE(6), rival);
  assert.equal(released.readInt32BE(14), -1);
  for (const chain of [1, 3, 4]) assert.equal((await gov('history_capacity', chain)).some.reserved, 0n);
  // Every admission and release is recorded once, including the declined
  // operation. A resend appends only to Funds. Refusals append nothing.
  const events = [
    ['Hold', first], ['Hold', independent], ['Paid', independent],
    ['Retry', first], ['Paid', first], ['Hold', second], ['Paid', second],
    ['Hold', queued, declined.operation_id], ['Declined', queued, declined.operation_id],
    ['Hold', queued], ['Paid', queued], ['Hold', later], ['Paid', later],
  ];
  for (const [chain, tags] of [[3, ['', 'Hold', 'SwapRetry', 'Paid', 'Declined', 'MintBook', 'Retry']],
                               [4, ['', 'Hold', 'Paid', 'Declined']]]) {
    const page = await gov('history_page', chain, 0n, 16);
    const observed = page.blocks.map(({block}) => {
      const payload = Buffer.from(block.disclosure.value.payload);
      return [tags[payload[5]], payload.readBigUInt64BE(6)];
    });
    const expected = events.filter(([event]) => tags.includes(event))
      .map(([event, id, operation]) => [event, chain === 4 ? id : operation ?? operations.get(id)]);
    assert.deepEqual(observed, expected);
  }
  return {first, second, independent, later, queued, firstFee, nextFee, rival, confirmed, secondConfirmed};
}
