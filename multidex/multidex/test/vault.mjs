// Earn E-01 / E-02 on an installed canister. The open simulator uses SOL and
// ICPUSD, so one post-request SOL dispatch reprices both sides of the basket.
import assert from 'node:assert/strict';

export async function vault({call, query, advance, users: {alice, bo, cy, admin}}) {
  const U = 100_000_000n;
  const cash = 800n * U, sol = 2n * U, shares = 1000n * U;
  const state = (who = alice) => query(who, 'lp_state');
  const wallet = () => query(alice, 'state', 0);
  const mint = key => call(alice, 'deposit_lp', cash, sol, shares, key);
  const tick = async (price, wait = 1) => {
    await advance(wait);
    assert.equal(await call(admin, 'tick_market', 0, 0n, price * U), 0);
  };

  assert.equal(await call(cy, 'deposit_lp', cash, sol, shares, 1n), 4);
  assert.equal(await call(admin, 'deposit_lp', cash, sol, shares, 1n), 14);
  assert.equal(await mint(1n), 6);
  assert.equal(await call(alice, 'deposit', 0, 550n * U, 1n), 0);
  assert.equal(await call(alice, 'deposit', 1, sol, 2n), 0);
  assert.equal((await query(alice, 'quote_lp', cash - 1n, sol, 0n)).code, 5);
  const preview = await query(alice, 'quote_lp', cash, sol, 0n);
  assert.deepEqual([preview.code, preview.shares, preview.value], [0, shares, shares]);
  assert.equal(await call(alice, 'deposit_lp', cash, sol, 0n, 1n), 5);
  assert.equal(await mint(1n), 0);
  assert.equal(await mint(1n), 0, 'same intent returns the original admission');
  assert.equal(await call(alice, 'deposit_lp', cash, sol, shares - 1n, 1n), 10);
  assert.equal(await mint(2n), 7, 'one deposit slot');
  assert.equal(await call(alice, 'cancel_lp', 1n), 9);
  assert.equal(await call(bo, 'cancel_lp', 1n), 8);
  assert.equal((await state(bo)).requests.length, 0);
  const reserved = await wallet();
  assert.deepEqual([reserved.cash, reserved.sol, reserved.held_cash, reserved.held_sol, reserved.score],
    [cash, sol, cash, sol, 0n]);
  assert.equal(await call(alice, 'withdraw', 0, 0n, 0, 1n, 3n), 6);
  assert.equal(await call(alice, 'place', 0, 0n, 4n, 1, U, 100n * U), 6);
  // The host clock advances in milliseconds. Use a full second of margin
  // around the boundary here. Native tests exercise exact IC nanoseconds.
  await advance(4);
  assert.equal(await call(alice, 'cancel_lp', 1n), 0);
  assert.equal(await call(alice, 'cancel_lp', 1n), 0);
  assert.equal((await state()).requests[0].status, 4);
  assert.equal((await wallet()).held_cash, 0n);

  assert.equal(await mint(2n), 0);
  await tick(100n, 301);
  const expired = await state();
  assert.deepEqual([expired.requests[0].status, expired.supply, expired.cost_basis], [5, 0n, 0n]);
  assert.equal((await wallet()).held_sol, 0n);

  // A fetch already dispatched before this deposit cannot release it, even
  // if all five prices arrive later. The next live fetch locks cancellation.
  const collect = async fetch => {
    for (let source = 0; source < 5; source++) {
      assert.equal(await call(admin, 'oracle_report', 1n, fetch, source, 100n * U), 0);
    }
  };
  await advance(1);
  assert.equal(await call(admin, 'oracle_begin', 1n, 1n), 0);
  await advance(1);
  assert.equal(await mint(3n), 0);
  await collect(1n);
  assert.equal((await state()).requests[0].status, 1);
  await advance(1);
  assert.equal(await call(admin, 'oracle_begin', 1n, 2n), 0);
  await advance(3);
  assert.equal(await call(alice, 'cancel_lp', 3n), 9, 'later fetch still in flight');
  await collect(2n);
  const live = await state();
  assert.deepEqual([live.requests[0].status, live.next_key, live.supply, live.value, live.cost_basis],
    [2, 4n, shares, shares, shares]);
  assert.equal(await mint(3n), 0, 'retry after mint must not spend twice');
  assert.equal(await call(alice, 'cancel_lp', 3n), 13);
  assert.equal((await state(bo)).shares, 0n);
  const invested = await wallet();
  assert.deepEqual([invested.cash, invested.sol, invested.held_cash, invested.held_sol, invested.score],
    [0n, 0n, 0n, 0n, 0n]);

  const exit = await query(alice, 'quote_lp', 0n, 0n, shares);
  assert.deepEqual([exit.code, exit.cash, exit.sol, exit.value],
    [0, 79_680_000_000n, 199_200_000n, 996n * U]);
  assert.equal(await call(alice, 'withdraw_lp', shares, exit.value, 4n), 0);
  const held = await state();
  assert.deepEqual([held.held_shares, held.max_shares, held.value], [shares, 0n, shares]);
  assert.equal(await call(alice, 'withdraw_lp', shares, exit.value, 5n), 7);
  await tick(99n);
  const refused = await state();
  assert.deepEqual([refused.requests[0].status, refused.requests[0].reason,
    refused.shares, refused.held_shares, refused.max_shares], [6, 5, shares, 0n, shares]);
  assert.equal((await wallet()).cash, 0n, 'failed minimum does not partially pay either leg');

  await tick(100n);
  assert.equal(await call(alice, 'withdraw_lp', shares, exit.value, 5n), 0);
  await tick(100n);
  assert.equal(await call(alice, 'withdraw_lp', shares, exit.value, 5n), 0);
  const closed = await state();
  assert.deepEqual([closed.requests[0].status, closed.requests[0].cash, closed.requests[0].sol],
    [3, exit.cash, exit.sol]);
  assert.deepEqual([closed.cash, closed.sol, closed.supply, closed.nav, closed.cost_basis],
    [0n, 0n, 0n, 0n, 0n]);
  const finalWallet = await wallet();
  assert.deepEqual([finalWallet.cash, finalWallet.sol, finalWallet.score],
    [exit.cash, exit.sol, -4n * U]);
}
