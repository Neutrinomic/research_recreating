// Fresh-install journeys over the generated IC Wire client, using PocketIC's clock.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';

const OPEN = 0, RANKED = 1;
const PLAY = 0n, ROUND = 1n;
const BUY = 0, SELL = 1, CASH = 0, SOL = 1;
const LOBBY = 0, LIVE = 1, PENDING = 2, OFFICIAL = 3;
const STAGED = 1, RESTING = 2, FILLED = 3, CANCELLED = 4;
const OK = 0, STALE = 2, PHASE = 3, FUNDS = 6, ABSENT = 8, LOCKED = 9, CONFLICT = 10;
const unit = 100_000_000n;
const grant = 250n * unit;
const ask = 100n * unit, bid = 101n * unit, close = 110n * unit;
const key = 17n; // Intentionally reuse this across owners, modes and rounds.
const guest = Principal.anonymous();
const [alice, bo, cy, late] = [2, 3, 4, 5].map(i => Principal.selfAuthenticating(Uint8Array.of(i)));

export function args() {
  return [null];
}

function receipt(snapshot, request) {
  const matches = snapshot.orders.filter(order => order.key === request);
  assert.equal(matches.length, 1, `one owner receipt for request ${request}`);
  return matches[0];
}

// Compare the entire returned view except for the advancing IC clock.
function stable({now, ...snapshot}) {
  return snapshot;
}

function client({baseline, pic, call, callAs}) {
  const as = (who, ...args) => callAs(who, baseline, ...args);
  const admin = (...args) => call(baseline, ...args);
  const state = (who, mode) => as(who, 'state', mode);
  const play = who => state(who, OPEN);
  const ranked = who => state(who, RANKED);
  const advance = async seconds => {
    await pic.advanceTime(seconds * 1000);
    await pic.tick();
  };
  const dispatch = async (mode, round, price) => {
    await advance(1);
    assert.equal(await admin('tick_market', mode, round, price), OK);
  };
  return {as, admin, play, ranked, advance, dispatch};
}

async function claim(ctx, who, other) {
  const {as, play} = client(ctx);
  const handle = await as(who, 'claim_open');
  assert.ok(handle > 0n);
  let status = 1;
  for (let attempt = 0; status === 1 && attempt < 30; attempt++) {
    await ctx.pic.tick(2);
    status = await as(who, 'claim_status', handle);
  }
  assert.equal(status, 2, 'Takt completed the open grant');
  assert.equal(await as(other, 'claim_status', handle), 0);
  const funded = await play(who);
  assert.equal(funded.member, true);
  assert.equal(funded.cash, grant);
  assert.equal(funded.allowance, 99_750n * unit);
  assert.equal(await as(who, 'claim_open'), 0n);
  assert.deepEqual(stable(await play(who)), stable(funded));
}

async function openPartialFill(ctx) {
  const {admin, as, play, ranked, dispatch} = client(ctx);
  const untouched = stable(await ranked(alice));
  assert.equal(await as(guest, 'claim_open'), 0n);
  assert.equal(await admin('claim_open'), 0n);
  assert.equal(await as(alice, 'deposit', CASH, unit, 9n), 4);
  await claim(ctx, alice, bo);
  await claim(ctx, bo, alice);

  // The maker cannot sell a unit until it is in his own open wallet.
  assert.equal(await as(bo, 'place', OPEN, PLAY, 15n, SELL, unit, ask), FUNDS);
  const deposit = [SOL, unit, 16n];
  assert.equal(await as(bo, 'deposit', ...deposit), OK);
  assert.equal(await as(bo, 'deposit', ...deposit), OK);
  const funded = await play(bo);
  assert.equal(funded.sol, unit);
  assert.equal(funded.allowance, 99_650n * unit);
  assert.equal(await as(bo, 'deposit', CASH, 100_000n * unit, 18n), 12);
  assert.deepEqual(stable(await play(bo)), stable(funded));

  assert.equal(await as(bo, 'place', OPEN, PLAY, key, SELL, unit, ask), OK);
  assert.equal((await play(bo)).held_sol, unit);
  await dispatch(OPEN, PLAY, 99n * unit);
  const maker = await play(bo);
  assert.equal(receipt(maker, key).status, RESTING);
  assert.equal(maker.held_sol, 0n);
  assert.ok(maker.book.some(row => row.side === SELL && row.quantity === unit && row.price === ask));

  const order = [OPEN, PLAY, key, BUY, 2n * unit, bid];
  const wire = ctx.baseline.wire.place;
  const before = stable(await play(alice));
  assert.equal(await as(alice, 'place', OPEN, PLAY, 11n, BUY, unit, 105n * unit), 5);
  assert.equal(await as(alice, 'place', OPEN, PLAY, 12n, BUY, 1n, bid), 5);
  await assert.rejects(ctx.pic.updateCall({
    canisterId: ctx.canisterId, sender: alice, method: wire.methodName,
    arg: wire.encodeRequest(order).slice(0, -1),
  }), /invalid or excessive evolving Wire arguments/);
  assert.deepEqual(stable(await play(alice)), before);

  assert.equal(await as(alice, 'place', ...order), OK);
  const staged = await play(alice);
  const {id, status} = receipt(staged, key);
  assert.equal(status, STAGED);
  assert.equal(staged.cash, grant);
  assert.equal(staged.held_cash, 20_220_200_000n);
  assert.equal(staged.cash - staged.held_cash, 4_779_800_000n);
  assert.equal(staged.book.some(row => row.side === BUY), false);
  assert.equal(await as(alice, 'place', ...order), OK);
  assert.equal(await as(alice, 'place', OPEN, PLAY, key, BUY, unit, bid), CONFLICT);
  assert.equal(await as(alice, 'withdraw', OPEN, PLAY, CASH, grant, 19n), FUNDS);
  assert.equal(await as(bo, 'cancel', OPEN, PLAY, id), ABSENT);
  assert.equal(await as(alice, 'cancel', OPEN, PLAY, id), LOCKED);
  assert.deepEqual(stable(await play(alice)), stable(staged));

  // At 102 the dealer is above the bid, leaving just Bo's user ask at 100.
  await dispatch(OPEN, PLAY, 102n * unit);
  const buyer = await play(alice), seller = await play(bo);
  const partial = receipt(buyer, key), sold = receipt(seller, key);
  assert.deepEqual([partial.status, partial.filled, partial.remaining, partial.fee],
    [RESTING, unit, unit, 10_000_000n]);
  assert.deepEqual([sold.status, sold.filled, sold.fee], [FILLED, unit, 5_000_000n]);
  assert.deepEqual([buyer.cash, buyer.sol, buyer.held_cash], [14_990_000_000n, unit, 0n]);
  assert.deepEqual([seller.cash, seller.sol, seller.level], [34_995_000_000n, 0n, 1]);
  assert.equal(buyer.cash + seller.cash + sold.fee + partial.fee, 2n * grant);
  assert.equal(buyer.trades.length, 1);
  const [fill] = buyer.trades;
  assert.deepEqual([fill.buyer, fill.seller, fill.price, fill.quantity],
    [buyer.player, seller.player, ask, unit]);

  assert.equal(await as(alice, 'cancel', OPEN, PLAY, id), OK);
  const cancelled = await play(alice);
  assert.equal(receipt(cancelled, key).status, CANCELLED);
  assert.equal(cancelled.cash, buyer.cash);
  assert.equal(await as(alice, 'cancel', OPEN, PLAY, id), OK);
  assert.equal(await as(alice, 'place', ...order), OK);
  assert.deepEqual(stable(await play(alice)), stable(cancelled));
  const cashOut = [OPEN, PLAY, CASH, unit, 19n];
  assert.equal(await as(alice, 'withdraw', ...cashOut), OK);
  assert.equal(await as(alice, 'withdraw', ...cashOut), OK);
  const paid = await play(alice);
  assert.deepEqual([paid.cash, paid.sol, paid.retired], [buyer.cash - unit, unit, 0n]);
  assert.deepEqual(stable(await ranked(alice)), untouched);
  return {buyerFillCash: buyer.cash.toString(), sellerFillCash: seller.cash.toString()};
}

// Submit both ingress messages before driving either to completion. The
// order IDs, not the order of promises or the client, tell us who was first.
async function compete({baseline, canisterId, pic}) {
  const method = baseline.wire.place;
  const payload = method.encodeRequest([RANKED, ROUND, key, BUY, unit, bid]);
  const tickets = [];
  for (const sender of [alice, bo]) {
    tickets.push(await pic.client.submitCall({canisterId, sender, method: method.methodName, payload}));
  }
  for (const ticket of tickets) {
    const reply = await pic.client.awaitCall(ticket);
    assert.equal(method.decodeResponse(new Uint8Array(reply.body)), OK);
  }
}

async function rankedRound(ctx) {
  const {admin, as, play, ranked, dispatch, advance} = client(ctx);
  const openBefore = [stable(await play(alice)), stable(await play(bo))];
  assert.equal((await ranked(alice)).phase, LOBBY);
  assert.equal(await as(guest, 'join_round', ROUND), 1);
  assert.equal(await admin('join_round', ROUND), 14);
  await assert.rejects(as(alice, 'start_round', ROUND, 60), /controller required/);
  await assert.rejects(as(guest, 'tick_market', RANKED, ROUND, ask), /controller required/);
  assert.equal(await admin('start_round', ROUND, 60), 15);
  for (const who of [alice, bo, cy]) {
    assert.equal(await as(who, 'join_round', ROUND), OK);
    const lobby = await ranked(who);
    assert.equal(lobby.member, true);
    assert.equal(lobby.cash, 0n);
    assert.equal(await as(who, 'join_round', ROUND), OK);
    assert.deepEqual(stable(await ranked(who)), stable(lobby));
  }
  assert.equal(await admin('start_round', ROUND, 60), OK);
  assert.equal(await as(late, 'join_round', ROUND), PHASE);
  assert.equal((await ranked(late)).member, false);
  for (const who of [alice, bo, cy]) {
    const s = await ranked(who);
    assert.deepEqual([s.phase, s.round, s.cash, s.sol, s.level, s.maker_bps10, s.taker_bps10],
      [LIVE, ROUND, grant, 0n, 0, 50, 100]);
    assert.equal(s.standings.length, 3);
    assert.equal(s.orders.length, 0);
  }

  await compete(ctx);
  const a = receipt(await ranked(alice), key), b = receipt(await ranked(bo), key);
  assert.notEqual(a.id, b.id);
  const [first, second] = a.id < b.id ? [alice, bo] : [bo, alice];
  await dispatch(RANKED, ROUND, ask);
  const leader = await ranked(first), waiting = await ranked(second);
  assert.equal(receipt(leader, key).status, FILLED);
  assert.equal(receipt(waiting, key).status, RESTING);
  assert.equal(leader.trades.length, 1);
  assert.equal(leader.trades[0].buyer, leader.player);
  assert.equal(waiting.sol, 0n);

  // Give the second player an identical taker opportunity on the next pass.
  assert.equal(await as(second, 'cancel', RANKED, ROUND, receipt(waiting, key).id), OK);
  assert.equal(await as(second, 'place', RANKED, ROUND, 20n, BUY, unit, bid), OK);
  await dispatch(RANKED, ROUND, ask);
  for (const who of [alice, bo]) {
    const s = await ranked(who);
    assert.deepEqual([s.sol, s.cash, s.score], [unit, 14_990_000_000n, -10_000_000n]);
  }

  const before = await ranked(alice);
  assert.equal(await as(alice, 'withdraw', RANKED, ROUND, SOL, unit, 21n), 11);
  assert.deepEqual(stable(await ranked(alice)), stable(before));
  const retire = [RANKED, ROUND, CASH, ask, 22n];
  assert.equal(await as(alice, 'withdraw', ...retire), OK);
  assert.equal(await as(alice, 'withdraw', ...retire), OK);
  const retired = await ranked(alice);
  assert.deepEqual([retired.cash, retired.retired, retired.score], [4_990_000_000n, ask, before.score]);

  // The official mark is fixed by the last live tick, before the deadline.
  await dispatch(RANKED, ROUND, close);
  assert.equal(await as(cy, 'place', RANKED, ROUND, 23n, BUY, unit, close), OK);
  assert.equal((await ranked(cy)).held_cash, 11_011_000_000n);
  assert.equal(await admin('finalize', ROUND, close), PHASE);
  const clock = await ranked(cy);
  assert.equal(clock.mark, close);
  assert.ok(clock.end > clock.now);
  // Both snapshot clocks are truncated to seconds. Cross the full cutoff
  // second so IC nanoseconds cannot leave the round live.
  await advance(Number(clock.end - clock.now) + 1);
  const pending = await ranked(cy);
  assert.ok(pending.now > clock.end);
  assert.equal(pending.phase, PENDING);
  assert.equal(await as(cy, 'withdraw', RANKED, ROUND, CASH, unit, 25n), PHASE);
  assert.equal(await admin('tick_market', RANKED, ROUND, ask), PHASE);
  assert.equal(await admin('finalize', ROUND, 0n), 17);
  assert.equal(await admin('finalize', ROUND, ask), 17);
  assert.deepEqual(stable(await ranked(cy)), stable(pending));
  await assert.rejects(as(bo, 'finalize', ROUND, close), /controller required/);
  assert.equal(await admin('finalize', ROUND, close), OK);

  const closed = await ranked(cy);
  assert.equal(closed.phase, OFFICIAL);
  assert.equal(closed.held_cash, 0n);
  assert.equal(receipt(closed, 23n).status, CANCELLED);
  assert.deepEqual(closed.standings.map(({rank, score}) => [rank, score]),
    [[1, 990_000_000n], [1, 990_000_000n], [3, 0n]]);
  for (const who of [alice, bo]) {
    const s = await ranked(who);
    assert.equal(s.score, 990_000_000n);
    assert.deepEqual(s.standings, closed.standings);
  }
  assert.equal(await as(cy, 'place', RANKED, ROUND, 24n, BUY, unit, close), PHASE);
  assert.equal(await admin('finalize', ROUND, close), OK, 'identical finalization replay');
  assert.deepEqual(stable(await ranked(cy)), stable(closed));

  // Rollover retains open-play economics and rejects stale commands even
  // after the new lobby admits the same principal and client request key.
  assert.equal(await admin('next_round', ROUND), OK);
  assert.deepEqual(await as(guest, 'previous_standings'), closed.standings);
  const next = await ranked(alice);
  assert.deepEqual([next.phase, next.round, next.cash, next.member], [LOBBY, 2n, 0n, false]);
  assert.equal(await as(alice, 'join_round', 2n), OK);
  assert.equal(await admin('start_round', 2n, 60), OK);
  assert.equal(await as(alice, 'place', RANKED, 2n, key, BUY, unit, bid), OK);
  const replacement = await ranked(alice);
  assert.equal(await as(alice, 'cancel', RANKED, ROUND, receipt(replacement, key).id), STALE);
  assert.equal(await as(alice, 'withdraw', ...retire), STALE);
  assert.deepEqual(stable(await ranked(alice)), stable(replacement));
  assert.deepEqual([stable(await play(alice)), stable(await play(bo))], openBefore);
  return {firstTicketPlayer: leader.player, ranks: closed.standings.map(row => row.rank)};
}

export async function seed(ctx) {
  const roles = [ctx.sender, guest, alice, bo, cy, late].map(p => p.toText());
  assert.equal(new Set(roles).size, roles.length, 'separate controller, guest and player identities');
  const open = await openPartialFill(ctx);
  const contest = await rankedRound(ctx);
  const summary = {journey: 'Open fill to ranked tie and round rollover', open, contest};
  console.log(JSON.stringify(summary));
  return summary;
}
