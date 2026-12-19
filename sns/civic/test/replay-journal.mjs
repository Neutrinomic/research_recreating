// Read the complete certified swap Funds chain at three stable points.
// This scenario uses each public action kind, including a queued refund
// that expires before its first ledger call and a fresh, successful refund.
import assert from 'node:assert/strict';
import {checkFunds} from './cert/funds-replay.mjs';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

// Pause dispatch after the balance read starts, before the refund is
// scheduled. The payment remains admitted for a full day without a debit.
async function expiredRefund(ctx, env, owner) {
  const {config: c, pic, sender, advance, call} = env;
  const {refund, set_dispatch_paused: pause} = ctx.baseline.wire;
  const submit = (method, sender, args) => pic.client.submitCall({
    canisterId: c.swap, sender, method: method.methodName, payload: method.encodeRequest(args),
  });
  const reply = async (method, ticket) =>
    method.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  const pending = await submit(refund, owner, []);
  await pic.tick();
  const gate = await submit(pause, sender, [true]);
  assert.equal((await reply(pause, gate)).paused, true);
  const result = await reply(refund, pending);
  assert.ok('ok' in result, result.err);
  await advance(DAY);
  const row = (await call('swap', owner, 'payment_status', result.ok)).some;
  assert.equal(row.stage, 'Authorize');
  assert.equal(row.status, 'Pending');
  assert.equal((await call('swap', sender, 'set_dispatch_paused', false)).paused, false);
  return result.ok;
}

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, sender, buyers, transfer, balance, advance, call} = env;
  const swap = (...args) => call('swap', sender, ...args);
  const owner = buyers[0];
  const escrow = await swap('deposit_subaccount', owner);
  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp, buyer, c.swap, await swap('deposit_subaccount', buyer),
      (buyer === owner ? 4n : 3n) * UNIT);
    assert.equal(await call('swap', buyer, 'confirm_bid'), 3n * UNIT);
  }
  await pic.stopCanister({canisterId: c.token, sender});
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const buyer of buyers) ids.push(await swap('settle_buyer', buyer));
  const routes = new Map();
  const fundingHolds = await waitForSettlements(pic, swap, buyers, ids, 'Fund');
  for (const [i, row] of fundingHolds.entries()) {
    routes.set(row.operation_id.some, {owner: buyers[i], execution: ids[i], leg: 'fund', gross: c.pool / 4n});
  }
  const initial = await checkFunds(env, ctx.baseline, routes, {records: 4, reserved: 12, paid: 0});
  await pic.startCanister({canisterId: c.token, sender});
  await pic.stopCanister({canisterId: c.icp, sender});
  await advance(360n);
  for (const id of ids) await swap('resume_settlement', id);
  const sweepHolds = await waitForSettlements(pic, swap, buyers, ids, 'Collect');
  for (const [i, row] of sweepHolds.entries()) {
    routes.set(row.operation_id.some, {owner: buyers[i], execution: ids[i], leg: 'sweep', gross: 3n * UNIT});
  }
  const funded = await checkFunds(env, ctx.baseline, routes, {records: 16, reserved: 4, paid: 4}, initial);
  await pic.startCanister({canisterId: c.icp, sender});
  await advance(360n);
  for (const id of ids.toReversed()) await swap('resume_settlement', id);
  const settled = await waitForSettlements(pic, swap, buyers, ids);
  for (const [i, buyer] of buyers.entries()) {
    const row = await swap('buyer', buyer);
    assert.deepEqual(row.funding_operation, fundingHolds[i].operation_id);
    assert.deepEqual(row.sweep_operation, sweepHolds[i].operation_id);
    assert.deepEqual(row.sweep_operation, settled[i].operation_id);
    assert.equal(row.execution.some, ids[i]);
    assert.equal(row.stake, c.pool / 4n - c.token_fee);
    const stake = await call('governance', sender, 'staking_account', buyer);
    assert.equal(await balance(c.token, c.governance, stake), row.stake);
    const deposit = await swap('deposit_subaccount', buyer);
    assert.equal(await balance(c.icp, c.swap, deposit), buyer === owner ? UNIT : 0n);
  }
  assert.equal(await swap('launch'), null);
  assert.equal(await balance(c.icp, c.governance), 4n * (3n * UNIT - c.icp_fee));

  const before = await balance(c.icp, owner);
  for (const generation of [1n, 2n]) {
    const declined = generation === 1n;
    const id = declined ? await expiredRefund(ctx, env, owner) : await call('swap', owner, 'refund');
    let row;
    for (let i = 0; i < 80; i++) {
      await pic.tick(2);
      row = (await swap('payment_status', id)).some;
      if (row.status !== 'Pending') break;
    }
    routes.set(row.operation_id, {owner, execution: id, leg: 'refund', gross: UNIT, generation});
    assert.equal(row.status, declined ? 'Declined' : 'Confirmed');
    const buyer = await swap('buyer', owner);
    assert.equal(buyer.refund_generation, generation);
    assert.equal(buyer.refund_operation.some, row.operation_id);
    assert.equal(buyer.refund_pending, 0n);
    assert.equal(buyer.last_refund, declined ? 0n : UNIT - c.icp_fee);
    assert.equal(await balance(c.icp, c.swap, escrow), declined ? UNIT : 0n);
    assert.equal(await balance(c.icp, owner), before + buyer.last_refund);
  }
  assert.equal(routes.size, 10);
  await checkFunds(env, ctx.baseline, routes, {records: 28, reserved: 0, paid: 9}, funded);
}
