// T-03. A public ID, a private placement key and a bulk watermark are
// different capabilities. Rewind only the local exchange between schedules.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, BUY = 0, SELL = 1, LIMIT = 0, FOK = 2;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4, KILLED = 5;
const KEY = 41n, ID = 3n, HIGH = (1n << 64n) - 1n, SECOND = 1_000_000_000n;
const LOT = 100_000_000n, ASK = 100n * LOT, CAP = 101n * LOT, AWAY = 104n * LOT, MARK = 93n * LOT;
const CASH = 250_000_000n, INITIAL = 202_202_000n, REST = 101_101_000n;
const owners = [alice, bo, cy], keeper = identity(10);
const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));
const byId = 'cancel_released', handles = [byId, 'cancel_stage', 'cancel'];
const withoutTime = ({now_ns, ...fields}) => fields;
const fills = rows => rows.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]);

async function checkpoint({pic, sender, canisterId}, restore) {
  const blob = IDL.Vec(IDL.Nat8);
  await pic.stopCanister({canisterId, sender});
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
    await pic.startCanister({canisterId, sender});
  }
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const command = async (who, cmd, expected = 0) =>
    assert.equal(await call(who, ...cmd), expected, cmd.join(' '));
  const account = who => call(who, 'account_snapshot');
  const revision = async () => (await account(alice)).revision;
  const control = (who = alice) => call(who, 'maker_state');
  const detail = (who = alice) => call(who, 'stage_detail', KEY);
  const ticket = async (who, key) => (await call(who, 'order_status', [key]))[0].some.order;
  const settle = () => command(keeper, ['settle_stages']);
  const close = (method = byId, code = 0) => command(alice, [method, method === byId ? ID : KEY], code);
  const order = (who, key, price, amount = LOT, kind = LIMIT, until = 0n) =>
    command(who, ['order', BTC, key, SELL, amount, price, kind, until]);
  const configure = epoch => command(sender, ['configure_prices', epoch, publishers.map(p => p.toUint8Array())]);
  const peers = await installLedgers(ctx, [cy]), [usd, btc] = peers;
  for (const p of peers) await command(sender, ['configure', p.asset, p.canisterId.toUint8Array()]);
  for (const [from, p, amount] of [[alice, usd, CASH], [alice, btc, LOT], [bo, btc, 2n * LOT], [cy, btc, 2n * LOT]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    await command(from, ['claim_push', p.asset, amount, key, block]);
  }
  const history = await Promise.all(peers.map(p => p.blocks()));
  await configure(1n);
  let pause = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    pause = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks, pause.pending_call_callbacks], [true, 0, 0n]);

  // Both key fallback and cancellation through a watermark would release
  // this older ask. Its extra coin is accounted for separately from purchases.
  await order(alice, ID, AWAY);
  await order(bo, KEY, ASK);
  const old = await ticket(alice, ID), offer = await ticket(bo, KEY);
  assert.deepEqual([old.id, old.key, old.status, old.held, offer.id, offer.key], [1n, ID, OPEN, LOT, 2n, KEY]);
  const initialRevision = await revision(), funded = await checkpoint(ctx);
  const refusals = [], results = [];

  // Strip only the query clock. Retain the deadlines, lease state, economic
  // revision, payment receipts, fills, order links and every asset balance.
  async function snapshot() {
    const customers = await Promise.all(owners.map(async who => {
      const head = await account(who), {now, ...wallet} = head.wallet.wallet;
      return [{...head, wallet: {...head.wallet, wallet}}, withoutTime(await control(who)),
        withoutTime(await call(who, 'stage_list', 0n, 32)), await call(who, 'my_transfers')];
    }));
    return [customers, withoutTime(await call(keeper, 'book', BTC)), await call(alice, 'protocol_fees', USD)];
  }
  async function unchanged(fn) {
    const before = await snapshot();
    await fn();
    assert.deepEqual(await snapshot(), before);
  }

  // With dispatch paused Bo has a due lease and an overdue ask. A refusal
  // cannot run the usual pre-action maintenance, even for an authenticated
  // trader. An eligible live ID must still use that maintenance path.
  async function overdue(at, time) {
    await settle();
    await settle();
    const other = await detail(cy);
    assert.deepEqual([other.receipt.status, other.order.some.id, other.order.some.key,
      other.order.some.status, other.order.some.held], [18, 4n, KEY, OPEN, LOT]);
    const fok = await call(cy, 'stage_status', 42n);
    assert.deepEqual([fok.status, fok.order_id, (await ticket(cy, 42n)).status], [3, 5n, KILLED]);
    await command(alice, ['direct_swap', BTC, SELL, true, 55n, LOT, AWAY, 1n, time(15)]);
    const swap = await ticket(alice, 55n);
    assert.deepEqual([swap.id, swap.kind, swap.status], [6n, 5, KILLED]);
    await order(bo, 66n, AWAY, LOT, LIMIT, time(8));
    await at(4);
    await command(bo, ['cancel_after', 0n, {some: 5}]);
    await at(10);
    const due = await ticket(bo, 66n);
    assert.deepEqual([due.status, due.held, (await control(bo)).cutoff_ns], [EXPIRED, LOT, time(9)]);
    await unchanged(async () => {
      const probes = [
        [sender, ID, 1], [Principal.anonymous(), ID, 1], [alice, 0n, 5],
        [keeper, ID], [alice, HIGH], [alice, 900n], [alice, old.id], [alice, KEY],
        [alice, 4n], [cy, ID], [cy, fok.order_id], [alice, swap.id], [bo, due.id],
      ];
      for (const [who, id, expected = 8] of probes) {
        const code = await call(who, byId, id);
        assert.equal(code, expected, 'refusal at ' + id);
        refusals.push(code);
      }
    });
    const before = await revision();
    await close();
    assert.equal(await revision(), before + 2n);
    assert.equal((await ticket(bo, 66n)).held, 0n);
    const lease = await control(bo);
    assert.deepEqual([lease.generation, lease.cutoff_ns], [2n, 0n]);
    assert.ok(lease.fired_ns >= time(10));
    assert.deepEqual(await detail(cy), other);
    assert.deepEqual(await ticket(alice, ID), old);
    assert.deepEqual(await ticket(alice, 55n), swap);

    // A replay of Alice's terminal ID also leaves unrelated overdue work
    // intact. Cy can still close her live sell under her own ID and key.
    await order(bo, 67n, AWAY, LOT, LIMIT, time(11));
    await at(12);
    await unchanged(() => close());
    assert.equal((await ticket(bo, 67n)).held, LOT);
    await settle();
    assert.equal((await ticket(bo, 67n)).held, 0n);
    await command(cy, [byId, 4n]);
    await command(cy, ['cancel_stage', KEY]);
    const retired = await detail(cy);
    assert.deepEqual(retired.receipt, other.receipt);
    assert.deepEqual([retired.order.some.status, retired.order.some.held], [CANCELLED, 0n]);
  }

  async function audit(rev, bucket) {
    assert.equal((await admin('set_dispatch_paused', false)).paused, false);
    for (const p of peers) {
      const total = p === usd ? CASH : p === btc ? 5n * LOT : 0n;
      const f = await call(alice, 'protocol_fees', p.asset), each = p === usd ? bucket : 0n;
      assert.deepEqual([f.code, f.revision, f.vault, f.treasury], [0, rev, each, each]);
      const a = await admin('reserve_status', p.asset);
      assert.deepEqual([a.valid, a.exact, a.frozen, a.revision, a.actual, a.liabilities,
        a.fees, a.locked, a.unresolved], [true, true, false, rev, total, total, each * 2n, 0n, 0]);
      assert.equal(await p.reserve(), total);
      const outside = await p.balance(alice) + await p.balance(bo) + await p.balance(cy);
      assert.equal(await p.actor.icrc1_total_supply(), total + outside);
      assert.deepEqual(await p.blocks(), history[p.asset]);
    }
  }

  const schedules = [...handles, 'paused-rotation-half', 'overdue'].map(name => ({name}));
  // The key exists while waiting. The public ID starts only at release.
  // Compare all three handles once the ticket exists, including after a
  // pause and a publisher rotation. Only an ID can miss before release.
  for (const boundary of ['hard', 'lease', 'release']) for (const offset of [-1, 0, 1]) {
    for (const first of ['other', 'id']) {
      const modes = boundary === 'release' ? [false] : [false, true];
      for (const rotated of modes) for (const method of boundary === 'release' ? [byId] : handles) {
        schedules.push({name: boundary + '-' + first, boundary, first, offset, method, rotated});
      }
    }
  }
  for (const {name, boundary, first, offset, method, rotated} of schedules) {
    if (results.length) await checkpoint(ctx, funded);
    assert.equal(await revision(), initialRevision);
    const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
    let alignment = 0;
    const at = async (sec, shift = 0) => {
      await pic.setTime(start + 1000 * sec);
      const ticks = 1 + alignment + shift;
      if (ticks) await pic.tick(ticks);
    };
    await at(0);
    await close(byId, 8);
    const origin = (await control()).now_ns;
    alignment = Number(origin % SECOND) - 1;
    assert.ok(alignment === 0 || alignment === 1);
    const time = sec => origin + BigInt(sec) * SECOND;
    const deadline = time(15);
    const stage = ['stage_limit', BTC, KEY, BUY, 2n * LOT, CAP, 1n, deadline];
    await at(1);
    await command(alice, stage);
    const waiting = await detail();
    assert.deepEqual([waiting.receipt.code, waiting.receipt.status, waiting.receipt.key,
      waiting.receipt.created_ns, waiting.receipt.deadline_ns, waiting.receipt.order_id,
      waiting.receipt.reserved, waiting.order], [0, 17, KEY, time(1), deadline, 0n, INITIAL, null]);
    await close(byId, 8);
    assert.deepEqual(await detail(), waiting);
    assert.deepEqual(await ticket(alice, ID), old);
    assert.equal(await revision(), initialRevision + 1n);
    if (name === 'overdue') {
      await command(cy, ['stage_limit', BTC, KEY, SELL, LOT, AWAY, 1n, deadline]);
      await command(cy, ['stage_fok', BTC, 42n, SELL, LOT, AWAY, 1n, deadline]);
    }
    await at(2);
    await command(sender, ['begin_prices', BTC, 1n, 1n]);
    for (let i = 0; i < 5; ++i) await command(publishers[i], ['report_price', BTC, 1n, 1n, i, MARK]);
    const m = await call(keeper, 'market_mark', BTC);
    assert.deepEqual([m.published, m.source, m.price, m.dispatch_ns], [1n, 1, MARK, time(2)]);

    let released, saleNs, phase;
    async function release() {
      await settle();
      const d = await detail();
      if (d.order === null) {
        assert.equal(boundary, 'release');
        return;
      }
      const when = boundary === 'release' ? deadline - 1n : time(3);
      released = d.receipt;
      assert.deepEqual({...released}, {...waiting.receipt, status: 18, final_ns: when, order_id: ID,
        gross: 100_000_000n, fee: 100_000n, round: 1n, source: 1, mark: MARK, dispatch_ns: time(2),
        observed_ns: m.observed_ns, applied_ns: m.applied_ns});
      const cash = (await call(alice, 'wallet')).assets[USD];
      assert.deepEqual([d.order.some.id, d.order.some.status, d.order.some.held, cash.free, cash.held],
        [ID, OPEN, REST, 48_799_000n, REST]);
    }
    if (boundary !== 'release') {
      await at(3);
      await release();
    }
    if (handles.includes(name)) {
      // Even during a new collection, the three-second commitment applies
      // only to a waiting placement. The public remainder can close now.
      await command(sender, ['begin_prices', BTC, 1n, 2n]);
      assert.deepEqual((await call(keeper, 'market_mark', BTC)).active, [2n]);
      const rev = await revision();
      await close(name);
      assert.equal(await revision(), rev + 1n);
      assert.ok((await control()).now_ns < time(4));
      phase = 'cancelled';
    } else if (name === 'paused-rotation-half') {
      await at(4);
      await order(cy, 77n, ASK, LOT / 2n, FOK);
      saleNs = time(4);
      const half = await detail();
      assert.deepEqual([half.order.some.held, half.order.some.remaining], [50_550_500n, LOT / 2n]);
      await command(sender, ['pause', true]);
      await configure(2n);
      assert.equal((await call(keeper, 'market_mark', BTC)).epoch, 2n);
      assert.deepEqual(await detail(), half);
      await close();
      phase = 'half';
    } else if (name === 'overdue') {
      await overdue(at, time);
      phase = 'cancelled';
    } else {
      const lease = boundary === 'lease', before = offset < 0, idFirst = first === 'id';
      if (lease) {
        await at(4);
        await command(alice, ['cancel_after', 0n, {some: 5}]);
        assert.equal((await control()).cutoff_ns, time(9));
      }
      if (rotated) {
        await at(5);
        const live = await detail();
        await command(sender, ['pause', true]);
        await configure(2n);
        await command(sender, ['pause', false]);
        assert.equal((await call(keeper, 'market_mark', BTC)).epoch, 2n);
        assert.deepEqual(await detail(), live);
      }
      const sec = lease ? 9 : 15;
      await at(sec, offset);
      const firstNs = time(sec) + BigInt(offset);
      const releasing = boundary === 'release';
      const sold = !releasing && !idFirst && before;
      const missing = releasing && (idFirst || !before);
      const cancel = () => close(method, missing ? 8 : sold ? 13 : 0);
      const other = releasing ? release : () => order(cy, 77n, ASK, LOT, FOK);
      await (idFirst ? cancel() : other());
      assert.equal((await control()).now_ns, firstNs);
      if (releasing && idFirst) assert.deepEqual(await detail(), waiting);
      await (idFirst ? other() : cancel());
      if (sold) saleNs = firstNs;
      phase = missing ? 'unreleased' : sold ? 'sold' : idFirst && before ? 'cancelled' : 'expired';
      if (lease) {
        const c = await control();
        if (phase === 'cancelled') assert.deepEqual([c.generation, c.cutoff_ns], [1n, firstNs + 5n * SECOND]);
        else if (sold && method === byId) {
          // A filled ID is terminal, even when the seller committed just
          // before cutoff and the owner's other ask still needs a sweep.
          assert.deepEqual([c.generation, c.cutoff_ns, c.fired_ns], [1n, time(9), 0n]);
          assert.equal((await ticket(alice, ID)).held, LOT);
          await settle();
        }
        if (phase !== 'cancelled') {
          const fired = await control();
          assert.deepEqual([fired.generation, fired.cutoff_ns], [2n, 0n]);
          assert.ok(fired.fired_ns >= time(9));
          // The two legacy key APIs enter normal maintenance even when
          // refusing a filled ticket. That next update has reached cutoff.
          if (sold && method !== byId) assert.equal(fired.fired_ns, time(9));
        }
      }
    }

    const missed = phase === 'unreleased', sold = phase === 'sold', half = phase === 'half';
    const disconnected = boundary === 'lease' && phase !== 'cancelled';
    const [free, bought, gross, buyerFee, bucket] = missed ? [CASH, 0n, 0n, 0n, 0n]
      : sold ? [48_849_500n, 2n * LOT, 201_000_000n, 150_500n, 150_750n]
      : half ? [99_374_750n, LOT * 3n / 2n, 150_500_000n, 125_250n, 112_875n]
      : [149_900_000n, LOT, 100_000_000n, 100_000n, 75_000n];
    await unchanged(async () => {
      await close(byId, missed ? 8 : sold ? 13 : 0);
      await command(alice, stage);
      for (const method of handles.slice(1)) await close(method, sold ? 13 : 0);
      await settle();
    });
    const d = await detail(), orderStatus = sold ? FILLED : phase === 'expired' ? EXPIRED : CANCELLED;
    const page = await call(alice, 'stage_list', 0n, 32);
    assert.deepEqual([page.code, page.next, page.rows], [0, 0n, [d]]);
    if (missed) {
      assert.deepEqual([d.receipt.status, d.receipt.order_id, d.receipt.gross, d.receipt.fee,
        d.order, (await control()).through], [21, 0n, 0n, 0n, null, 2n]);
      assert.ok(d.receipt.final_ns >= deadline);
      assert.deepEqual(await ticket(bo, KEY), offer);
    } else {
      assert.deepEqual(d.receipt, released);
      assert.deepEqual(d.order.some, await ticket(alice, KEY));
      assert.deepEqual({...d.order.some}, {id: ID, key: KEY, side: BUY, kind: LIMIT, status: orderStatus,
        route_peer: 0n, price: CAP, amount: 2n * LOT, filled: bought, remaining: 2n * LOT - bought,
        held: 0n, gross, fee: buyerFee, created_ns: released.final_ns, deadline_ns: deadline});
    }
    const older = await ticket(alice, ID);
    assert.deepEqual({...older}, disconnected ? {...old, status: EXPIRED, held: 0n} : {...old});
    const sale = sold ? LOT : half ? LOT / 2n : 0n;
    const proceeds = sold ? 100_899_000n : half ? 50_449_500n : 0n;
    if (boundary === 'hard' || boundary === 'lease' || half) {
      const saleOrder = await ticket(cy, 77n);
      assert.deepEqual([saleOrder.status, saleOrder.held, saleOrder.filled], [sale ? FILLED : KILLED, 0n, sale]);
    }
    const [a, b, c] = await Promise.all(owners.map(account));
    const expected = [[free, bought + (disconnected ? LOT : 0n), disconnected ? 0n : LOT],
      [missed ? 0n : 99_950_000n, LOT, missed ? LOT : 0n], [proceeds, 2n * LOT - sale, 0n]];
    for (const [i, head] of [a, b, c].entries()) {
      const [cash, coin, ask] = expected[i];
      assert.equal(head.revision, page.revision);
      assert.deepEqual(head.wallet.wallet.assets.map(v => [v.free, v.held, v.locked]),
        [[cash, 0n, 0n], [coin, ask, 0n], ...Array(3).fill([0n, 0n, 0n])]);
      assert.ok(head.markets.slice(1).every(m => !m.orders.length && !m.fills.length));
    }
    assert.equal(expected.reduce((n, r) => n + r[0], 2n * bucket), CASH);
    assert.equal(expected.reduce((n, r) => n + r[1] + r[2], 0n), 5n * LOT);
    const prints = missed ? [] : [[1n, KEY, BUY, false, LOT, ASK, 100_000_000n, 100_000n, released.final_ns]];
    if (sale) prints.push([2n, KEY, BUY, true, sale, CAP, gross - 100_000_000n, buyerFee - 100_000n, saleNs]);
    assert.deepEqual(fills(a.markets[0].fills), prints);
    assert.deepEqual(fills(b.markets[0].fills), missed ? [] :
      [[1n, KEY, SELL, true, LOT, ASK, 100_000_000n, 50_000n, released.final_ns]]);
    assert.deepEqual(fills(c.markets[0].fills), sale ?
      [[2n, 77n, SELL, false, sale, CAP, gross - 100_000_000n, sold ? 101_000n : 50_500n, saleNs]] : []);
    const tape = await call(keeper, 'market_data', BTC, 0n, 0n, 16, 60);
    assert.deepEqual([tape.code, tape.high_water, tape.has_more, tape.volume_24h],
      [0, BigInt(prints.length), false, gross]);
    assert.deepEqual(tape.trades.map(t => [t.id, t.at_ns, t.amount, t.price]),
      prints.map(t => [t[0], t[8], t[4], t[5]]));
    await audit(page.revision, bucket);
    results.push({name, ...(boundary ? {offset, method, rotated} : {}), phase, free: String(free), held: '0',
      bought: String(bought), buyerFee: String(buyerFee), eachFeeAccount: String(bucket), fills: prints.length});
  }
  const result = {journey: 'T-03', key: String(KEY), orderId: String(ID), collisionKey: String(old.key),
    protectedId: String(old.id), unchangedLedgers: peers.length, refusals, schedules: results.length, results};
  console.log(JSON.stringify(result));
  return result;
}
