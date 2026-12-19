// T-01. Run the same funded trade through different terminal schedules.
// Only the disposable exchange is rewound. All five ICRC ledgers stay live.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, LIMIT = 0, FOK = 2;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4, KILLED = 5;
const HELD = 17, RELEASED = 18, KEY = 41n, EPOCH = 1n, SECOND = 1_000_000_000n;
const LOT = 100_000_000n, ASK = 100n * LOT, CAP = 101n * LOT, AWAY = 102n * LOT, MARK = 93n * LOT;
const CASH = 250_000_000n, RESERVE = 202_202_000n, REMAINDER = 101_101_000n;
const begin = round => ['begin_prices', BTC, EPOCH, round];
const levels = rows => rows.map(r => [r.price, r.amount]);
const fills = rows => rows.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]);

async function checkpoint({pic, sender, canisterId}, restore) {
  const blob = IDL.Vec(IDL.Nat8);
  const params = {canisterId, sender};
  await pic.stopCanister(params);
  try {
    const type = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const value = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const response = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([type], [value]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], response);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister(params);
  }
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const as = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const command = async (who, cmd, code = 0) => assert.equal(await as(who, ...cmd), code, cmd.join(' '));
  const keeper = identity(10), reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
  const roles = [sender, canisterId, alice, bo, cy, keeper, ...reporters];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const asset of [USD, 255]) {
    const r = await as(keeper, 'protocol_fees', asset);
    assert.deepEqual([r.code, r.vault, r.treasury], [2, 0n, 0n]);
  }
  const peers = await installLedgers(ctx, [cy]), [usd, btc] = peers;
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [from, p, amount] of [[alice, usd, CASH], [bo, btc, LOT], [cy, btc, 2n * LOT]]) {
    const key = 900n, block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    await command(from, ['claim_push', p.asset, amount, key, block]);
  }
  const history = await Promise.all(peers.map(p => p.blocks()));
  assert.equal(await admin('configure_prices', EPOCH, reporters.map(p => p.toUint8Array())), 0);
  const account = who => as(who, 'account_snapshot');
  const control = () => as(alice, 'maker_state');
  const status = () => as(alice, 'stage_status', KEY);
  const mark = () => as(keeper, 'market_mark', BTC);
  const settle = () => command(keeper, ['settle_stages']);
  let pause = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    pause = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_call_callbacks, pause.pending_timer_callbacks], [true, 0n, 0]);

  // The earlier, worse ask must remain untouched. Only Bob's later ask
  // crosses Alice's limit. The price publication authorizes execution at 100.
  await command(cy, ['order', BTC, 11n, SELL, LOT, AWAY, LIMIT, 0n]);
  await command(bo, ['order', BTC, 21n, SELL, LOT, ASK, LIMIT, 0n]);
  const initialRevision = (await account(alice)).revision;
  assert.equal((await as(keeper, 'protocol_fees', USD)).revision, 0n);
  const funded = await checkpoint(ctx);
  const schedules = ['cancel_stage', 'cancel', 'watermark', 'lease', 'delayed'].map(name => ({name}));
  for (const offset of [-1, 0, 1]) for (const name of ['sale-first', 'cancel-first']) {
    schedules.push({name, offset});
  }

  // Independent ingress messages before the first tick. Neither serial
  // order of these two updates makes the dispatch strictly newer.
  async function submit(who, [name, ...args]) {
    const wire = baseline.wire[name];
    const ticket = await pic.client.submitCall({canisterId, sender: who,
      method: wire.methodName, payload: wire.encodeRequest(args)});
    return async () => wire.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  }
  async function publish(round, dispatched) {
    for (let i = 0; i < 5; ++i) {
      await command(reporters[i], ['report_price', BTC, EPOCH, round, i, MARK]);
    }
    const m = await mark();
    assert.deepEqual([m.published, m.source, m.price, m.dispatch_ns], [round, 1, MARK, dispatched]);
    return m;
  }
  async function audit(revision, each) {
    assert.equal((await admin('set_dispatch_paused', false)).paused, false);
    for (const p of peers) {
      const total = [CASH, 3n * LOT, 0n, 0n, 0n][p.asset];
      const r = await admin('reserve_status', p.asset);
      const f = await as(alice, 'protocol_fees', p.asset);
      assert.deepEqual([f.code, f.revision, f.vault, f.treasury],
        [0, revision, p === usd ? each : 0n, p === usd ? each : 0n]);
      assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities,
        r.fees, r.locked, r.unresolved], [true, true, false, revision, total, total,
        p === usd ? 2n * each : 0n, 0n, 0]);
      assert.equal(await p.reserve(), total);
      const outside = await p.balance(alice) + await p.balance(bo) + await p.balance(cy);
      assert.equal(await p.actor.icrc1_total_supply(), total + outside);
      assert.deepEqual(await p.blocks(), history[p.asset]);
    }
  }

  const results = [];
  let worked;
  for (const {name, offset} of schedules) {
    if (results.length) await checkpoint(ctx, funded);
    let revision = initialRevision;
    assert.equal((await account(alice)).revision, revision);
    assert.equal((await status()).code, 8);
    const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
    let alignment = 0;
    const at = async (seconds, shift = 0) => {
      await pic.setTime(start + seconds * 1000);
      const ticks = 1 + shift + alignment;
      if (ticks > 0) await pic.tick(ticks);
    };
    if (name === 'lease') {
      await at(9);
      await command(alice, ['cancel_after', 0n, {some: 5}]);
      ++revision;
    }
    await at(10);
    assert.equal(await admin(...begin(1n)), 0);
    const origin = (await as(keeper, 'price_sample', BTC, EPOCH, 1n)).dispatch_ns;
    // Snapshot housekeeping can defer the first ingress by one tick. Keep
    // all subsequent dispatch and deadline boundaries relative to its actual IC time.
    alignment = Number(origin % SECOND) - 1;
    assert.ok(alignment === 0 || alignment === 1);
    const time = sec => origin + BigInt(sec - 10) * SECOND;
    const deadline = time(26);
    const stage = ['stage_limit', BTC, KEY, BUY, 2n * LOT, CAP, EPOCH, deadline];
    await at(11);
    const park = await submit(alice, stage), launch = await submit(sender, begin(2n));
    await pic.tick(1);
    assert.deepEqual([await park(), await launch()], [0, 0]);
    ++revision;
    const waiting = await status();
    assert.deepEqual([waiting.code, waiting.status, waiting.sequence, waiting.ordinal, waiting.asset,
      waiting.key, waiting.side, waiting.amount, waiting.price, waiting.epoch, waiting.deadline_ns,
      waiting.created_ns, waiting.reserved], [0, HELD, 1n, 1n, ...stage.slice(1), time(11), RESERVE]);
    assert.deepEqual([waiting.order_id, waiting.final_ns, waiting.gross, waiting.fee, waiting.source,
      waiting.round, waiting.mark, waiting.dispatch_ns, waiting.observed_ns, waiting.applied_ns],
      [0n, 0n, 0n, 0n, 0, 0n, 0n, 0n, 0n, 0n]);
    const ownerOnly = await as(bo, 'stage_detail', KEY);
    assert.deepEqual([ownerOnly.receipt.code, ownerOnly.order], [8, null]);
    let released, saleNs;

    // Independent literal portfolios from StageRest.Plan. A stale query can
    // hide expired depth before the sweep, but cannot yet release its funds.
    async function check(phase, sale = false) {
      const held = phase === 'held', resting = phase === 'partial', sold = phase === 'sold';
      const locked = resting || phase === 'due';
      const [free, reserved, coin, fee, bucket] = held ? [47_798_000n, RESERVE, 0n, 0n, 0n]
        : locked ? [48_799_000n, REMAINDER, LOT, 100_000n, 75_000n]
        : sold ? [48_849_500n, 0n, 2n * LOT, 150_500n, 150_750n]
        : [149_900_000n, 0n, LOT, 100_000n, 75_000n];
      const gross = held ? 0n : sold ? 201_000_000n : 100_000_000n;
      const outcome = resting ? OPEN : sold ? FILLED : phase === 'cancelled' ? CANCELLED : EXPIRED;
      const [a, b, c] = await Promise.all([alice, bo, cy].map(account));
      const expected = [[free, reserved, coin, 0n],
        [held ? 0n : 99_950_000n, 0n, 0n, held ? LOT : 0n],
        [sold ? 100_899_000n : 0n, 0n, sold ? 0n : LOT, LOT]];
      for (const [i, head] of [a, b, c].entries()) {
        const [cash, bid, base, ask] = expected[i];
        assert.equal(head.revision, revision);
        assert.deepEqual(head.wallet.wallet.assets.map(v => [v.free, v.held, v.locked]),
          [[cash, bid, 0n], [base, ask, 0n], ...Array(3).fill([0n, 0n, 0n])]);
        assert.ok(head.markets.slice(1).every(m => !m.orders.length && !m.fills.length));
      }
      const f = await as(alice, 'protocol_fees', USD);
      assert.deepEqual([f.code, f.revision, f.vault, f.treasury], [0, revision, bucket, bucket]);
      assert.equal(expected.reduce((n, r) => n + r[0] + r[1], f.vault + f.treasury), CASH);
      assert.equal(expected.reduce((n, r) => n + r[2] + r[3], 0n), 3n * LOT);

      const d = await as(alice, 'stage_detail', KEY);
      const page = await as(alice, 'stage_list', 0n, 32);
      assert.deepEqual([page.code, page.revision, page.next, page.rows], [0, revision, 0n, [d]]);
      assert.deepEqual(d.receipt, held ? waiting : released);
      assert.deepEqual(await status(), d.receipt);
      const ticket = (await as(alice, 'order_status', [KEY]))[0];
      if (held) assert.deepEqual([d.order, ticket, a.markets[0].orders], [null, null, []]);
      else {
        const o = d.order.some;
        assert.deepEqual([ticket.some.asset, ticket.some.order, a.markets[0].orders], [BTC, o, [o]]);
        assert.deepEqual([o.id, o.key, o.side, o.kind, o.status, o.price, o.amount, o.filled, o.remaining,
          o.gross, o.fee, o.held, o.created_ns, o.deadline_ns], [3n, KEY, BUY, LIMIT, outcome, CAP, 2n * LOT,
          coin, 2n * LOT - coin, gross, fee, reserved, time(13), deadline]);
      }
      const summarize = orders => orders.map(o => [o.id, o.key, o.status, o.price, o.filled, o.gross, o.fee, o.held]);
      assert.deepEqual(summarize(b.markets[0].orders), [[2n, 21n, held ? OPEN : FILLED, ASK,
        held ? 0n : LOT, held ? 0n : 100_000_000n, held ? 0n : 50_000n, held ? LOT : 0n]]);
      const offers = [[1n, 11n, OPEN, AWAY, 0n, 0n, 0n, LOT]];
      if (sale) offers.push([4n, 12n, sold ? FILLED : KILLED, ASK,
        sold ? LOT : 0n, sold ? 101_000_000n : 0n, sold ? 101_000n : 0n, 0n]);
      assert.deepEqual(summarize(c.markets[0].orders), offers);
      const acquired = held ? [] : [[1n, KEY, BUY, false, LOT, ASK, 100_000_000n, 100_000n, time(13)]];
      if (sold) acquired.push([2n, KEY, BUY, true, LOT, CAP, 101_000_000n, 50_500n, saleNs]);
      assert.deepEqual(fills(a.markets[0].fills), acquired);
      assert.deepEqual(fills(b.markets[0].fills), held ? [] :
        [[1n, 21n, SELL, true, LOT, ASK, 100_000_000n, 50_000n, time(13)]]);
      assert.deepEqual(fills(c.markets[0].fills), sold ?
        [[2n, 12n, SELL, false, LOT, CAP, 101_000_000n, 101_000n, saleNs]] : []);
      const book = await as(keeper, 'book', BTC);
      assert.deepEqual([book.orders, book.fills, levels(book.bids), levels(book.asks)],
        [[], [], resting ? [[CAP, LOT]] : [], held ? [[ASK, LOT], [AWAY, LOT]] : [[AWAY, LOT]]]);
      const tape = await as(keeper, 'market_data', BTC, 0n, 0n, 16, 60);
      assert.deepEqual([tape.code, tape.high_water, tape.has_more, tape.volume_24h],
        [0, BigInt(acquired.length), false, gross]);
      assert.deepEqual(tape.trades.map(t => [t.id, t.at_ns, t.amount, t.price]),
        acquired.map(t => [t[0], t[8], t[4], t[5]]));
      const cash = a.wallet.wallet.assets[USD];
      return {free: String(cash.free), held: String(cash.held), buyerFee: String(d.order?.some.fee ?? 0n),
        eachFeeAccount: String(f.vault), fills: tape.trades.length};
    }

    await command(alice, stage);
    await command(alice, ['stage_fok', ...stage.slice(1)], 10);
    await command(alice, ['cancel', KEY], 14);
    await command(alice, ['cancel_stage', KEY], 14);
    await at(11.5);
    const dispatchOffsetsNs = [];
    for (const round of [1n, 2n]) {
      const earlier = await publish(round, round === 1n ? time(10) : time(11));
      assert.ok(earlier.observed_ns > waiting.created_ns);
      dispatchOffsetsNs.push(Number(earlier.dispatch_ns - waiting.created_ns));
      await settle();
      await check('held');
    }
    await at(12);
    assert.equal(await admin(...begin(3n)), 0);
    const m = await publish(3n, time(12));
    await check('held');
    await at(13);
    await settle();
    ++revision;
    released = await status();
    assert.deepEqual({...released}, {...waiting, status: RELEASED, final_ns: time(13), order_id: 3n,
      gross: 100_000_000n, fee: 100_000n, round: 3n, source: 1, mark: MARK, dispatch_ns: time(12),
      observed_ns: m.observed_ns, applied_ns: m.applied_ns});
    await settle();
    await command(alice, stage);
    await command(alice, stage.with(7, deadline - 1n), 10);
    await command(alice, ['order', BTC, KEY, BUY, 2n * LOT, CAP, LIMIT, deadline], 10);
    const partial = await check('partial');
    dispatchOffsetsNs.push(Number(released.dispatch_ns - waiting.created_ns));
    const example = {dispatchOffsetsNs, markE8: String(released.mark), askE8: String(ASK),
      limitE8: String(waiting.price), originalHold: String(waiting.reserved),
      residualHold: partial.held, partialFree: partial.free};
    worked ??= example;
    assert.deepEqual(example, worked);

    let phase;
    if (offset !== undefined) {
      // The first ingress lands at the selected boundary. The second runs
      // in the following turn and cannot overwrite the first decision.
      const sold = name === 'sale-first' && offset < 0;
      phase = sold ? 'sold' : offset < 0 ? 'cancelled' : 'expired';
      await at(26, offset);
      const sell = () => command(cy, ['order', BTC, 12n, SELL, LOT, ASK, FOK, 0n]);
      const cancel = () => command(alice, ['cancel_stage', KEY], sold ? 13 : 0);
      await (name === 'sale-first' ? sell() : cancel());
      const firstNs = (await control()).now_ns;
      assert.equal(firstNs - deadline, BigInt(offset));
      const firstDecision = await as(alice, 'stage_detail', KEY);
      await (name === 'sale-first' ? cancel() : sell());
      assert.deepEqual(await as(alice, 'stage_detail', KEY), firstDecision);
      if (sold) saleNs = firstNs;
      revision += sold ? 1n : 2n;
    } else if (name === 'lease' || name === 'delayed') {
      phase = 'expired';
      const cutoff = name === 'lease' ? time(16) : deadline;
      if (name === 'lease') assert.equal((await control()).cutoff_ns, cutoff);
      await at(name === 'lease' ? 16 : 26, 1);
      assert.equal((await control()).now_ns, cutoff);
      await check('due');
      if (name === 'delayed') await at(35);
      await settle();
      if (name === 'lease') {
        const c = await control();
        assert.deepEqual([c.generation, c.fired_ns, c.cutoff_ns], [2n, cutoff + 1n, 0n]);
      }
      ++revision;
    } else {
      // During a later collection, even before the initial three seconds,
      // cancellation must reach the public remainder, never the old hold.
      phase = 'cancelled';
      assert.equal(await admin(...begin(4n)), 0);
      assert.deepEqual((await mark()).active, [4n]);
      if (name === 'watermark') {
        for (const [id, count] of [[2n, 0], [3n, 1]]) {
          assert.deepEqual({...await as(alice, 'cancel_orders', BTC, id)}, {code: 0, count});
        }
      } else await command(alice, [name, KEY]);
      assert.ok((await control()).now_ns < time(14));
      ++revision;
    }
    await command(alice, stage);
    await command(alice, ['stage_fok', ...stage.slice(1)], 10);
    for (const method of ['cancel_stage', 'cancel']) {
      await command(alice, [method, KEY], phase === 'sold' ? 13 : 0);
    }
    await settle();
    const outcome = await check(phase, offset !== undefined);
    await audit(revision, BigInt(outcome.eachFeeAccount));
    results.push({name, ...(offset === undefined ? {} : {offset}), phase, ...outcome});
  }
  const result = {journey: 'T-01', schedules: results.length, ...worked, unchangedLedgers: peers.length, results};
  console.log(JSON.stringify(result));
  return result;
}
