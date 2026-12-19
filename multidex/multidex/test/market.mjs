// Run through test/domains.mjs with MDX_DOMAINS=market on a fresh canister.
import assert from 'node:assert/strict';

const u = 100_000_000n, second = 1_000_000_000n;
const staged = 1, filled = 3, cancelled = 4, expired = 5;

export async function market({call, query, advance, users: {alice, bo, admin}}) {
  const view = who => query(who, 'state', 0);
  const mark = async (value, seconds = 1) => {
    await advance(seconds);
    assert.equal(await call(admin, 'tick_market', 0, 0n, value), 0);
  };
  const submit = (who, ...args) => call(who, 'place_immediate', 0, 0n, ...args);
  const deadline = ((await view(alice)).now + 30n) * second;
  const buy = [11n, 0, 2n * u, 101n * u, deadline];
  for (const price of [99n * u, 101n * u - 1n, 125n * u + 1n]) {
    assert.equal(await submit(alice, 11n, 0, 2n * u, price, deadline, true), 5);
  }
  assert.equal(await submit(alice, ...buy, true), 0);
  assert.equal(await submit(alice, ...buy, true), 0);
  assert.equal(await submit(alice, ...buy, false), 10, 'partial policy is part of consent');
  assert.equal(await call(alice, 'place_until', 0, 0n, ...buy), 10, 'order kind is part of consent');
  assert.equal(await submit(bo, ...buy, false), 0, 'request keys are principal-scoped');
  for (const [who, kind] of [[alice, 2], [bo, 1]]) {
    const s = await view(who);
    assert.equal(s.orders.length, 1);
    const [order] = s.orders;
    assert.deepEqual([order.status, order.kind, order.deadline_ns, s.held_cash, s.book.length],
      [staged, kind, deadline, 20_220_200_000n, 0]);
  }

  // The failed FOK leaves the only dealer lot for the next taker.
  await mark(100n * u);
  const a = await view(alice), b = await view(bo);
  assert.deepEqual([a.cash, a.sol, a.held_cash, a.orders[0].status, a.orders[0].fee, a.orders[0].filled],
    [250n * u, 0n, 0n, cancelled, 0n, 0n]);
  assert.deepEqual([b.cash, b.sol, b.held_cash, b.orders[0].status, b.orders[0].fee,
    b.orders[0].filled, b.orders[0].remaining, b.book.length],
    [14_990_000_000n, u, 0n, cancelled, 10_000_000n, u, u, 0]);
  assert.equal(a.trades.length, 1);
  assert.equal(a.trades[0].buyer, b.player);
  assert.equal(await submit(alice, ...buy, true), 0);
  await mark(100n * u);
  assert.equal((await view(bo)).trades.length, 1, 'remaining quantity never rests');

  // A sell executes at its exact floor. No other wallet backs it.
  const sell = [12n, 1, u, 99n * u, deadline, true];
  assert.equal(await submit(alice, ...sell), 6);
  assert.equal(await submit(bo, ...sell), 0);
  assert.equal((await view(bo)).held_sol, u);
  await mark(99n * u);
  const sold = await view(bo);
  assert.deepEqual([sold.cash, sold.sol, sold.held_sol, sold.orders.at(-1).status,
    sold.orders.at(-1).fee, sold.trades[0].price],
    [24_880_100_000n, 0n, 0n, filled, 9_900_000n, 99n * u]);

  // A valid price after the user's deadline must not become a fill.
  const cutoff = (sold.now + 5n) * second;
  const expiring = [13n, 0, u, 99n * u, cutoff];
  assert.equal(await call(alice, 'place_until', 0, 0n, ...expiring), 0);
  await mark(99n * u, 6);
  const end = await view(alice);
  assert.deepEqual([end.cash, end.held_cash, end.orders.at(-1).status, end.trades.length],
    [250n * u, 0n, expired, 2]);
  assert.equal(await call(alice, 'place_until', 0, 0n, ...expiring), 0);
  assert.equal((await view(alice)).orders.length, 2);
  // A later dispatch blocks ordinary cancellation until the 15 second
  // fallback cut. Neither a stranger nor a duplicate can unlock extra funds.
  assert.equal(await call(alice, 'place', 0, 0n, 14n, 0, u, 99n * u), 0);
  const placed = (await query(alice, 'oracle_state')).now_ns;
  const queued = await view(alice);
  const ticket = queued.orders.at(-1).id;
  await advance(1);
  assert.equal(await call(admin, 'oracle_begin', 1n, 1n), 0);
  await advance(3);
  assert.equal(await call(bo, 'cancel', 0, 0n, ticket), 8);
  assert.equal(await call(alice, 'cancel', 0, 0n, ticket), 9);
  assert.equal((await view(alice)).held_cash, queued.held_cash);
  // The host advances in milliseconds while IC event times include
  // nanoseconds. Bracket the exact transition tested in the Rust suite.
  await advance(10.9);
  assert.ok((await query(alice, 'oracle_state')).now_ns - placed < 15n * second);
  assert.equal(await call(alice, 'cancel', 0, 0n, ticket), 9);
  await advance(0.2);
  assert.ok((await query(alice, 'oracle_state')).now_ns - placed >= 15n * second);
  assert.equal(await call(alice, 'cancel', 0, 0n, ticket), 0);
  assert.equal(await call(alice, 'cancel', 0, 0n, ticket), 0);
  const cancelledOrder = await view(alice);
  assert.deepEqual([cancelledOrder.cash, cancelledOrder.held_cash, cancelledOrder.orders.at(-1).status],
    [250n * u, 0n, cancelled]);
}
