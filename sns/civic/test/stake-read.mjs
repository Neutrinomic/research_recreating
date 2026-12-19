// A low or unavailable balance must not consume Council history. For a
// viable request, only the observation made under the read nonce counts.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const YEAR = DAY * 365n + DAY / 4n;
const minimum = 10n * UNIT;

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, buyers, outsider, sender, call, transfer, balance, advance} = env;
  const as = (owner, ...args) => call('governance', owner, ...args);
  const read = (...args) => as(outsider, ...args);
  const swap = (...args) => call('swap', outsider, ...args);
  const capacity = async () => Promise.all([1, 3].map(async id => (await read('history_capacity', id)).some));
  const stake = async owner => (await read('member', owner))?.some?.stake ?? 0n;
  const claim = () => read('claim', YEAR);
  const refund = () => read('refund_unstaked');
  async function paid(id) {
    for (let i = 0; i < 100; i++) {
      const row = (await read('payment_status', id)).some;
      if (row.status === 'Confirmed') return;
      assert.equal(row.status, 'Pending');
      await pic.tick(2);
    }
    assert.fail('payment still pending');
  }

  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), 3n * UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  const [donor] = buyers;
  await as(donor, 'start_dissolving');
  await advance(366n * DAY);
  await paid(await as(donor, 'disburse'));
  const vault = await read('staking_account', outsider);
  const deposit = amount => transfer(c.token, donor, c.governance, vault, amount);
  const held = () => balance(c.token, c.governance, vault);
  const before = await capacity();
  for (let i = 0; i < 8; i++) {
    await assert.rejects(claim(), /stake out of range/);
    await assert.rejects(refund(), /balance must be above fee/);
  }
  assert.deepEqual(await capacity(), before, 'empty requests changed history');
  await pic.stopCanister({canisterId:c.token, sender});
  await assert.rejects(claim(), /ledger call unavailable/);
  await assert.rejects(refund(), /ledger call unavailable/);
  await pic.startCanister({canisterId:c.token, sender});
  await deposit(c.token_fee);
  await assert.rejects(refund(), /balance must be above fee/);
  await deposit(minimum - c.token_fee - 1n);
  await assert.rejects(claim(), /stake out of range/);
  assert.equal(await read('member', outsider), null);
  assert.equal(await read('stake_exit', outsider), null);
  assert.deepEqual(await capacity(), before, 'refusal consumed history');

  // Top up to the exact threshold and admit both requests before driving
  // any callbacks. The original owner may acquire only one of these rights.
  await deposit(1n);
  assert.equal(await held(), minimum);
  const batch = [];
  for (const [m, args] of [[ctx.baseline.wire.claim, [YEAR]], [ctx.baseline.wire.refund_unstaked, []]]) {
    const ticket = await pic.client.submitCall({
      canisterId:c.governance, sender:outsider, method:m.methodName, payload:m.encodeRequest(args),
    });
    batch.push([m, ticket]);
  }
  const replies = [];
  for (const [m, ticket] of batch) {
    replies.push(m.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body)));
  }
  assert.equal(replies.filter(r => 'ok' in r).length, 1);
  assert.match(replies.find(r => 'err' in r).err, /in progress/);
  const claimed = 'ok' in replies[0];
  if (!claimed) await paid(replies[1].ok);
  assert.equal(await stake(outsider), claimed ? minimum : 0n);
  assert.equal(await held(), claimed ? minimum : 0n);
  assert.equal(await balance(c.token, outsider), claimed ? 0n : minimum - c.token_fee);
  const [cq, fq] = await capacity();
  assert.equal(cq.reserved, 0n);
  assert.equal(fq.reserved, 0n);
  assert.equal(cq.written - before[0].written, claimed ? 2n : 3n);
  assert.equal(fq.written - before[1].written, claimed ? 0n : 2n);
  const page = await read('history_page', 1, before[0].written, 16);
  const rows = page.blocks.map(({block}) => Buffer.from(block.disclosure.value.payload));
  assert.deepEqual(rows.map(row => row[5]), claimed ? [3,5] : [3,82,85]);
  assert.equal(rows[0].readBigUInt64BE(6), 1n);
  await checkClosedHistories(env, ctx.baseline, [['governance',1], ['governance',3]]);
  return {refusals:20, historyUsedByRefusals:0, claimed};
}
