// Exercise Civic's own upgrade check under the simulated PocketIC controller.
// No previous layout, cross-version install or new upgrade authority is used.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {originalClient} from './original-client.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const env = await setup(ctx, {count:4});
  const {pic, config:c, buyers, outsider, sender, call, transfer, balance, advance} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const as = (who,...args) => call('governance', who, ...args);
  const read = (...args) => as(outsider, ...args);
  await swap('open_sale');
  const ids = [];
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), 3n * UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, ids);
  await swap('launch');
  const [proposer, voter, last, leaving] = buyers;
  const prior = await originalClient(env);
  const pause = async value => {
    const status = await as(sender, 'set_dispatch_paused', value);
    assert.equal(status.paused, value);
    assert.equal(status.pending_call_callbacks, 0n);
    assert.equal(status.pending_timer_callbacks, 0);

  };
  const keep = () => keepImage(pic, sender, c.governance, ctx.baseline);
  await as(leaving,'start_dissolving');
  await advance(366n * DAY);
  const motion = await as(proposer, 'propose', 'Retain the public roll', {tag:'Motion',value:null});
  await read('continue_roll', motion, 0n);
  const open = await read('proposal', motion);
  assert.equal(open.some.status, 'Open');
  const roll = await read('ballots', motion, 0n, 128);
  assert.equal(roll.length, 3);

  // The pending receipt outlives the callback. Pausing an idle dispatcher
  // therefore cannot, by itself, give the controller a drained system.
  await pic.stopCanister({canisterId:c.token, sender});
  const id = await as(leaving,'disburse');
  async function wait(status) {
    for (let turn=0; turn<100; turn++) {
      const row = (await read('payment_status', id)).some;
      if (row.status === status) return row;
      assert.equal(row.status, 'Pending');
      await pic.tick(2);
    }
    assert.fail('payment did not reach ' + status);
  }
  const blocked = await wait('Blocked');
  const inspect = async () => ({
    config: await read('config'), stats: await read('stats'),
    motion: await read('proposal', motion), ballots: await read('ballots', motion, 0n, 128),
    member: await read('member', leaving), receipt: await read('payment', blocked.operation_id),
    status: await read('payment_status', id), exit: await read('stake_exit', leaving),
    logs: await Promise.all([1, 3].map(chain => read('history_page', chain, 0n, 16))),
    holds: await Promise.all([1, 3].map(chain => read('history_capacity', chain))),
  });
  await pic.startCanister({canisterId:c.token, sender});
  await advance(301n);
  await pic.tick(5);
  await pause(true);
  const pending = await inspect();
  assert.equal(pending.member.some.withdrawing, true);
  assert.equal(pending.holds[1].some.reserved, 1n);
  await assert.rejects(keep(), /unfinished workflows or calls/);
  // The token ledger is running again. An empty owner's first balance
  // query can distinguish a paused dispatcher from a live ledger read.
  assert.equal(await balance(c.token, outsider), 0n);
  await assert.rejects(read('claim', 366n * DAY), /ledger call unavailable/);
  assert.deepEqual(await inspect(), pending);
  await pause(false);
  assert.equal(await balance(c.token, leaving), 0n);
  await read('resume_payment', id);
  const confirmed = await wait('Confirmed');
  assert.equal(confirmed.operation_id, blocked.operation_id);
  const net = c.pool / 4n - 2n * c.token_fee;
  assert.equal(await balance(c.token, leaving), net);
  await advance(3n);
  await pic.tick(6);
  await pause(true);
  const retained = await inspect();
  assert.equal(retained.holds[1].some.reserved, 0n);
  assert.deepEqual(retained.motion, open);
  assert.deepEqual(retained.ballots, roll);
  assert.equal(retained.member.some.stake, 0n);
  await keep();
  await assert.rejects(read('claim', 366n * DAY), /stake out of range/);
  assert.deepEqual(await inspect(), retained);
  assert.ok('ok' in await prior.send(voter, 'vote', motion, true));
  assert.equal((await read('proposal', motion)).some.status, 'Adopted');
  await assert.rejects(as(last, 'vote', motion, false), /not open/);
  await read('resume_payment', id);
  assert.equal(await balance(c.token, leaving), net);
  await checkClosedHistories(env, ctx.baseline, [['governance', 1], ['governance', 3]]);
  return {motion, id, operation:confirmed.operation_id, paid:net};
}
