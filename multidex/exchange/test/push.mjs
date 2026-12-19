// Direct transfers are signed in the wallet. A ticket reserves space for the
// later claim, even when nobody can open another ordinary transfer.
import assert from 'node:assert/strict';
import {account, alice, bo, checkReceipt, installLedgers, memo, nowNs} from './ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {pic, canisterId, baseline, call, callAs} = ctx;
  const admin = (...args) => call(baseline, ...args);
  const user = (...args) => callAs(alice, baseline, ...args);
  const other = (...args) => callAs(bo, baseline, ...args);
  const status = key => user('transfer_status', key);
  const ledgers = (await installLedgers(ctx)).slice(0, 2);
  const ordinary = 48;
  const tickets = [];
  for (const l of ledgers) {
    assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  }

  // Compare actual ledger custody with the owner's balance and the controller's
  // audit. A wallet transfer awaiting proof is separate from an in-flight send.
  async function audit(l, pending, actual, free, locked = 0n) {
    const row = (await user('wallet')).assets[l.asset];
    assert.deepEqual([row.free, row.held, row.locked], [free, 0n, locked]);
    const totals = await admin('reserves', l.asset);
    assert.deepEqual([totals.valid, totals.pending_pushes, totals.unresolved], [true, pending, 0]);
    assert.deepEqual([totals.actual, totals.liabilities, totals.locked, totals.fees, totals.exact],
      [actual, free + locked, locked, 0n, actual === free + locked]);
    assert.equal(await l.reserve(), actual);
  }

  const expires = await nowNs(pic) + 60_000_000_000n;
  for (const l of ledgers) {
    const {asset, unit: amount, fee} = l;
    const key = 801n + BigInt(asset);
    const prepare = ['prepare_push', asset, amount, key, expires];
    assert.equal(await user(...prepare), 0);
    const ticket = await status(key);
    assert.deepEqual([ticket.kind, ticket.status, ticket.asset, ticket.amount, ticket.fee,
      ticket.expires, ticket.attempts], [3, 1, asset, amount, fee, expires, 0]);
    assert.ok(ticket.created > 0n && ticket.created < expires);
    assert.equal(await user(...prepare), 0);
    assert.equal(await user('prepare_pull', asset, amount, key, expires), 10);
    assert.equal(await user('execute_transfer', key), 13);
    assert.equal(await user('cancel_transfer', key), 9);
    assert.deepEqual(await status(key), ticket);
    await audit(l, 1, 0n, 0n);

    const send = async created => {
      const result = await l.as(alice).icrc1_transfer({
        from_subaccount: [], to: account(canisterId), amount, fee: [fee],
        memo: [memo(key)], created_at_time: [created],
      });
      assert.ok('Ok' in result, 'wallet transfer to ' + l.symbol);
      await checkReceipt(l, result.Ok, {from: alice, to: canisterId, amount, key, created});
      return result.Ok;
    };
    const block = await send(ticket.created);
    // Same payer, destination, amount, fee and memo. Only the timestamp differs.
    const stray = asset === 0 ? await send(ticket.created - 1n) : undefined;
    const surplus = stray === undefined ? 0n : amount;
    const claim = ['claim_push', asset, amount, key, block];
    // Check ownership while the fallback claim path still has free capacity.
    assert.equal(await other(...claim), 15);
    assert.equal((await other('transfer_status', key)).status, 0);
    assert.equal((await other('wallet')).member, false);
    await audit(l, 1, amount + surplus, 0n);
    tickets.push({l, key, ticket, block, claim, stray, surplus});
  }

  // No approvals or pulls are sent. These prepared rows consume only the
  // ordinary transfer capacity. The two existing tickets count toward it.
  for (let i = tickets.length; i < ordinary; i++) {
    assert.equal(await user('prepare_pull', 0, 1n, 900n + BigInt(i), expires), 0);
  }
  assert.equal((await user('my_transfers')).length, ordinary);
  assert.equal(await user('prepare_pull', 0, 1n, 950n, expires), 7);
  assert.equal(await user('prepare_push', 0, 1n, 951n, expires), 7);
  assert.equal(await admin('pause', true), 0);
  await pic.advanceTime(61_000);
  await pic.tick();
  assert.ok((await user('wallet')).now > expires);
  const deadline = await nowNs(pic) + 600_000_000_000n;
  assert.equal(await user('prepare_push', 0, 1n, 952n, deadline), 3);

  for (const {l, key, ticket, block, claim, stray, surplus} of tickets) {
    const {amount, asset} = ticket;
    assert.equal(await user('cancel_transfer', key), 9);
    if (stray !== undefined) {
      assert.equal(await user('claim_push', asset, amount, key, stray), 15);
    }
    assert.deepEqual(await status(key), ticket);
    await audit(l, 1, amount + surplus, 0n);
    assert.equal(await user(...claim), 0);
    assert.equal(await user(...claim), 0);
    assert.deepEqual({...await status(key)}, {...ticket, status: 4, block});
    assert.equal(await other(...claim), 15);
    await audit(l, 0, amount + surplus, amount);
  }
  assert.equal((await user('my_transfers')).length, ordinary);

  // With ordinary capacity exhausted, the same owner can still withdraw both
  // assets. An unassigned surplus cannot increase the spendable balance.
  for (const {l, ticket, surplus} of tickets) {
    const {amount, asset, fee} = ticket;
    const key = 960n + BigInt(asset);
    const net = amount - fee;
    assert.equal(await user('prepare_withdraw', asset, net + 1n, key, deadline), 6);
    assert.equal(await user('prepare_withdraw', asset, net, key, deadline), 0);
    await audit(l, 0, amount + surplus, 0n, amount);
    assert.equal(await user('execute_transfer', key), 0);
    let paid = await status(key);
    for (let i = 0; i < 50 && paid.status === 2; i++) {
      await pic.tick(2);
      paid = await status(key);
    }
    assert.deepEqual([paid.kind, paid.status, paid.attempts], [2, 4, 1]);
    await checkReceipt(l, paid.block, {
      from: canisterId, to: alice, key, amount: net, created: paid.created,
    });
    await audit(l, 0, surplus, 0n);
    const fees = (surplus ? 3n : 2n) * fee;
    assert.equal(await l.balance(alice), l.initial - surplus - fees);
    assert.equal(await l.actor.icrc1_total_supply(), 2n * l.initial - fees);
  }
  assert.equal((await user('my_transfers')).length, ordinary + tickets.length);
}
