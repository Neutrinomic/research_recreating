// Three independent installations on the ordinary image. Only the sale
// timer drives closure, both admission batches, the residue and activation.
// Extra replica rounds let callbacks run without advancing a second minute.
import assert from 'node:assert/strict';
import {setup, UNIT} from './harness.mjs';
import {key, subaccount, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

async function saleFixture(ctx, options) {
  const env = await setup(ctx, options);
  const {config: c, pic, outsider, call, balance, transfer, advance} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const sale = () => swap('sale');
  const buyer = owner => swap('buyer', owner);
  const execution = owner => swap('refund_execution', owner);
  const refund = owner => call('swap', owner, 'refund');
  const held = owner => balance(c.icp, c.swap, subaccount('swap', owner));
  const wallet = owner => balance(c.icp, owner);
  async function deposit(owner, gross, confirm) {
    await transfer(c.icp, owner, c.swap, subaccount('swap', owner), gross);
    if (confirm) assert.equal(await call('swap', owner, 'confirm_bid'), UNIT);
    return wallet(owner);
  }
  async function minute() {
    await advance(61n);
    await pic.tick(40);
  }
  async function capacity() {
    return Promise.all([2, 3].map(async id => (await swap('history_capacity', id)).some));
  }
  const receipts = new Set(), operations = new Set(), executions = new Set();
  async function receipt(id, ledger, from, to, sub, gross, fee) {
    const row = (await swap('payment', id)).some;
    assert.equal(row.id, id);
    assert.equal(key(row.ledger), key(ledger));
    assert.equal(key(row.sender), key(c.swap));
    assert.equal(key(row.from), key(from));
    assert.equal(key(row.to), key(to));
    assert.equal(key(row.sub), key(sub));
    assert.equal(row.gross, gross);
    assert.equal(row.fee, fee);
    assert.equal(row.attempts, 1);
    assert.equal(row.failed, false);
    assert.equal(typeof row.block.some, 'bigint');
    const index = key(ledger) + '/' + row.block.some;
    assert.ok(!receipts.has(index) && !operations.has(id), 'duplicate receipt or operation');
    receipts.add(index);
    operations.add(id);
    return row;
  }
  async function returned(owner, gross, before, generation, manual = false) {
    const request = manual ? await refund(owner) : undefined;
    const id = (await execution(owner))?.some;
    assert.equal(typeof id, 'bigint');
    if (manual) assert.equal(id, request);
    assert.ok(!executions.has(id));
    executions.add(id);
    for (let round = 0; round < 100; round++) {
      const row = (await swap('payment_status', id)).some;
      if (row.status === 'Pending') {
        await pic.tick(4);
        continue;
      }
      assert.equal(row.status, 'Confirmed');
      assert.equal(row.stage, 'Done');
      assert.equal(row.id, id);
      const p = await receipt(row.operation_id, c.icp, subaccount('swap', owner), owner, [], gross, c.icp_fee);
      assert.equal(row.block.some, p.block.some);
      const record = await buyer(owner);
      assert.equal(record.refund_operation.some, p.id);
      assert.equal(record.refund_generation, generation);
      assert.equal(record.last_refund, gross - c.icp_fee);
      assert.equal(record.refund_pending, 0n);
      assert.equal(await held(owner), 0n);
      assert.equal(await wallet(owner), before + gross - c.icp_fee);
      await assert.rejects(refund(owner), /above fee|empty/);
      assert.equal((await execution(owner)).some, id);
      return id;
    }
    assert.fail('refund never completed for ' + key(owner));
  }
  async function checkIdle() {
    const history = await capacity();
    for (const chain of history) assert.equal(chain.reserved, 0n);
    const payments = await swap('payments', 1n, 64);
    assert.equal(payments.length, operations.size);
    for (const p of payments) assert.ok(operations.has(p.id));
    await minute();
    assert.deepEqual(await capacity(), history);
    assert.deepEqual(await swap('payments', 1n, 64), payments);
  }
  return {...env, swap, gov, sale, buyer, execution, held, refund, deposit, minute, receipt, returned, checkIdle};
}

async function capped(ctx) {
  const gross = 1000n * UNIT;
  const {config: c, buyers, pic, swap, gov, sale, balance, deposit, minute, receipt, returned,
    execution, held, checkIdle} = await saleFixture(ctx, {
      count: 17, max_bid: UNIT, cap: 17n * UNIT, pool: 17n * gross + 2n, token_fee: 1n,
    });
  await swap('open_sale');
  for (const owner of buyers.slice(0, 16)) await deposit(owner, UNIT, true);
  await minute();
  assert.equal((await sale()).phase, 'Open');
  assert.equal((await swap('payments', 1n, 64)).length, 0);
  const last = buyers[16];
  const before = await deposit(last, 2n * UNIT, true);
  await minute();
  const first = await swap('buyers_page', 0n, 17);
  assert.equal((await sale()).phase, 'Committed');
  assert.equal(first.filter(b => b.execution !== null).length, 16);
  assert.equal(first[16].execution, null);
  const ids = first.slice(0, 16).map(b => b.execution.some);
  await waitForSettlements(pic, swap, buyers.slice(0, 16), ids);
  assert.equal((await sale()).settled, 16n);
  assert.equal((await gov('stats')).live, false);
  await minute();
  const rows = await swap('buyers_page', 0n, 17);
  ids.push(rows[16].execution.some);
  const done = await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(new Set(done.map(row => row.neuron)).size, 17);
  for (let i = 0; i < 3 && !(await sale()).residue_paid; i++) await minute();
  const paid = await sale();
  assert.equal(paid.allocated, 17n * gross);
  assert.equal(paid.residue_pending, 0n);
  assert.equal(paid.residue_paid, true);
  await receipt(paid.residue_operation.some, c.token, [], c.governance, [], 2n, 1n);
  if (paid.phase !== 'Live') await minute();
  assert.equal((await sale()).phase, 'Live');
  assert.ok(BigInt(Math.floor(await pic.getTime() / 1000)) < c.closes);
  const stats = await gov('stats');
  assert.equal(stats.live, true);
  assert.equal(stats.neurons, 17n);
  assert.equal(stats.icp_treasury, c.cap - 17n * c.icp_fee);
  assert.equal(await balance(c.icp, c.governance), stats.icp_treasury);
  assert.equal(await balance(c.token, c.swap), 0n);
  assert.equal(await balance(c.token, c.governance), c.reserve + 1n);
  for (const [i, owner] of buyers.entries()) {
    const row = await swap('buyer', owner);
    const member = (await gov('member', owner)).some;
    assert.equal(key(row.owner), key(owner));
    assert.equal(row.accepted, UNIT);
    assert.equal(row.swept, true);
    assert.equal(row.execution.some, ids[i]);
    assert.equal(row.neuron, done[i].neuron);
    assert.equal(row.neuron, member.id);
    assert.equal(key(member.owner), key(owner));
    assert.equal(row.stake, gross - c.token_fee);
    assert.equal(member.stake, row.stake);
    assert.equal(row.sweep_operation.some, done[i].operation_id.some);
    const stake = subaccount('stake', owner);
    assert.equal(await balance(c.token, c.governance, stake), row.stake);
    await receipt(row.funding_operation.some, c.token, [], c.governance, stake, gross, c.token_fee);
    await receipt(row.sweep_operation.some, c.icp, subaccount('swap', owner), c.governance, [], UNIT, c.icp_fee);
    assert.equal(await held(owner), owner === last ? UNIT : 0n);
    assert.equal(await execution(owner), null);
  }
  assert.equal(await swap('close_sale'), 'Live');
  assert.equal(await swap('settle_buyer', last), ids[16]);
  assert.equal(await swap('launch'), null);
  assert.equal((await gov('history_capacity', 1)).some.written, 18n);
  await returned(last, UNIT, before, 1n, true);
  await checkIdle();
}

async function missedTarget(ctx) {
  const {config: c, buyers, sender, pic, swap, gov, sale, buyer, execution, held, balance,
    deposit, minute, returned, checkIdle} = await saleFixture(ctx,
      {count: 11, max_bid: UNIT, min_raise: 10n * UNIT + 1n});
  await swap('open_sale');
  const accepted = buyers.slice(0, 10), unconfirmed = buyers[10];
  const before = [];
  for (const [i, owner] of buyers.entries()) {
    before.push(await deposit(owner, i === 0 ? 2n * UNIT : UNIT, i < 10));
  }
  assert.equal((await sale()).raised, c.min_raise - 1n);
  await pic.stopCanister({canisterId: c.icp, sender});
  await pic.setTime(Number(c.closes) * 1000);
  await pic.tick(40);
  assert.equal((await sale()).phase, 'Aborted');
  assert.equal((await swap('payments', 1n, 64)).length, 0);
  await pic.startCanister({canisterId: c.icp, sender});
  await minute();
  const first = await swap('buyers_page', 0n, 10);
  assert.equal(first.length, accepted.length);
  for (const [i, row] of first.entries()) {
    assert.equal(key(row.owner), key(accepted[i]));
    assert.equal(row.refund_generation, i < 8 ? 1n : 0n);
  }
  // Queue a member request when the next timer is due. Either worker can
  // win a balance read. A stale refusal is safe only with one exact receipt.
  const owner = accepted[8];
  const method = ctx.baseline.wire.refund;
  await pic.advanceTime(61000);
  const result = await pic.client.updateCall({
    canisterId: c.swap, sender: owner, method: method.methodName, payload: method.encodeRequest([]),
  });
  const reply = method.decodeResponse(new Uint8Array(result.body));
  await pic.tick(40);
  if ('err' in reply) assert.match(reply.err, /stale|pending|empty|above fee/);
  else assert.equal(reply.ok, (await execution(owner)).some);
  const ids = [];
  for (const [i, p] of accepted.entries()) {
    ids.push(await returned(p, i === 0 ? 2n * UNIT : UNIT, before[i], 1n));
    assert.equal((await buyer(p)).execution, null);
  }
  assert.equal(await swap('close_sale'), 'Aborted');
  await assert.rejects(swap('launch'), /commit/);
  await assert.rejects(swap('settle_buyer', owner), /committed/);
  // Later top-ups and deposits outside the frozen roster stay manual.
  const topup = await deposit(accepted[0], UNIT, false);
  await minute();
  assert.equal(await execution(unconfirmed), null);
  assert.equal(await held(unconfirmed), UNIT);
  assert.equal((await execution(accepted[0])).some, ids[0]);
  assert.equal(await held(accepted[0]), UNIT);
  await returned(unconfirmed, UNIT, before[10], 1n, true);
  await returned(accepted[0], UNIT, topup, 2n, true);
  assert.equal((await sale()).settled, 0n);
  const stats = await gov('stats');
  assert.equal(stats.neurons, 0n);
  assert.equal(stats.live, false);
  assert.equal(await balance(c.icp, c.governance), 0n);
  assert.equal(await balance(c.token, c.swap), c.pool);
  await checkIdle();
}

async function unopened(ctx) {
  const {config: c, pic, buyers: [owner], swap, sale, deposit, minute, execution,
    held, refund, returned, checkIdle} = await saleFixture(ctx, {count: 1, max_bid: 2n * UNIT});
  const before = await deposit(owner, UNIT, false);
  await minute();
  assert.equal((await sale()).phase, 'Pending');
  await assert.rejects(refund(owner), /pending sale/);
  await pic.setTime(Number(c.closes) * 1000);
  await pic.tick(40);
  const aborted = await sale();
  assert.equal(aborted.phase, 'Aborted');
  assert.equal(aborted.buyers, 0n);
  assert.equal(await execution(owner), null);
  assert.equal(await held(owner), UNIT);
  await assert.rejects(swap('open_sale'), /cannot open/);
  await returned(owner, UNIT, before, 1n, true);
  await checkIdle();
}

export async function seed(ctx) {
  await capped(ctx);
  await missedTarget(ctx);
  await unopened(ctx);
  return {capped: 17, aborted: 10, unopened: 1};
}
