// D-06. Replay Admission.tla's noncrossing bid, one maker departure and
// one owner-authorized closure in every serial order. P = original bid,
// V = slot vacated, S = close key, R = an independent second placement.
// The caller sees no evidence of acceptance from a lost reply. In this
// harness the order result is observed by the test oracle only.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ICP = 3, BUY = 0, SELL = 1;
const LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4, KILLED = 5;
const NONE = 0, SEALED = 1, TICKET = 2, CLOSE = 'close_unused_order', READ = 'order_recovery';
const KEY = 135n, LOT = 100_000_000n, PRICE = 1_000_000_000n;
const CASH = 2_000_000_000n, LOCK = 1_000_000n, HOLD = 10_010_000n, SECOND = 1_000_000_000n;
const bid = {asset: BTC, key: KEY, side: BUY, amount: LOT, price: PRICE, kind: LIMIT, deadline_ns: 0n};
const argsOf = r => [r.asset, r.key, r.side, r.amount, r.price, r.kind, r.deadline_ns];
const maker = key => ({key, asset: BTC, side: BUY, amount: LOT, price: PRICE, deadline_ns: 0n, post_only: false});
const changes = [{asset: 2}, {side: SELL}, {amount: LOT + 1n}, {price: PRICE - 1n}, {kind: POST}, {deadline_ns: 10n}];

// Rewind only this local image. No transfer or external ledger effect
// occurs between checkpoints. Verify each peer's complete history as well.
async function checkpoint({pic, sender, canisterId}, restore) {
  const blob = IDL.Vec(IDL.Nat8);
  await pic.stopCanister({canisterId, sender});
  try {
    const input = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const params = {canister_id: canisterId, ...(restore ? {snapshot_id: restore} : {replace_snapshot: []})};
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [params]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

async function submit({pic, baseline, canisterId}, method, terms) {
  const wire = baseline.wire[method];
  const ticket = await pic.client.submitCall({canisterId, sender: alice, method: wire.methodName,
    payload: wire.encodeRequest(argsOf(terms))});
  const effective = {CanisterId: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  return async () => {
    const status = await pic.client.ingressStatus({messageId: {
      effective_principal: effective, message_id: ticket.messageId}});
    assert.ok(status?.body, 'both updates must have completed in one tick');
    return wire.decodeResponse(new Uint8Array(status.body));
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));
  const roles = [alice, bo, cy, sender, canisterId, ...publishers];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const a = (...cmd) => call(alice, ...cmd), b = (...cmd) => call(bo, ...cmd);
  const command = async (who, cmd, code = 0) => assert.equal(await call(who, ...cmd), code, cmd.join(' '));
  const place = (who, t, code = 0) => command(who, ['order', ...argsOf(t)], code);
  const ticket = async (who, key) => (await call(who, 'order_status', [key]))[0]?.some.order ?? null;
  const read = (who, t) => call(who, READ, ...argsOf(t));
  const close = (who, t) => call(who, CLOSE, ...argsOf(t));
  const revision = async () => (await a('account_snapshot')).revision;
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) await command(sender, ['configure', p.asset, p.canisterId.toUint8Array()]);
  for (const who of [alice, bo]) for (const [peer, amount] of [[usd, CASH], [btc, 2n * LOT]]) {
    const key = 900n + BigInt(peer.asset), block = await peer.push(who, amount, key);
    await checkReceipt(peer, block, {from: who, to: canisterId, amount, key, pull: false});
    await command(who, ['claim_push', peer.asset, amount, key, block]);
  }
  await command(sender, ['configure_prices', 1n, publishers.map(p => p.toUint8Array())]);
  const until = await nowNs(pic) + 600n * SECOND;
  await command(alice, ['prepare_withdraw', USD, LOCK - usd.fee, 902n, until]);
  const payout = await a('transfer_status', 902n);
  assert.deepEqual([payout.status, payout.amount, payout.fee], [1, LOCK - usd.fee, usd.fee]);
  const ledgers = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await ledgers();
  const wallet = async (who, free, held, coins = 2n * LOT, asks = 0n) => {
    const w = await call(who, 'wallet');
    assert.deepEqual(w.assets.map(row => [row.free, row.held, row.locked]),
      [[free, held, who === alice ? LOCK : 0n], [coins, asks, 0n], ...Array(3).fill([0n, 0n, 0n])]);
  };
  async function audit(fees = 0n) {
    for (const p of peers) {
      const r = await admin('reserve_status', p.asset);
      const total = p === usd ? 2n * CASH : p === btc ? 4n * LOT : 0n;
      assert.deepEqual([r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked, r.unresolved],
        [true, true, false, total, total, p === usd ? fees : 0n, p === usd ? LOCK : 0n, 0]);
    }
    assert.deepEqual(await a('transfer_status', 902n), payout);
    assert.deepEqual(await ledgers(), initial);
  }
  function check(row, terms, state, rev, order = null) {
    assert.deepEqual([row.code, row.state, row.revision, ...argsOf(row)],
      [0, state, rev, ...argsOf(terms)]);
    assert.deepEqual(row.order, order ? {some: order} : null);
  }
  function refuse(row, code) {
    assert.deepEqual([row.code, row.state, row.order], [code, NONE, null]);
  }
  async function recognized(who, t, state, rev, order = null) {
    check(await read(who, t), t, state, rev, order);
    check(await close(who, t), t, state, rev, order);
  }
  async function fillBook(start) {
    for (let i = 0; i < 128; i += 32) {
      const rows = Array.from({length: 32}, (_, j) => maker(start + BigInt(i + j)));
      assert.deepEqual([...await b('maker_batch', rows)], Array(32).fill(0));
    }
  }
  async function cancelThrough(through, count) {
    assert.deepEqual({...await b('cancel_orders', BTC, through)}, {code: 0, count});
  }
  // Start at the model's permanent IDs, without giving the second set of
  // orders a replacement parent. A replacement has a separate authorization.
  await fillBook(1n);
  await cancelThrough(128n, 128);
  await fillBook(129n);
  const boKeys = Array.from({length: 128}, (_, i) => BigInt(i + 129));
  const boOrders = (await b('order_status', boKeys)).map(x => x.some.order);
  assert.deepEqual(boOrders.map(x => [x.key, x.id, x.status, x.held]),
    boKeys.map(key => [key, key, OPEN, HOLD]));
  const boTicket = boOrders[6], startRevision = await revision(), full = await checkpoint(ctx);
  const result = {journey: 'D-06', schedules: [], sealed: 0, placed: 0, probes: 0,
    simultaneous: 0, variants: 0, partialGross: '', partialHeld: '', locked: String(LOCK), unchangedLedgers: peers.length};
  const vacate = () => command(bo, ['cancel', 129n]);

  async function frame(vacated, state, sealRevision, current) {
    const won = state === TICKET, active = 128n - BigInt(vacated);
    assert.equal(await revision(), current);
    const order = await ticket(alice, KEY);
    if (won) {
      assert.deepEqual([order.id, order.key, order.status, order.held, order.amount, order.price, order.filled],
        [257n, KEY, OPEN, HOLD, LOT, PRICE, 0n]);
    } else assert.equal(order, null);
    check(await read(alice, bid), bid, state, state === SEALED ? sealRevision : current, order);
    check(await read(bo, bid), bid, TICKET, current, boTicket);
    await wallet(alice, CASH - LOCK - (won ? HOLD : 0n), won ? HOLD : 0n);
    await wallet(bo, CASH - active * HOLD, active * HOLD);
    const book = await a('book', BTC);
    assert.deepEqual(book.bids.map(x => [x.price, x.amount]), [[PRICE, (active + BigInt(won)) * LOT]]);
    assert.deepEqual([book.asks, book.fills], [[], []]);
    const {now_ns, ...control} = await a('maker_state');
    assert.deepEqual(control, {generation: 0n, seconds: 0, cutoff_ns: 0n, fired_ns: 0n,
      through: won ? 257n : 256n});
    assert.deepEqual(await a('transfer_status', 902n), payout);
    return order;
  }
  for (const schedule of ['PSV', 'PVS', 'SPV', 'SVP', 'VPS', 'VSP', 'PVRS']) {
    await checkpoint(ctx, full);
    let current = startRevision, state = NONE, vacated = false, sealedAt;
    await frame(false, NONE, undefined, current);
    for (const event of schedule) {
      if (event === 'V') {
        await vacate();
        vacated = true;
        ++current;
      } else if (event === 'S') {
        if (state === NONE) {
          state = SEALED;
          sealedAt = ++current;
        }
        // Do not fetch this reply. Reconstruct the decision from the owner
        // read even when the update lost to another submission of the bid.
        await submit(ctx, CLOSE, bid);
        await pic.tick(2);
      } else {
        const code = state === SEALED ? 10 : vacated ? 0 : 7;
        await place(alice, bid, code);
        if (!code) {
          state = TICKET;
          ++current;
        }
      }
      await frame(vacated, state, sealedAt, current);
      if (vacated && state === NONE) check(await read(alice, bid), bid, NONE, current);
    }
    assert.equal(current, startRevision + 2n);
    const order = await ticket(alice, KEY);
    // Admission.tla Probe. Six individual term changes, including a dust
    // quantity on ckETH and an expired deadline, must all conflict even
    // when the original order currently occupies the last slot.
    for (const who of [alice, bo]) {
      const sealed = who === alice && state === SEALED;
      await place(who, bid, sealed ? 10 : 0);
      await recognized(who, bid, sealed ? SEALED : TICKET, sealed ? sealedAt : current,
        who === bo ? boTicket : order);
      result.probes += 2;
      for (const delta of changes) {
        const altered = {...bid, ...delta};
        await place(who, altered, 10);
        refuse(await close(who, altered), 10);
        refuse(await read(who, altered), 10);
        result.probes += 2;
      }
    }
    await frame(true, state, sealedAt, current);
    const [closed, ...kept] = (await b('order_status', boKeys)).map(x => x.some.order);
    assert.deepEqual({...closed}, {...boOrders[0], status: CANCELLED, held: 0n});
    assert.deepEqual(kept, boOrders.slice(1));
    await audit();
    result.schedules.push(schedule);
    if (state === SEALED) ++result.sealed;
    else ++result.placed;
  }

  // Two independent authenticated messages, both inducted before the
  // next round. The returned receipt, order, held balance and revision
  // must agree on one serial winner, irrespective of induction order.
  await checkpoint(ctx, full);
  await vacate();
  const placement = await submit(ctx, 'order', bid);
  const closure = await submit(ctx, CLOSE, bid);
  await pic.tick();
  const code = await placement(), receipt = await closure();
  assert.ok(code === 0 || code === 10);
  const winner = code === 0 ? TICKET : SEALED;
  const after = startRevision + 2n;
  const wonOrder = await frame(true, winner, after, after);
  check(receipt, bid, winner, after, wonOrder);
  await audit();
  ++result.simultaneous;

  // Return to the full book, then clear the book for the original order
  // variants and one partial execution. No placement below reuses an ID.
  await checkpoint(ctx, full);
  await cancelThrough(256n, 128);
  const empty = await revision();
  for (const who of [sender, Principal.anonymous()]) {
    refuse(await read(who, bid), 1);
    refuse(await close(who, bid), 1);
  }
  check(await read(cy, bid), bid, NONE, 0n);
  refuse(await close(cy, bid), 8);
  assert.equal((await call(cy, 'wallet')).member, false);
  for (const [invalid, code] of [[{key: 0n}, 5], [{asset: 0}, 2], [{kind: 4}, 5], [{side: 2}, 5],
    [{amount: 0n}, 5], [{price: 0n}, 5], [{asset: 2}, 5]]) {
    const bad = {...bid, ...invalid};
    refuse(await read(alice, bad), code);
    refuse(await close(alice, bad), code);
  }
  for (const key of [900n, 901n, 902n]) {
    refuse(await close(alice, {...bid, key}), 10);
    refuse(await read(alice, {...bid, key}), 10);
  }
  assert.equal(await revision(), empty);

  // The hard deadline participates in identity even for immediate orders.
  const seals = [];
  for (const side of [BUY, SELL]) for (const kind of [LIMIT, IOC, FOK, POST]) {
    const t = {...bid, side, kind, key: 1001n + BigInt(2 * result.variants), deadline_ns: until};
    const unused = {...t, key: t.key + 1n};
    const at = await revision();
    check(await close(alice, unused), unused, SEALED, at + 1n);
    await place(alice, unused, 10);
    await recognized(alice, unused, SEALED, at + 1n);
    seals.push([unused, at + 1n]);
    check(await read(alice, t), t, NONE, at + 1n);
    await place(alice, t);
    const order = await ticket(alice, t.key);
    const resting = kind === LIMIT || kind === POST;
    const held = resting ? (side === BUY ? HOLD : LOT) : 0n;
    assert.deepEqual([order.kind, order.side, order.id, order.deadline_ns, order.status, order.held],
      [kind, side, 257n + BigInt(result.variants), until, resting ? OPEN : kind === IOC ? CANCELLED : KILLED, held]);
    await recognized(alice, t, TICKET, at + 2n, order);
    await wallet(alice, CASH - LOCK - (side === BUY ? held : 0n), side === BUY ? held : 0n,
      2n * LOT - (side === SELL ? held : 0n), side === SELL ? held : 0n);
    if (resting) {
      await command(alice, ['cancel', t.key]);
      const old = await ticket(alice, t.key);
      assert.deepEqual({...old}, {...order, status: CANCELLED, held: 0n});
      await recognized(alice, t, TICKET, at + 3n, old);
    }
    assert.equal(await revision(), at + (resting ? 3n : 2n));
    ++result.variants;
  }
  await wallet(alice, CASH - LOCK, 0n);
  await wallet(bo, CASH, 0n);

  // A taker fills half of the recovered order. Return the current ticket,
  // not a projection of the submitted hold or a cancellation of its tail.
  await place(alice, bid);
  const sale = {...bid, key: 1200n, side: SELL, kind: FOK, amount: LOT / 2n};
  await place(bo, sale);
  const partial = await ticket(alice, KEY), sold = await ticket(bo, sale.key);
  assert.deepEqual([partial.id, partial.status, partial.filled, partial.gross, partial.fee, partial.held],
    [265n, OPEN, LOT / 2n, 5_000_000n, 2_500n, 5_005_000n]);
  assert.deepEqual([sold.id, sold.status, sold.filled, sold.gross, sold.fee, sold.held],
    [266n, FILLED, LOT / 2n, 5_000_000n, 5_000n, 0n]);
  const filledRevision = await revision();
  await recognized(alice, bid, TICKET, filledRevision, partial);
  await recognized(bo, sale, TICKET, filledRevision, sold);
  await wallet(alice, CASH - LOCK - 10_007_500n, 5_005_000n, 5n * LOT / 2n);
  await wallet(bo, CASH + 4_995_000n, 0n, 3n * LOT / 2n);
  result.partialGross = String(partial.gross);
  result.partialHeld = String(partial.held);

  // A sealed key must never be reassigned, including in the second leg.
  // In particular a replacement must reject the new key before cancelling
  // its source. Use valid windows, peers, epoch and amounts for each path.
  const [{key: sealed}] = seals[0];
  const short = await nowNs(pic) + 10n * SECOND, long = short + 20n * SECOND;
  assert.deepEqual({...await a('replace_order', KEY, sealed, LOT, PRICE, 0n)},
    {code: 10, cancelled: false, placed: false});
  assert.deepEqual([...await a('maker_batch', [maker(sealed)])], [10]);
  for (const method of ['prepare_pull', 'prepare_withdraw', 'prepare_push'])
    await command(alice, [method, USD, usd.unit, sealed, until], 10);
  await command(alice, ['claim_push', USD, CASH, sealed, 2n], 10);
  for (const method of ['stage_fok', 'stage_limit', 'stage_stall_fok', 'stage_stall_limit'])
    await command(alice, [method, BTC, sealed, BUY, LOT, PRICE, 1n, method.includes('stall') ? long : short], 10);
  await command(alice, ['direct_swap', BTC, SELL, true, sealed, LOT, PRICE, 1n, short], 10);
  for (const [left, right] of [[sealed, 1300n], [1300n, sealed]]) {
    await command(alice, ['cross_swap', BTC, ICP, left, right, LOT, PRICE, LOT / 2n, PRICE, short], 10);
    await command(alice, ['partial_swap', BTC, ICP, left, right, LOT, PRICE, PRICE, 1n, 1n, short], 10);
  }
  assert.deepEqual(await a('order_status', [1300n, sealed]), [null, null]);
  assert.deepEqual(await ticket(alice, KEY), partial);
  assert.equal(await revision(), filledRevision);
  await audit(7_500n);

  await command(alice, ['cancel', KEY]);
  const closed = await ticket(alice, KEY);
  assert.deepEqual({...closed}, {...partial, status: CANCELLED, held: 0n});
  await recognized(alice, bid, TICKET, filledRevision + 1n, closed);
  await wallet(alice, CASH - LOCK - 5_002_500n, 0n, 5n * LOT / 2n);

  // Both legs of a killed route look like standalone FOKs. Compare the
  // exact displayed terms and require both keys to keep their route links.
  const legs = [{...bid, key: 1301n, side: SELL, kind: FOK, deadline_ns: short},
    {...bid, key: 1302n, asset: ICP, amount: LOT / 2n, kind: FOK, deadline_ns: short}];
  await command(alice, ['cross_swap', BTC, ICP, legs[0].key, legs[1].key, LOT, PRICE, LOT / 2n, PRICE, short]);
  const beforeLegs = await revision();
  for (const [i, t] of legs.entries()) {
    const leg = await ticket(alice, t.key);
    assert.deepEqual([leg.route_peer, leg.status, leg.amount, leg.kind, leg.held],
      [legs[1 - i].key, KILLED, t.amount, FOK, 0n]);
    refuse(await read(alice, t), 10);
    refuse(await close(alice, t), 10);
    assert.deepEqual(await ticket(alice, t.key), leg);
  }
  assert.equal(await revision(), beforeLegs);

  // Neither a staged instruction nor the target of an earlier replacement
  // can be adopted as the customer's ordinary standalone instruction.
  const parent = {...bid, key: 1400n}, child = {...bid, key: 1401n};
  await place(alice, parent);
  assert.deepEqual({...await a('replace_order', parent.key, child.key, LOT, PRICE, 0n)},
    {code: 0, cancelled: true, placed: true});
  refuse(await close(alice, child), 10);
  assert.equal((await ticket(alice, child.key)).held, HOLD);
  await command(alice, ['cancel', child.key]);
  const staged = {...bid, key: 1402n, deadline_ns: short};
  await command(alice, ['stage_limit', BTC, staged.key, BUY, LOT, PRICE, 1n, short]);
  const stage = await a('stage_status', staged.key);
  refuse(await close(alice, staged), 10);
  assert.deepEqual(await a('stage_status', staged.key), stage);
  await pic.advanceTime(11_000);
  await pic.tick(12);
  await command(alice, ['settle_stages']);
  assert.equal((await a('stage_status', staged.key)).status, 21);

  // Move an order past its deadline with the timer disabled. A closure
  // read or write must not run a sweep on behalf of the next customer.
  let pause = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    pause = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks], [true, 0]);
  const expiring = {...bid, key: 1403n, deadline_ns: await nowNs(pic) + SECOND};
  await place(alice, expiring);
  await pic.advanceTime(1_001);
  // Publish the advanced clock to queries while the worker is disabled.
  await pic.tick(2);
  const due = await ticket(alice, expiring.key);
  assert.deepEqual([due.status, due.held], [EXPIRED, HOLD]);
  const dueRevision = await revision();
  await recognized(alice, expiring, TICKET, dueRevision, due);
  const unused = {...expiring, key: 1404n};
  check(await close(alice, unused), unused, SEALED, dueRevision + 1n);
  assert.deepEqual(await ticket(alice, expiring.key), due);
  assert.equal(await revision(), dueRevision + 1n);
  await place(alice, unused, 10);
  assert.deepEqual(await ticket(alice, expiring.key), due);
  assert.equal(await revision(), dueRevision + 1n);

  // A normal placement runs the pending sweep. Filling the table retires
  // the partial bid, fill, expiring order and replacement history.
  await fillBook(1500n);
  const retired = await revision();
  assert.equal(retired, dueRevision + 1n + 1n + 128n);
  const archive = await a('account_archive', retired, 0n, 0n);
  assert.equal(archive.code, 0);
  assert.deepEqual(archive.orders.find(r => r.order.id === partial.id).order, closed);
  await recognized(alice, bid, TICKET, retired, closed);
  await recognized(bo, sale, TICKET, retired, sold);
  const expired = await ticket(alice, expiring.key);
  assert.deepEqual({...expired}, {...due, held: 0n});
  await recognized(alice, expiring, TICKET, retired, expired);
  await recognized(alice, unused, SEALED, dueRevision + 1n);
  await place(alice, bid);
  for (const [t, rev] of seals) await recognized(alice, t, SEALED, rev);
  for (const t of [child, staged, ...legs]) refuse(await close(alice, t), 10);
  assert.equal(await revision(), retired);
  await wallet(alice, CASH - LOCK - 5_002_500n, 0n, 5n * LOT / 2n);
  await wallet(bo, CASH + 4_995_000n - 128n * HOLD, 128n * HOLD, 3n * LOT / 2n);
  // The reserve audit itself needs a maintenance lane on the exchange.
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  await audit(7_500n);
  assert.equal(await revision(), retired);
  assert.deepEqual([result.sealed, result.placed, result.probes, result.variants], [5, 2, 196, 8]);
  console.log(JSON.stringify(result));
  return result;
}
