// Earn, E-04. The PocketIC clock crosses the cooldown on a real installation.
// Exact boundary, impaired NAV, deferred penalties and losses are covered by
// the reducer suite in src/insurance/tests.rs.
import assert from 'node:assert/strict';

export async function insurance({call, query, advance, users: {alice, bo, cy, admin}}) {
  const U = 100_000_000n;
  const opening = 100n * U;
  const addition = 10n * U;
  const stake = (who, amount, key, min = amount, consent = false) =>
    call(who, 'stake_insurance', amount, min, consent, key);
  const take = (amount, key, min = amount) =>
    call(alice, 'unstake_insurance', amount, min, key);
  const fund = (who = alice, amount = 0n, burn = 0n) =>
    query(who, 'insurance_state', amount, burn);
  const wallet = () => query(alice, 'state', 0);

  assert.equal(await stake(cy, opening, 1n), 4);
  assert.equal(await stake(admin, opening, 1n), 14);
  assert.equal(await stake(alice, opening - 1n, 1n), 5);
  assert.equal(await stake(alice, opening, 1n, 0n), 5);
  assert.equal(await stake(alice, opening, 1n, opening + 1n), 17);
  const offer = await fund(alice, opening);
  assert.equal(offer.next_key, 1n);
  assert.equal(await stake(alice, opening, 2n), 5, 'cannot skip the next key');
  assert.deepEqual([offer.cash, offer.supply, offer.shares, offer.unlock_ns, offer.receipts.length],
    [0n, 0n, 0n, 0n, 0]);
  assert.deepEqual([offer.mint_preview, offer.immediate_value, offer.book_preview],
    [opening, opening, opening]);

  assert.equal(await stake(alice, opening, 1n), 0);
  const before = await fund();
  assert.equal(await stake(alice, opening, 1n), 0);
  assert.equal(await stake(alice, opening, 1n, opening, true), 10);
  assert.deepEqual(await fund(), before);
  assert.deepEqual([before.cash, before.supply, before.shares, before.value, before.available],
    [opening, opening, opening, opening, 150n * U]);
  assert.equal(before.receipts[0].received, opening);
  assert.equal((await wallet()).score, 0n, 'account value includes the fund exactly once');
  const publicView = await fund(bo);
  assert.deepEqual([publicView.cash, publicView.shares, publicView.unlock_ns, publicView.receipts.length],
    [opening, 0n, 0n, 0]);
  assert.equal(await call(bo, 'unstake_insurance', U, U, 1n), 6);

  await advance(540);
  assert.equal(await stake(alice, addition, 2n), 0);
  const locked = await fund();
  // PocketIC advances at millisecond granularity. The original stamp can
  // include a sub-millisecond ingress offset dropped by the clock change.
  const extension = locked.unlock_ns - before.unlock_ns;
  assert.ok(extension >= 539_999_000_000n && extension <= 540_001_000_000n, String(extension));
  assert.equal(locked.shares, opening + addition);
  await advance(60);
  assert.equal(await take(opening, 3n), 9, 'the top-up relocks the whole holding');
  assert.deepEqual(await fund(), locked);
  assert.equal((await wallet()).cash, 140n * U);

  await advance(540);
  const matured = await fund(alice, 0n, addition);
  assert.equal(await take(addition, 3n, matured.redeem_preview + 1n), 17);
  assert.equal(await take(addition, 3n, matured.redeem_preview), 0);
  const partial = await fund();
  assert.equal(partial.unlock_ns, locked.unlock_ns);
  assert.equal(partial.value, opening);
  assert.equal((await wallet()).cash, 140n * U + matured.redeem_preview);
  assert.equal(await take(opening, 4n, partial.value), 0);
  assert.equal(await take(opening, 4n, partial.value), 0);
  assert.equal(await call(alice, 'unstake_insurance_waive_arrears', opening, partial.value, 4n), 10);
  const closed = await fund();
  assert.equal(closed.next_key, 5n);
  assert.deepEqual([closed.shares, closed.supply, closed.cash, closed.unlock_ns, closed.receipts.length],
    [0n, 0n, 0n, 0n, 4]);
  assert.equal(closed.receipts.at(-1).received, partial.value);
  const finalWallet = await wallet();
  assert.equal(finalWallet.cash, 250n * U);
  assert.equal(finalWallet.score, 0n);

  // Follow tests/test_insurance_staking.sh through two live sweeps. Bo's
  // short first breaches maintenance while solvent, then becomes insolvent.
  const pool = async () => (await query(bo, 'margin_state')).pools[0];
  const tick = async price => {
    await advance(1);
    assert.equal(await call(admin, 'tick_market', 0, 0n, price * U), 0);
  };
  assert.equal(await stake(alice, opening, 5n), 0);
  await tick(100n);
  assert.equal(await call(bo, 'margin_create', 1n), 0);
  const {id} = await pool();
  assert.equal(await call(bo, 'margin_fund', id, 50n * U, 2n), 0);
  assert.equal(await call(bo, 'margin_open', id, 1, U, 0n, 5_000_000n, 3n), 0);
  await tick(100n);
  assert.equal((await pool()).size, -U);
  await tick(132n);
  const solvent = await pool();
  const earned = await fund();
  assert.ok(solvent.penalty > 0n && solvent.written_off === 0n);
  assert.equal(earned.cash, opening + solvent.penalty);
  assert.ok(earned.value > opening && earned.value < earned.cash);
  assert.equal((await wallet()).score, earned.value - opening);
  assert.equal(await take(opening, 6n, earned.value), 9);

  await tick(300n);
  const insolvent = await pool();
  const impaired = await fund();
  assert.ok(insolvent.written_off > insolvent.penalty);
  assert.equal(impaired.uncovered, 0n);
  assert.equal(impaired.cash, earned.cash + insolvent.penalty - insolvent.written_off);
  assert.ok(impaired.value > 0n && impaired.value < earned.value);
  assert.equal((await query(bo, 'state', 0)).cash, 200n * U, 'liquidation stays inside the pool');
  await advance(600);
  assert.equal(await take(opening, 6n, earned.value), 17, 'old minimum cannot be silently reduced');
  assert.equal(await take(opening, 6n, impaired.value), 0);
  assert.equal((await wallet()).cash, 150n * U + impaired.value);
  assert.equal((await fund()).supply, 0n);
}
