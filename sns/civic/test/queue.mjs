// Occupy every payment slot with real swap refunds in a disposable PocketIC.
// Pause scheduling only after initiating the balance reads. Thus each refund
// has a funded escrow while its Takt transfer reaches a stopped ledger.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
export {args} from './harness.mjs';

const limit = 128;

export async function seed(ctx) {
  const {pic, config: c, buyers, sender, outsider, call, transfer, balance, advance} =
    await setup(ctx, {count: limit + 1});
  const read = (...args) => call('swap', outsider, ...args);
  const refund = owner => call('swap', owner, 'refund');
  const pendingOwners = buyers.slice(0, limit);
  const last = buyers[limit];
  const escrow = owner => read('deposit_subaccount', owner);
  const held = async owner => balance(c.icp, c.swap, await escrow(owner));
  const history = async () => Promise.all([2, 3].map(async chain =>
    (await read('history_capacity', chain)).some));
  const status = async id => (await read('payment_status', id)).some;
  async function wait(id, expected) {
    for (let round = 0; round < 200; round++) {
      const row = await status(id);
      if (row.status === expected) return row;
      assert.equal(row.status, 'Pending');
      await pic.tick(4);
    }
    assert.fail('payment ' + id + ' did not reach ' + expected);
  }

  await read('open_sale');
  const original = [];
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await escrow(owner), UNIT);
    original.push(await balance(c.icp, owner));
  }
  await advance(7n * DAY + 1n);
  assert.equal(await read('close_sale'), 'Aborted');
  const empty = await history();

  const {refund: request, set_dispatch_paused: pause} = ctx.baseline.wire;
  const submit = (method, sender, args) => pic.client.submitCall({
    canisterId: c.swap, sender, method: method.methodName, payload: method.encodeRequest(args),
  });
  const reply = async (method, ticket) =>
    method.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  const submissions = [];
  for (const owner of pendingOwners) submissions.push(await submit(request, owner, []));
  await pic.tick();
  const gate = await submit(pause, sender, [true]);
  assert.equal((await reply(pause, gate)).paused, true);
  const ids = [];
  for (const ticket of submissions) {
    const row = await reply(request, ticket);
    assert.ok('ok' in row, 'refund admission refused at ' + ids.length + ' with ' + row.err);
    ids.push(row.ok);
  }
  assert.equal(new Set(ids).size, limit);
  const full = await history();
  for (const [i, capacity] of full.entries()) {
    assert.equal(capacity.written, empty[i].written + BigInt(limit));
    assert.equal(capacity.reserved, BigInt(limit));
  }
  await pic.stopCanister({canisterId: c.icp, sender});
  assert.equal((await call('swap', sender, 'set_dispatch_paused', false)).paused, false);
  for (const id of ids) {
    const row = await wait(id, 'Blocked');
    assert.equal(row.stage, 'Transfer');
    assert.equal(row.block, null);
  }
  await pic.startCanister({canisterId: c.icp, sender});

  // Pending calls remain addressable even when the queue refuses fresh work.
  assert.equal(await refund(buyers[0]), ids[0]);
  const untouched = await read('buyer', last);
  assert.equal(untouched.refund_generation, 0n);
  assert.equal(untouched.refund_pending, 0n);
  await assert.rejects(refund(last), /^Error: refund refused: payment queue full$/);
  assert.deepEqual(await read('buyer', last), untouched);
  assert.deepEqual(await history(), full);
  assert.equal(await read('payment', BigInt(limit + 1)), null);
  assert.equal(await held(last), UNIT);
  assert.equal(await balance(c.icp, last), original[limit]);

  // Free exactly one slot by recovering the original execution, then submit
  // the refused refund again. The same charges cannot run twice.
  await advance(301n);
  await read('resume_payment', ids[0]);
  await wait(ids[0], 'Confirmed');
  ids.push(await refund(last));
  assert.equal(new Set(ids).size, limit + 1);
  await wait(ids[limit], 'Confirmed');
  for (const id of ids.slice(1, limit)) await read('resume_payment', id);
  const blocks = new Set();
  for (const [i, id] of ids.entries()) {
    const owner = buyers[i];
    const row = await wait(id, 'Confirmed');
    const receipt = (await read('payment', row.operation_id)).some;
    assert.equal(receipt.attempts, i === limit ? 1 : 2);
    assert.equal(receipt.block.some, row.block.some);
    assert.equal(receipt.gross, UNIT);
    assert.deepEqual(receipt.from, await escrow(owner));
    assert.deepEqual(Uint8Array.from(receipt.to), owner.toUint8Array());
    const account = await read('buyer', owner);
    assert.equal(account.refund_generation, 1n);
    assert.equal(account.refund_operation.some, row.operation_id);
    assert.equal(account.refund_pending, 0n);
    assert.equal(account.last_refund, UNIT - c.icp_fee);
    assert.equal(await held(owner), 0n);
    assert.equal(await balance(c.icp, owner), original[i] + UNIT - c.icp_fee);
    blocks.add(row.block.some);
  }
  assert.equal(blocks.size, limit + 1);
  const [sale, funds] = await history();
  assert.equal(sale.written, empty[0].written + 2n * BigInt(ids.length));
  assert.equal(funds.written, empty[1].written + 2n * BigInt(ids.length) + BigInt(limit));
  assert.equal(sale.reserved, 0n);
  assert.equal(funds.reserved, 0n);
  assert.equal(await balance(c.icp, c.governance), 0n);
  return {blocked: limit, recovered: limit, refused: 1, paid: blocks.size};
}
