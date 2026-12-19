// The governance payment engine shares one queue for direct exits and
// surplus refunds. The latter already owns a balance-read lock on callback.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const count = 131;
  const {pic, config: c, buyers, outsider, sender, call, advance, transfer, balance} =
    await setup(ctx, {count, max_bid: UNIT, cap: BigInt(count) * UNIT});
  const as = (owner, ...args) => call('governance', owner, ...args);
  const read = (...args) => as(outsider, ...args);
  const swap = (...args) => call('swap', outsider, ...args);
  const exits = buyers.slice(0, 128);
  const [delayed, extra, other] = buyers.slice(128);
  const disburse = owner => as(owner, 'disburse');
  const history = async chain => (await read('history_capacity', chain)).some;
  async function wait(id, expected) {
    for (let round = 0; round < 200; round++) {
      const row = (await read('payment_status', id)).some;
      if (row.status === expected) return row;
      assert.equal(row.status, 'Pending');
      await pic.tick(4);
    }
    assert.fail('payment ' + id + ' did not reach ' + expected);
  }

  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  for (let i = 0; i < count; i += 40) {
    const group = buyers.slice(i, i + 40);
    const ids = [];
    for (const owner of group) ids.push(await swap('settle_buyer', owner));
    await waitForSettlements(pic, swap, group, ids);
  }
  assert.equal(await swap('launch'), null);
  for (const owner of buyers) await as(owner, 'start_dissolving');
  await advance(366n * DAY);

  // Two inactive accounts have independently refundable deposits.
  await wait(await disburse(other), 'Confirmed');
  const otherSub = await read('staking_account', other);
  await transfer(c.token, other, c.governance, otherSub, UNIT);
  const otherBefore = await balance(c.token, other);
  await wait(await disburse(extra), 'Confirmed');
  const sub = await read('staking_account', extra);
  await transfer(c.token, extra, c.governance, sub, UNIT);
  const before = await balance(c.token, extra);
  await pic.stopCanister({canisterId: c.token, sender});
  const ids = [];
  for (const owner of exits) ids.push(await disburse(owner));
  assert.equal(new Set(ids).size, exits.length);
  for (const id of ids) assert.equal((await wait(id, 'Blocked')).stage, 'Transfer');
  await pic.startCanister({canisterId: c.token, sender});

  const council = await history(1);
  const funds = await history(3);
  assert.equal(council.reserved, 128n);
  assert.equal(funds.reserved, 128n);
  const prior = await read('member', delayed);
  assert.equal(await disburse(exits[0]), ids[0]);
  await assert.rejects(disburse(delayed), /^Error: disburse refused: payment queue full$/);
  assert.deepEqual(await read('member', delayed), prior);
  assert.deepEqual(await history(1), council);
  assert.equal(await read('stake_exit', delayed), null);
  const old = await read('stake_exit', extra);
  // A queue that is already full must not consume any read records.
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(as(extra, 'refund_unstaked'), /^Error: refund_unstaked refused: payment queue full$/);
    assert.deepEqual(await history(1), council);
    assert.deepEqual(await history(3), funds);
    assert.deepEqual(await read('stake_exit', extra), old);
    assert.equal(await balance(c.token, c.governance, sub), UNIT);
  }
  await advance(301n);
  await read('resume_payment', ids[0]);
  await wait(ids[0], 'Confirmed');

  // With one free slot, both owners pass preview. The later callback
  // must release its nonce when the other payment consumes the slot.
  const available = await history(1);
  assert.equal(available.reserved, 127n);
  const owners = [extra, other];
  const method = ctx.baseline.wire.refund_unstaked;
  const tickets = [];
  for (const owner of owners) {
    tickets.push(await pic.client.submitCall({
      canisterId: c.governance, sender: owner, method: method.methodName, payload: method.encodeRequest([]),
    }));
  }
  const replies = [];
  for (const ticket of tickets) {
    replies.push(method.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body)));
  }
  const admitted = replies.findIndex(r => 'ok' in r);
  assert.ok(admitted >= 0);
  assert.equal(replies[1 - admitted].err, 'payment queue full');
  await wait(replies[admitted].ok, 'Confirmed');
  const after = await history(1);
  assert.equal(after.written, available.written + 5n);
  assert.equal(after.reserved, available.reserved);
  const seen = await read('history_page', 1, available.written, 16);
  const rows = seen.blocks.map(({block}) => Buffer.from(block.disclosure.value.payload));
  assert.deepEqual(rows.map(b => b[5]), [3,3,82,4,85]);
  assert.ok(rows.slice(0, 2).some(b => b.readBigUInt64BE(6) === rows[3].readBigUInt64BE(6)));
  // Immediate retry would encounter the five-minute read lock if cleanup failed.
  await wait(await as(owners[1 - admitted], 'refund_unstaked'), 'Confirmed');
  await wait(await disburse(delayed), 'Confirmed');
  assert.equal(await balance(c.token, other), otherBefore + UNIT - c.token_fee);
  assert.equal(await balance(c.token, c.governance, otherSub), 0n);
  assert.equal(await balance(c.token, extra), before + UNIT - c.token_fee);
  assert.equal(await balance(c.token, c.governance, sub), 0n);
  for (const id of ids.slice(1)) await read('resume_payment', id);
  const stake = c.pool / BigInt(count) - c.token_fee;
  for (const id of ids) await wait(id, 'Confirmed');
  for (const owner of [...exits, delayed]) {
    assert.equal((await read('member', owner)).some.stake, 0n);
    assert.equal(await balance(c.token, owner), stake - c.token_fee);
  }
  assert.equal((await history(1)).reserved, 0n);
  assert.equal((await history(3)).reserved, 0n);
  return {blocked: ids.length, recovered: ids.length, preflightRefusals: 2, readsReleased: 1, fresh: 3};
}
