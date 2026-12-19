// Same-image, populated KEEP rehearsal. See upgrade.md for setup and limits.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';

const [alice, bo, cy] = [2, 3, 4].map(i => Principal.selfAuthenticating(Uint8Array.of(i)));
const guest = Principal.anonymous();
const U = 100_000_000n, SECOND = 1_000_000_000n;
const OPEN = 0, RANKED = 1, CASH = 0, SOL = 1, BUY = 0, SELL = 1;
const PRICE = 100n * U, GRANT = 250n * U;
const bid = [OPEN, 0n, 11n, BUY, U, 101n * U];
const offer = [OPEN, 0n, 11n, SELL, U, PRICE];
const contest = [RANKED, 2n, 11n, BUY, U, PRICE];
const stake = [PRICE, PRICE, false, 1n];

export function args() { return [null]; }

function client(ctx, image) {
  const as = (actor, ...args) => ctx.callAs(actor, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const open = actor => as(actor, 'state', OPEN);
  const ranked = actor => as(actor, 'state', RANKED);
  const funding = actor => as(actor, 'funding_status');
  const insurance = actor => as(actor, 'insurance_state', 0n, 0n);
  const advance = async seconds => {
    await ctx.pic.advanceTime(seconds * 1000);
    await ctx.pic.tick();
  };
  return {as, admin, open, ranked, funding, insurance, advance};
}

async function grant(pic, {as, open}, owner) {
  const handle = await as(owner, 'claim_open');
  assert.ok(handle > 0n);
  let status = 1;
  for (let i = 0; status === 1 && i < 30; i++) {
    await pic.tick(2);
    status = await as(owner, 'claim_status', handle);
  }
  assert.equal(status, 2);
  assert.equal((await open(owner)).cash, GRANT);
  return handle;
}

async function pause(pic, admin) {
  for (let i = 0; i < 30; i++) {
    const s = await admin('set_dispatch_paused', true);
    assert.equal(s.paused, true);
    if (s.pending_call_callbacks === 0n && s.pending_timer_callbacks === 0) return;
    await pic.tick(2);
  }
  assert.fail('SDK callbacks did not drain before KEEP');
}

// Only remove the live query clocks. Keep order timestamps and deadlines,
// oracle observation clocks, insurance unlock and verification expiry.
function snapshot({now, ...saved}) { return saved; }

async function retained({as, open, ranked, funding, insurance}) {
  const {now_ns, ...oracle} = await as(guest, 'oracle_state');
  return {
    oracle, previous: await as(guest, 'previous_standings'),
    buyer: snapshot(await open(alice)), maker: snapshot(await open(bo)),
    competition: snapshot(await ranked(alice)), depositor: snapshot(await open(cy)),
    deposits: await funding(cy), policy: await insurance(bo),
  };
}

export async function seed(ctx) {
  assert.equal(new Set([ctx.sender, guest, alice, bo, cy].map(p => p.toText())).size, 5);
  const api = client(ctx, ctx.baseline);
  const {as, admin, advance, ranked, funding} = api;
  const aliceGrant = await grant(ctx.pic, api, alice);
  const boGrant = await grant(ctx.pic, api, bo);
  assert.notEqual(aliceGrant, boGrant);

  // Retire one generation first. The same principal, key and order ID are
  // used again in generation two so a stale cancel would affect a real order.
  assert.equal(await as(alice, 'join_round', 1n), 0);
  assert.equal(await admin('start_round', 1n, 30), 0);
  assert.equal(await as(alice, 'place', RANKED, 1n, 11n, BUY, U, PRICE), 0);
  const oldId = (await ranked(alice)).orders[0].id;
  await advance(31);
  assert.equal(await admin('finalize', 1n, PRICE), 0);
  const archived = (await ranked(alice)).standings;
  assert.equal(archived.length, 1);
  assert.equal(await admin('next_round', 1n), 0);
  assert.equal(await as(alice, 'join_round', 2n), 0);
  assert.equal(await as(bo, 'join_round', 2n), 0);
  assert.equal(await admin('start_round', 2n, 60), 0);

  // Cy has 7 units confirmed and another 2 pending. Neither is spendable.
  assert.equal(await as(cy, 'request_verification', 1n), 0);
  const ticket = (await funding(cy)).ticket;
  assert.equal(await admin('attest_simulated', ticket, 33n), 0);
  assert.equal(await as(cy, 'simulate_deposit', CASH, 7n * U, 2n), 0);
  assert.equal(await as(cy, 'confirm_deposits', 3n), 0);
  assert.equal(await as(cy, 'simulate_deposit', CASH, 2n * U, 4n), 0);

  // Bo's stake is still cooling down. His SOL ask rests before Alice bids.
  assert.equal(await as(bo, 'stake_insurance', ...stake), 0);
  assert.equal(await as(bo, 'deposit', SOL, U, 10n), 0);
  assert.equal(await as(bo, 'place', ...offer), 0);
  await advance(1);
  assert.equal(await admin('tick_market', OPEN, 0n, 99n * U), 0);
  assert.equal(await as(alice, 'place', ...bid), 0);
  const deadline = (await as(guest, 'oracle_state')).now_ns + 10n * SECOND;
  assert.equal(await as(alice, 'place_until', ...contest, deadline), 0);

  // A new oracle epoch reuses fetch ID 1. Its partial vote must survive.
  assert.equal(await admin('oracle_begin', 1n, 1n), 0);
  assert.equal(await admin('oracle_roll', 1n), 0);
  await advance(1);
  assert.equal(await admin('oracle_begin', 2n, 1n), 0);
  for (let source = 0; source < 3; source++) {
    assert.equal(await admin('oracle_report', 2n, 1n, source, PRICE), 0);
  }
  await assert.rejects(as(alice, 'set_dispatch_paused', true), /controller required/);
  await pause(ctx.pic, admin);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  await pause(ctx.pic, admin);

  const saved = await retained(api);
  const {oracle, buyer, maker, competition, depositor, deposits, policy} = saved;
  assert.deepEqual(saved.previous, archived);
  assert.deepEqual([oracle.epoch, oracle.fetch, oracle.sample.replies, oracle.sample.decision], [2n, 1n, 7, 0]);
  assert.deepEqual([buyer.orders[0].status, buyer.held_cash, buyer.trades.length], [1, 10_110_100_000n, 0]);
  assert.deepEqual([maker.orders[0].status, maker.sol, maker.cash, policy.shares], [2, U, 150n * U, PRICE]);
  assert.deepEqual([competition.round, competition.orders[0].id, competition.orders[0].deadline_ns,
    competition.held_cash], [2n, oldId, deadline, 10_010_000_000n]);
  assert.deepEqual([depositor.member, depositor.cash, deposits.assets[CASH].claimable,
    deposits.assets[CASH].pending, deposits.reserved], [false, 0n, 7n * U, 2n * U, 9n * U]);
  return {saved, aliceGrant, boGrant, oldId, deadline};
}

async function checkAuthorityAndRetries(ctx, api) {
  const {saved, aliceGrant, boGrant, oldId, deadline} = ctx.state;
  const {as, admin, open, funding, insurance} = api;
  assert.equal(await as(alice, 'claim_status', aliceGrant), 2);
  assert.equal(await as(bo, 'claim_status', boGrant), 2);
  assert.equal(await as(bo, 'claim_status', aliceGrant), 0);
  assert.equal(await as(alice, 'claim_open'), 0n);
  assert.equal(await as(cy, 'claim_open'), 0n);
  assert.deepEqual((await open(guest)).orders, []);
  assert.deepEqual((await funding(bo)).receipts, []);
  assert.equal((await insurance(alice)).shares, 0n);
  assert.equal(await as(guest, 'place', ...bid), 1);
  assert.equal(await admin('place', ...bid), 14);
  assert.equal(await as(bo, 'cancel', OPEN, 0n, saved.buyer.orders[0].id), 8);
  assert.equal(await as(alice, 'cancel', RANKED, 1n, oldId), 2);
  assert.equal(await as(alice, 'withdraw', OPEN, 0n, CASH, GRANT, 12n), 6);
  assert.equal(await as(bo, 'unstake_insurance', PRICE, PRICE, 2n), 9);
  await assert.rejects(as(cy, 'verification_owner', saved.deposits.ticket), /controller required/);
  assert.deepEqual([...await admin('verification_owner', saved.deposits.ticket)], [...cy.toUint8Array()]);
  await assert.rejects(as(bo, 'oracle_report', 2n, 1n, 3, PRICE), /controller required/);
  assert.equal(await admin('oracle_report', 1n, 1n, 3, PRICE), 2);

  // A retry never adds a second hold, extends a deadline, relocks a stake
  // or sweeps a newer deposit into the earlier confirmation.
  assert.equal(await as(alice, 'place', ...bid), 0);
  assert.equal(await as(alice, 'place', OPEN, 0n, 11n, BUY, U, PRICE), 10);
  assert.equal(await as(alice, 'place_until', ...contest, deadline), 0);
  assert.equal(await as(alice, 'place_until', ...contest, deadline + 1n), 10);
  assert.equal(await as(bo, 'deposit', SOL, U, 10n), 0);
  assert.equal(await as(bo, 'stake_insurance', ...stake), 0);
  assert.equal(await as(cy, 'confirm_deposits', 3n), 0);
  assert.equal(await as(cy, 'simulate_deposit', CASH, 2n * U, 4n), 0);
  assert.equal(await as(cy, 'simulate_deposit', CASH, 3n * U, 4n), 10);
  assert.equal(await admin('oracle_report', 2n, 1n, 0, PRICE), 0);
  assert.equal(await admin('oracle_report', 2n, 1n, 0, PRICE + U), 10);
  assert.deepEqual(await retained(api), saved);
}

async function resolveOrders(api, original, saved) {
  const {as, admin, advance, open, ranked} = api;
  for (const source of [3, 4]) assert.equal(await admin('oracle_report', 2n, 1n, source, PRICE), 0);
  const oracle = await as(guest, 'oracle_state');
  assert.deepEqual([oracle.accepted, oracle.sample.decision, oracle.dispatched_ns],
    [1n, 31, saved.oracle.sample.dispatch_ns]);
  const buyer = await original.open(alice), maker = await open(bo);
  assert.deepEqual([buyer.cash, buyer.sol, buyer.held_cash, buyer.orders[0].status, buyer.orders[0].fee],
    [14_990_000_000n, U, 0n, 3, 10_000_000n]);
  assert.deepEqual([maker.cash, maker.sol, maker.orders[0].status, maker.orders[0].fee],
    [24_995_000_000n, 0n, 3, 5_000_000n]);
  assert.equal(buyer.cash + maker.cash + saved.policy.value + buyer.orders[0].fee + maker.orders[0].fee, 2n * GRANT);
  assert.equal(buyer.trades.length, 1);
  const [fill] = buyer.trades;
  assert.deepEqual([fill.quantity, fill.price, fill.buyer, fill.seller], [U, PRICE, buyer.player, maker.player]);
  assert.equal(await original.admin('oracle_report', 2n, 1n, 4, PRICE), 0);
  assert.equal(await original.as(alice, 'place', ...bid), 0);
  assert.equal(await as(bo, 'place', ...offer), 0);
  assert.deepEqual(snapshot(await open(alice)), snapshot(buyer));
  assert.deepEqual(snapshot(await open(bo)), snapshot(maker));

  // The other venue's order has its original absolute deadline and expires
  // without a fill even though the next dealer quote would have crossed.
  assert.deepEqual(snapshot(await ranked(alice)), saved.competition);
  await advance(11);
  assert.equal(await admin('tick_market', RANKED, 2n, PRICE), 0);
  const expired = await original.ranked(alice);
  assert.deepEqual([expired.orders[0].status, expired.held_cash, expired.cash, expired.trades.length],
    [5, 0n, GRANT, 0]);
  assert.deepEqual(await as(guest, 'previous_standings'), saved.previous);
}

async function recoverFunds(api, original) {
  const {as, open, funding, advance} = api;
  assert.equal(await as(cy, 'claim_deposit', CASH, 5n), 0);
  assert.equal((await original.open(cy)).cash, 7n * U);
  assert.equal((await funding(cy)).reserved, 2n * U);
  assert.equal(await as(cy, 'confirm_deposits', 6n), 0);
  assert.equal(await original.as(cy, 'claim_deposit', CASH, 5n), 0);
  assert.equal((await open(cy)).cash, 7n * U);
  assert.equal(await as(cy, 'claim_deposit', CASH, 7n), 0);
  assert.equal(await as(cy, 'claim_deposit', CASH, 7n), 0);
  const paid = await original.funding(cy);
  assert.deepEqual([paid.used, paid.reserved, paid.assets[CASH].claimed, (await open(cy)).cash],
    [9n * U, 0n, 9n * U, 9n * U]);
  assert.deepEqual(paid.receipts.map(r => [r.claim_key, r.wallet_after]), [[5n, 7n * U], [7n, 9n * U]]);

  await advance(600);
  assert.equal(await as(bo, 'unstake_insurance', PRICE, PRICE, 2n), 0);
  assert.equal(await original.as(bo, 'unstake_insurance', PRICE, PRICE, 2n), 0);
  assert.equal((await original.insurance(bo)).shares, 0n);
  assert.equal((await open(bo)).cash, 34_995_000_000n);
}

export async function verify(ctx) {
  assert.equal(ctx.step, 1, 'supply a single candidate');
  assert.equal(ctx.baseline.wasmSha256, ctx.current.wasmSha256, 'same-release rehearsal');
  const original = client(ctx, ctx.baseline), restored = client(ctx, ctx.current);
  assert.deepEqual(await retained(original), ctx.state.saved);
  assert.deepEqual(await retained(restored), ctx.state.saved);
  await checkAuthorityAndRetries(ctx, restored);
  await resolveOrders(restored, original, ctx.state.saved);
  await recoverFunds(restored, original);
  return 'Same-image KEEP preserved grants, owner authority, receipts, cutoff and generations. One open fill, one ranked expiry, two deposit claims and one stake exit.';
}
