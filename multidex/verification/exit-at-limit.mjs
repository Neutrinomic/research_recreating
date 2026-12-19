// Combine all occupied seats, a live book and the ordinary payment limit.
// No order can buy capacity. All funds are local test ledger balances.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const owners = [alice, bo, ...Array.from({length: 14}, (_, i) => identity(10 + i))];
  const peers = await installLedgers(ctx, owners.slice(2)), [usd] = peers;
  const admin = (...args) => ctx.call(baseline, ...args);
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const deposited = 100n * usd.unit, held = 80_080_000n;
  const until = await nowNs(pic) + 600_000_000_000n;
  const orders = Array.from({length: 8}, (_, i) => ({
    key: 10n + BigInt(i), asset: 1 + i % 4, side: 0, amount: peers[1 + i % 4].unit,
    price: 1_000_000_000n, post_only: true, deadline_ns: 0n,
  }));
  const wallet = async (who, free, resting, locked) => {
    const {assets: [cash]} = await as(who, 'wallet');
    assert.deepEqual([cash.free, cash.held, cash.locked], [free, resting, locked]);
  };
  const audit = async (total, locks) => {
    for (const l of peers) {
      const row = await admin('reserve_status', l.asset);
      const value = l.asset === 0 ? total : 0n;
      assert.deepEqual([row.valid, row.exact, row.frozen, row.actual, row.liabilities, row.fees, row.locked],
        [true, true, false, value, value, 0n, l.asset === 0 ? locks : 0n]);
      assert.equal(await l.reserve(), value);
    }
  };
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const who of owners) {
    const block = await usd.push(who, deposited, 1n);
    assert.equal(await as(who, 'claim_push', 0, deposited, 1n, block), 0);
    for (const key of [2n, 3n]) assert.equal(await as(who, 'prepare_pull', 0, 1n, key, until), 0);
    assert.deepEqual([...await as(who, 'maker_batch', orders)], orders.map(() => 0));
    await wallet(who, deposited - held, held, 0n);
  }
  assert.equal(await as(alice, 'prepare_pull', 0, 4n, 4n, until), 7);
  assert.equal(await as(alice, 'order', 1, 4n, 0, peers[1].unit, 100_000_000n, 0, 0n), 7);
  const funded = (await usd.blocks()).length;
  const unchanged = await Promise.all(peers.slice(1).map(l => l.blocks()));
  assert.equal(await admin('pause', true), 0);
  await audit(16n * deposited, 0n);

  const firstReceipts = new Map(), payouts = new Set();
  for (const [key, gross, rest] of [[100n, deposited - held, held], [101n, held, 0n]]) {
    if (key === 101n) {
      for (const who of owners) {
        for (const count of [8, 0])
          assert.deepEqual({...await as(who, 'cancel_orders', 0, 128n)}, {code: 0, count});
        await wallet(who, held, 0n, 0n);
      }
    }
    for (const who of owners) {
      assert.equal(await as(who, 'prepare_withdraw', 0, gross - usd.fee, key, until), 0);
      await wallet(who, 0n, rest, gross);
    }
    await audit(16n * (rest + gross), 16n * gross);
    for (const who of owners) {
      const status = () => as(who, 'transfer_status', key);
      const start = await status();
      assert.equal(await as(who, 'execute_transfer', key), 0);
      let row = await status();
      for (let n = 0; row.status === 2 && n < 50; n++) {
        await pic.tick(2);
        row = await status();
      }
      assert.deepEqual([row.status, row.attempts, row.amount, row.fee], [4, 1, gross - usd.fee, usd.fee]);
      assert.equal(row.block, BigInt(funded + payouts.size));
      payouts.add(row.block);
      await checkReceipt(usd, row.block, {from: canisterId, to: who, amount: gross - usd.fee, key, created: start.created});
      assert.equal(await as(who, 'execute_transfer', key), 0);
      assert.deepEqual(await status(), row);
      if (key === 100n) firstReceipts.set(who, row);
      else {
        assert.equal(await as(who, 'execute_transfer', 100n), 0);
        assert.deepEqual(await as(who, 'transfer_status', 100n), firstReceipts.get(who));
      }
      await wallet(who, 0n, rest, 0n);
      assert.equal(await usd.balance(who), usd.initial - rest - (key === 100n ? 2n : 3n) * usd.fee);
    }
    assert.equal((await usd.blocks()).length, funded + payouts.size);
    await audit(16n * rest, 0n);
  }
  assert.equal(payouts.size, 32);
  assert.equal(await usd.actor.icrc1_total_supply(), 16n * (usd.initial - 3n * usd.fee));
  assert.deepEqual(await Promise.all(peers.slice(1).map(l => l.blocks())), unchanged);
  console.log(JSON.stringify({owners: 16, live: 128, ordinary: 48, withdrawals: payouts.size,
    firstGross: String(deposited - held), releasedPerOwner: String(held), remaining: String(await usd.reserve())}));
}
