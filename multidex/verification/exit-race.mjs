// Installed F-04 and D-04 regression. Use the isolated directory layout in paths.sh.
// The expected wallet and order values below use independent fixture amounts.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, guardedWallet, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const [usd, btc] = await installLedgers(ctx);
  const admin = (...args) => ctx.call(baseline, ...args);
  const user = who => (...args) => ctx.callAs(who, baseline, ...args);
  const a = user(alice), b = user(bo);
  const status = key => a('transfer_status', key);
  const {asset, unit, fee} = usd;
  assert.deepEqual([unit, fee, btc.unit], [1_000_000n, 1_000n, 100_000_000n]);
  const funded = 250n * unit, gross = 100n * unit;
  const buyerFee = 100_000n, sellerFee = 50_000n, fees = buyerFee + sellerFee;
  const rest = 101_101_000n, free = 48_799_000n, maxNet = 48_798_000n;
  assert.equal(funded - gross - buyerFee, free + rest);
  assert.equal(free - fee, maxNet);
  for (const [ledger, who, customer, amount] of [[usd, alice, a, funded], [btc, bo, b, btc.unit]]) {
    assert.equal(await admin('configure', ledger.asset, ledger.canisterId.toUint8Array()), 0);
    const block = await ledger.push(who, amount, 1n);
    await checkReceipt(ledger, block, {from: who, to: canisterId, amount, key: 1n});
    assert.equal(await customer('claim_push', ledger.asset, amount, 1n, block), 0);
  }
  const usdStart = await usd.blocks(), btcStart = await btc.blocks();
  const ask = 100n * 100_000_000n, bid = 101n * 100_000_000n;
  const buy = ['order', btc.asset, 2n, 0, 2n * btc.unit, bid, 0, 0n];
  assert.equal(await b('order', btc.asset, 2n, 1, btc.unit, ask, 0, 0n), 0);
  assert.equal(await a(...buy), 0);
  const until = await nowNs(pic) + 600_000_000_000n;
  const prepare = (key, net) => a('prepare_withdraw', asset, net, key, until);
  const payments = [];
  let paidGross = 0n;
  const check = async (available, held, locked) => {
    // Bracket these separate private reads with an unchanged journal
    // revision. Neither API promises a snapshot across concurrent writes.
    const before = await admin('reserve_status', asset);
    const wa = await guardedWallet(a), wb = await guardedWallet(b);
    const amounts = row => [row.free, row.held, row.locked, row.frozen];
    assert.deepEqual(amounts(wa.assets[asset]), [available, held, locked, false]);
    assert.deepEqual(amounts(wb.assets[asset]), [gross - sellerFee, 0n, 0n, false]);
    assert.deepEqual(amounts(wa.assets[btc.asset]), [btc.unit, 0n, 0n, false]);
    assert.deepEqual(amounts(wb.assets[btc.asset]), [0n, 0n, 0n, false]);
    assert.equal(available + held + locked + paidGross, free + rest);
    const inbox = await a('transfer_inbox');
    const current = inbox.map(x => x.receipt);
    assert.deepEqual(await a('my_transfers'), current);
    const retired = await a('my_retired_transfers', 0n, 64);
    const receipts = [...current, ...retired];
    assert.equal(new Set(receipts.map(t => t.key)).size, receipts.length);
    const exits = receipts.filter(t => t.kind === 2);
    assert.ok(exits.every(t => t.asset === asset && [1, 4, 6].includes(t.status)));
    const sum = state => exits.filter(t => t.status === state)
      .reduce((n, t) => n + t.amount + t.fee, 0n);
    assert.deepEqual([sum(1), sum(4)], [locked, paidGross]);
    assert.deepEqual(exits.filter(t => t.status === 4).sort((x, y) => Number(x.key - y.key)), payments);
    const book = await a('book', btc.asset);
    assert.deepEqual([book.orders.length, book.fills.length, book.asks.length], [1, 1, 0]);
    const [order] = book.orders, [fill] = book.fills;
    assert.deepEqual([order.key, order.status, order.amount, order.filled, order.remaining,
      order.price, order.gross, order.fee, order.held],
      [2n, held ? 1 : 3, 2n * btc.unit, btc.unit, btc.unit, bid, gross, buyerFee, held]);
    assert.deepEqual(book.bids.map(x => [x.price, x.amount]), held ? [[bid, btc.unit]] : []);
    assert.deepEqual([fill.key, fill.maker, fill.price, fill.amount, fill.fee],
      [2n, false, ask, btc.unit, buyerFee]);
    const r = await admin('reserve_status', asset);
    assert.deepEqual(r, before);
    const expected = funded - paidGross;
    assert.equal(expected, available + held + locked + gross - sellerFee + fees);
    assert.deepEqual([r.valid, r.exact, r.paused, r.frozen, r.actual, r.liabilities, r.floor,
      r.locked, r.unresolved, r.in_flight_debit, r.fees],
      [true, true, false, false, expected, expected, expected, locked, 0, 0n, fees]);
    assert.equal(await usd.reserve(), expected);
    const burned = (1n + BigInt(payments.length)) * fee;
    assert.equal(await usd.balance(alice), usd.initial - funded + paidGross - burned);
    assert.equal(await usd.balance(bo), usd.initial);
    assert.equal(await usd.actor.icrc1_total_supply(), 2n * usd.initial - burned);
    assert.equal((await usd.blocks()).length, usdStart.length + payments.length);
    return r.revision;
  };
  const bookRevision = await check(free, rest, 0n);

  // The full remaining claim, free with no allowance for the fee, and
  // even a single atom above the maximum are all refused before locking.
  for (const net of [free + rest - fee, free, maxNet + 1n]) {
    assert.equal(await prepare(10n, net), 6);
    assert.equal((await status(10n)).status, 0);
  }
  assert.equal(await check(free, rest, 0n), bookRevision);
  assert.equal(await prepare(10n, maxNet - fee), 0);
  await check(fee, rest, free - fee);
  assert.equal(await prepare(11n, 1n), 6);
  assert.equal(await prepare(11n, 0n), 5);
  assert.equal(await a('cancel_transfer', 10n), 0);

  // Two independent locks use all spendable quote. Replaying a cancellation
  // of the first must leave the second and the resting bid intact.
  const part = 20n * unit;
  assert.equal(await prepare(11n, part - fee), 0);
  assert.equal(await prepare(12n, free - part - fee), 0);
  await check(0n, rest, free);
  assert.equal(await a('cancel_transfer', 11n), 0);
  assert.equal(await a('cancel_transfer', 11n), 0);
  await check(part, rest, free - part);
  assert.equal(await a('cancel_transfer', 12n), 0);
  await check(free, rest, 0n);

  // Two deposits and three cancelled tickets occupy five ordinary rows.
  // Fill the rest so all following withdrawals turn over the same exit slot.
  for (let k = 100n; k < 143n; k++) {
    assert.equal(await b('prepare_pull', asset, 1n, k, until), 0);
  }
  assert.equal(await b('prepare_pull', asset, 1n, 143n, until), 7);
  const submit = async (method, key) => {
    const wire = baseline.wire[method];
    const ticket = await pic.client.submitCall({
      canisterId, sender: alice, method: wire.methodName, payload: wire.encodeRequest([key]),
    });
    return async () => wire.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  };
  const settle = async ticket => {
    for (let i = 0; i < 50; i++) {
      const row = await status(ticket.key);
      if (row.status === 4) {
        const block = BigInt(usdStart.length + payments.length);
        assert.deepEqual({...row}, {...ticket, status: 4, attempts: 1, block});
        await checkReceipt(usd, block, {
          from: canisterId, to: alice, key: row.key, amount: ticket.amount, created: ticket.created,
        });
        paidGross += ticket.amount + fee;
        payments.push(row);
        return row;
      }
      assert.equal(row.status, 2);
      await pic.tick(2);
    }
    assert.fail('Payout confirmation did not arrive');
  };
  const reserve = async (key, net) => {
    assert.equal(await prepare(key, net), 0);
    const row = await status(key);
    assert.deepEqual([row.status, row.attempts, row.key, row.asset, row.amount, row.fee, row.expires],
      [1, 0, key, asset, net, fee, until]);
    return row;
  };

  // Submit the losing operation before reading the winner's reply. A tick
  // between submissions fixes the admission order for these two histories.
  const first = await reserve(50n, maxNet);
  await check(0n, rest, free);
  const cancelled = await submit('cancel_transfer', first.key);
  await pic.tick();
  const lateSend = await submit('execute_transfer', first.key);
  assert.deepEqual([await cancelled(), await lateSend()], [0, 13]);
  const oldCancel = await status(first.key);
  assert.deepEqual({...oldCancel}, {...first, status: 6});
  await check(free, rest, 0n);

  const second = await reserve(51n, maxNet);
  await check(0n, rest, free);
  const issued = await submit('execute_transfer', second.key);
  await pic.tick();
  const lateCancel = await submit('cancel_transfer', second.key);
  assert.deepEqual([await issued(), await lateCancel()], [0, 9]);
  const oldPayment = await settle(second);
  assert.equal(paidGross, free);
  await check(0n, rest, 0n);

  // Only cancelling the bid releases the 101.101 hold. Its stale placement
  // and cancellation can neither revive the order nor release it twice.
  assert.equal(await a('cancel', 2n), 0);
  assert.equal(await a(...buy), 0);
  assert.equal(await a('cancel', 2n), 0);
  await check(rest, 0n, 0n);

  const stale = async active => {
    const before = await admin('reserve_status', asset);
    for (const row of [oldCancel, oldPayment]) {
      assert.equal(await prepare(row.key, row.amount), 0);
      assert.equal(await prepare(row.key, row.amount + 1n), 10);
      assert.equal(await a('execute_transfer', row.key), row.status === 4 ? 0 : 13);
      assert.equal(await a('cancel_transfer', row.key), row.status === 6 ? 0 : 9);
      assert.deepEqual(await status(row.key), row);
      assert.equal((await b('transfer_status', row.key)).status, 0);
    }
    assert.equal(await a('reconcile', oldPayment.key, oldPayment.block), 0);
    assert.equal(await a('reconcile', oldPayment.key, oldPayment.block + 1n), 15);
    assert.deepEqual(await status(active.key), active);
    assert.deepEqual(await admin('reserve_status', asset), before);
  };
  const extra = 10n * unit;
  const third = await reserve(52n, extra - fee);
  assert.equal(await prepare(53n, unit - fee), 7);
  await stale(third);
  await check(rest - extra, 0n, extra);

  // Submit both in the same round. The IC may choose either order. The
  // replies, terminal receipt and actual ledger movement must agree.
  const send = await submit('execute_transfer', third.key);
  const cancel = await submit('cancel_transfer', third.key);
  await pic.tick();
  const pair = [await send(), await cancel()];
  let race;
  if (pair[0] === 0) {
    assert.deepEqual(pair, [0, 9]);
    race = await settle(third);
  } else {
    assert.deepEqual(pair, [13, 0]);
    race = await status(third.key);
    assert.deepEqual({...race}, {...third, status: 6});
  }
  const remaining = free + rest - paidGross;
  await check(remaining, 0n, 0n);
  const final = await reserve(53n, remaining - fee);
  await stale(final);
  assert.equal(await a('execute_transfer', race.key), race.status === 4 ? 0 : 13);
  assert.equal(await a('cancel_transfer', race.key), race.status === 6 ? 0 : 9);
  await check(0n, 0n, remaining);
  assert.equal(await a('execute_transfer', final.key), 0);
  const last = await settle(final);
  await stale(last);
  await check(0n, 0n, 0n);
  assert.deepEqual(await a('my_retired_transfers', 0n, 64), [oldCancel, oldPayment, race]);
  assert.deepEqual(await b('my_retired_transfers', 0n, 64), []);
  assert.equal(paidGross, free + rest);
  assert.equal(await btc.reserve(), btc.unit);
  assert.equal(await btc.balance(alice), btc.initial);
  assert.equal(await btc.balance(bo), btc.initial - btc.unit - btc.fee);
  assert.deepEqual(await btc.blocks(), btcStart);
  const backing = await admin('reserve_status', btc.asset);
  assert.deepEqual([backing.valid, backing.exact, backing.actual, backing.liabilities, backing.fees],
    [true, true, btc.unit, btc.unit, 0n]);
  console.log(JSON.stringify({maximumNet: String(maxNet), protectedHold: String(rest),
    admissionOrders: 2, sameRoundWinner: race.status === 4 ? 'execute' : 'cancel',
    payouts: payments.length, retired: 3, paidGross: String(paidGross), finalCustody: String(funded-paidGross)}));
}
