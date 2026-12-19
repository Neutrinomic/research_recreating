// T-03. One continuous local installation. Every trade spends real fixture
// deposits. Reconstruct both portfolios from expected fills and live holds,
// independently of the canister's account totals and stage projections.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ETH = 2, BUY = 0, SELL = 1, LIMIT = 0, FOK = 2;
const OPEN = 1, FILLED = 2, CANCELLED = 3, KILLED = 5;
const EPOCH = 1n, SECOND = 1_000_000_000n;
const CAP = 1_200_000_000n, FLOOR = 800_000_000n;
// These literal ticks exercise a .98 fractional bid ceiling and a .02
// fractional ask floor. The nearest outward tick must not cross on either side.
const MARK = 1_000_000_049n, BID = 1_020_000_049n, ASK = 980_000_049n;
const keepers = [identity(10), ...Array.from({length: 9}, (_, i) => identity(40 + i))];
const [keeper, ...publishers] = keepers, customers = [alice, bo];
const ceil = (n, d) => (n + d - 1n) / d;

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const command = async (who, cmd, code = 0) =>
    assert.equal(await call(who, ...cmd), code, cmd.join(' '));
  const roles = [sender, canisterId, ...customers, ...keepers];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const peers = await installLedgers(ctx), bases = peers.slice(1);
  const deposited = peers.map(p => (p.asset === USD ? 500n : 2n) * p.unit);
  for (const p of peers) await command(sender, ['configure', p.asset, p.canisterId.toUint8Array()]);
  for (const p of peers) for (const from of customers) {
    const key = 900n + BigInt(p.asset), amount = deposited[p.asset];
    const block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    await command(from, ['claim_push', p.asset, amount, key, block]);
  }
  const history = [];
  for (const p of peers) history.push(await p.blocks());
  await command(sender, ['configure_prices', EPOCH, publishers.map(p => p.toUint8Array())]);
  // Use manual worker turns to separate an eligible release from a delayed
  // report. Only dispatch is paused. The actual venue is open for trading.
  let pause = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    pause = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks, pause.pending_call_callbacks], [true, 0, 0n]);

  const account = who => call(who, 'account_snapshot');
  const stage = key => call(alice, 'stage_status', key);
  const clock = async () => (await call(alice, 'maker_state')).now_ns;
  const settle = () => command(keeper, ['settle_stages']);
  const advance = async seconds => {
    await pic.setTime(Math.floor(await pic.getTime()) + seconds * 1000);
    await pic.tick(1);
  };
  const rounds = peers.map(() => 0n), anchors = peers.map(() => 0n);
  async function begin(asset, anchor = false) {
    if (anchor) await command(publishers[8], ['report_anchor', asset, EPOCH, ++anchors[asset], MARK, 8, 0n]);
    await command(sender, ['begin_prices', asset, EPOCH, ++rounds[asset]]);
  }
  async function reports(asset, anchor, from, until) {
    for (let i = from; i < until; ++i) {
      await command(publishers[i], ['report_price', asset, EPOCH, rounds[asset], i, anchor ? 0n : MARK]);
    }
  }
  async function publish(asset, anchor = false, from = 0) {
    const round = rounds[asset];
    await reports(asset, anchor, from, anchor ? 8 : 5);
    const m = await call(keeper, 'market_mark', asset);
    const {source, dispatch_ns, observed_ns, applied_ns} = m;
    assert.deepEqual([m.active, m.published, m.price, source], [[], round, MARK, anchor ? 2 : 1]);
    assert.ok(observed_ns > 0n && observed_ns <= applied_ns);
    if (anchor) assert.ok(observed_ns === m.anchor_ns && observed_ns < dispatch_ns);
    else assert.ok(observed_ns >= dispatch_ns);
    return {source, round, mark: MARK, dispatch_ns, observed_ns, applied_ns};
  }
  async function prior(asset, anchor = false) {
    await advance(2);
    await begin(asset, anchor);
    const m = await publish(asset, anchor);
    return {...m, source: m.source + 2};
  }

  let revision = (await account(alice)).revision, nextKey = 1000n;
  const receipts = [], orders = [], fills = [], cases = [];
  let vault = 0n, treasury = 0n, selfCloses = 0, partials = 0;
  // Convert E8 prices to six-decimal cash at the final multiplication.
  const scale = asset => peers[asset].unit * 100n;
  function hold(asset, side, amount, price) {
    if (side === SELL) return amount;
    const gross = ceil(amount * price, scale(asset));
    return gross + ceil(gross, 1000n);
  }
  function ticket(who, asset, key, side, amount, price, kind, deadline_ns) {
    const order = {who, asset, id: BigInt(orders.length + 1), key, side, amount, price, kind,
      deadline_ns, status: OPEN, filled: 0n, gross: 0n, fee: 0n};
    orders.push(order);
    return order;
  }
  const orderHold = t => t.status === OPEN ? hold(t.asset, t.side, t.amount - t.filled, t.price) : 0n;
  const orderFields = t => [t.id, t.key, t.side, t.kind, t.status, t.price, t.amount, t.filled,
    t.gross, t.fee, t.deadline_ns];
  function checkOrder(seen, t) {
    assert.deepEqual(orderFields(seen), orderFields(t));
    assert.deepEqual([seen.remaining, seen.held, seen.route_peer], [t.amount - t.filled, orderHold(t), 0n]);
    if (t.created_ns !== undefined) assert.equal(seen.created_ns, t.created_ns);
  }
  function fill(taker, maker, at_ns) {
    assert.equal(maker.who, bo);
    assert.equal(taker.who, alice);
    assert.equal(maker.status, OPEN);
    assert.equal(maker.side, 1 - taker.side);
    assert.equal(maker.asset, taker.asset);
    const {asset, price, amount} = maker;
    const gross = amount * price / scale(asset);
    const mf = gross / 2000n, tf = gross / 1000n;
    for (const [t, fee] of [[maker, mf], [taker, tf]]) {
      t.filled += amount;
      t.gross += gross;
      t.fee += fee;
      assert.ok(t.filled <= t.amount);
      if (t.filled === t.amount) t.status = FILLED;
    }
    vault += (mf + tf) / 2n;
    treasury += ceil(mf + tf, 2n);
    fills.push({id: BigInt(fills.length + 1), asset, price, amount, at_ns, gross, maker, taker, mf, tf});
  }

  // Check all private tickets, including the unchanged opposite side,
  // and reconstruct each balance from the original deposits every time.
  async function check() {
    for (const who of customers) {
      const head = await account(who), own = orders.filter(t => t.who === who);
      const amounts = deposited.map(value => [value, 0n, 0n]);
      const lock = (t, value) => {
        const a = amounts[t.side === BUY ? USD : t.asset];
        a[0] -= value;
        a[1] += value;
      };
      for (const t of own) {
        amounts[USD][0] += (t.side === BUY ? -t.gross : t.gross) - t.fee;
        amounts[t.asset][0] += t.side === BUY ? t.filled : -t.filled;
        lock(t, orderHold(t));
      }
      if (who === alice) for (const r of receipts) if (!r.final_ns) lock(r, r.reserved);
      assert.equal(head.revision, revision);
      assert.deepEqual(head.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]), amounts);
      assert.deepEqual(head.markets.map(m => m.asset), [1, 2, 3, 4]);
      for (const m of head.markets) {
        const market = own.filter(t => t.asset === m.asset);
        assert.equal(m.orders.length, market.length);
        m.orders.forEach((t, i) => checkOrder(t, market[i]));
        const expected = fills.filter(f => f.asset === m.asset).map(f => {
          const t = who === bo ? f.maker : f.taker;
          return [f.id, t.key, t.side, who === bo, f.amount, f.price, f.gross, who === bo ? f.mf : f.tf, f.at_ns];
        });
        assert.deepEqual(m.fills.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]),
          expected);
      }
    }
    const fees = await call(alice, 'protocol_fees', USD);
    assert.deepEqual([fees.code, fees.revision, fees.vault, fees.treasury], [0, revision, vault, treasury]);
    const list = await call(alice, 'stage_list', 0n, 32);
    assert.deepEqual([list.code, list.revision, list.next, list.rows.length], [0, revision, 0n, receipts.length]);
    for (const [i, d] of list.rows.entries()) {
      const r = receipts.at(-1 - i);
      assert.deepEqual({...d.receipt}, r);
      if (r.status === 50) checkOrder(d.order.some, orders[Number(r.order_id) - 1]);
      else assert.equal(d.order, null);
    }
  }

  async function quote(who, asset, side, amount, price) {
    const key = ++nextKey;
    await command(who, ['order', asset, key, side, amount, price, LIMIT, 0n]);
    ++revision;
    return ticket(who, asset, key, side, amount, price, LIMIT, 0n);
  }
  async function cancel(t) {
    assert.equal(t.status, OPEN);
    await command(t.who, ['cancel', t.key]);
    t.status = CANCELLED;
    ++revision;
  }
  async function park(name, asset, side, amount, price, fok = false) {
    const now = await clock(), key = ++nextKey, deadline_ns = now + 30n * SECOND;
    const cmd = [fok ? 'stage_stall_fok' : 'stage_stall_limit', asset, key, side, amount, price, EPOCH, deadline_ns];
    const legacy = cmd.with(0, fok ? 'stage_fok' : 'stage_limit');
    const changed = cmd.with(0, fok ? 'stage_stall_limit' : 'stage_stall_fok');
    // No implicit consent from an old method or from a short deadline.
    await command(alice, legacy, 12);
    await command(alice, cmd.with(7, now + 15n * SECOND), 12);
    await command(alice, cmd.with(7, now + 61n * SECOND), 12);
    await command(alice, cmd.with(6, EPOCH + 1n), 10);
    assert.equal((await stage(key)).code, 8);
    await command(alice, cmd);
    ++revision;
    const h = await stage(key), ordinal = BigInt(receipts.length + 1);
    const r = {code: 0, asset, key, side, amount, price, epoch: EPOCH, deadline_ns, created_ns: h.created_ns,
      status: fok ? 33 : 49, sequence: ordinal, ordinal, reserved: hold(asset, side, amount, price),
      final_ns: 0n, gross: 0n, fee: 0n, order_id: 0n, mark: 0n, source: 0, round: 0n,
      dispatch_ns: 0n, observed_ns: 0n, applied_ns: 0n};
    assert.ok(now <= h.created_ns && h.created_ns + 15n * SECOND < deadline_ns);
    assert.deepEqual({...h}, r);
    receipts.push(r);
    assert.equal((await call(bo, 'stage_status', key)).code, 8);
    await command(alice, cmd);
    await command(alice, legacy, 10);
    await command(alice, changed, 10);
    await command(alice, cmd.with(7, deadline_ns + 1n), 10);
    await settle();
    await check();
    cases.push(name);
    return {r, cmd, changed, legacy};
  }

  // makers is an independent list in expected fill order. A ticketless
  // refund must not assign an ID even when good counterparty depth exists.
  async function decide({r, cmd, changed, legacy}, status, evidence, effective, makers = [], self) {
    const before = await clock();
    assert.ok(before >= r.created_ns + 15n * SECOND && before < r.deadline_ns);
    await settle();
    ++revision;
    const h = await stage(r.key);
    assert.ok(h.final_ns >= before && h.final_ns < r.deadline_ns);
    if (evidence.source < 3) assert.ok(evidence.dispatch_ns > r.created_ns);
    if ([3, 4].includes(evidence.source)) {
      assert.ok(evidence.dispatch_ns <= r.created_ns && h.final_ns - evidence.observed_ns <= 180n * SECOND);
    }
    Object.assign(r, evidence, {status, final_ns: h.final_ns});
    let t;
    if (effective !== undefined) {
      if (self) {
        assert.equal(self.who, alice);
        assert.equal(self.status, OPEN);
        self.status = CANCELLED;
        ++selfCloses;
      }
      t = ticket(alice, r.asset, r.key, r.side, r.amount, effective, status === 50 ? LIMIT : FOK, r.deadline_ns);
      t.created_ns = r.final_ns;
      if (status === 35) t.status = KILLED;
      for (const maker of makers) fill(t, maker, r.final_ns);
      Object.assign(r, {gross: t.gross, fee: t.fee, order_id: t.id});
    }
    assert.deepEqual({...h}, r);
    const detail = await call(alice, 'stage_detail', r.key);
    assert.deepEqual(detail.receipt, h);
    const [mine] = await call(alice, 'order_status', [r.key]);
    if (t) {
      assert.equal(mine.some.asset, r.asset);
      checkOrder(mine.some.order, t);
    } else assert.equal(mine, null);
    if (status === 50) assert.deepEqual(detail.order.some, mine.some.order);
    else assert.equal(detail.order, null);
    await command(alice, cmd);
    await command(alice, legacy, 10);
    await command(alice, changed, 10);
    await command(alice, cmd.with(5, r.price - 1n), 10);
    await settle();
    await check();
    return t;
  }
  async function byId(t) {
    assert.equal(t.status, OPEN);
    await command(bo, ['cancel_released', t.id], 8);
    await check();
    await command(alice, ['cancel_released', t.id]);
    ++revision;
    t.status = CANCELLED;
    await command(alice, ['cancel_released', t.id]);
    await command(alice, ['cancel_stage', t.key]);
    await check();
  }

  const offer = await quote(bo, BTC, SELL, peers[BTC].unit, MARK);
  const absent = await park('no-mark', BTC, BUY, peers[BTC].unit, CAP);
  await advance(16);
  await decide(absent, 57, {source: 5});
  await cancel(offer);

  // 9e10 wei buys one quote atom at the submitted price. The constrained
  // order would be worth less than an atom and must release all three held atoms (2 ceiling plus 1 fee).
  const mark = await prior(ETH);
  const dust = await park('dust', ETH, BUY, 90_000_000_000n, CAP);
  assert.equal(dust.r.reserved, 3n);
  await advance(16);
  await decide(dust, 57, mark);

  for (const {asset, symbol, unit} of bases) for (const side of [BUY, SELL]) {
    const buy = side === BUY, anchor = asset >= 3, amount = unit / 4n;
    const m = await prior(asset, anchor);
    const effective = buy ? BID : ASK, worse = buy ? 1n : -1n;
    const maker = price => quote(bo, asset, 1 - side, amount, price);
    const away = await maker(effective + worse);
    const first = await maker(effective), second = await maker(effective);
    const best = await maker(buy ? 1_015_003_456n : 984_996_544n);
    const self = await quote(alice, asset, 1 - side, amount, MARK);
    const pending = await park(symbol + (buy ? '-buy' : '-sell'), asset, side, unit, buy ? CAP : FLOOR);
    // Start a later collection but delay the decisive report until the
    // timeout actually commits. That late publication must not re-open it.
    await advance(12);
    await begin(asset, anchor);
    const last = anchor ? 7 : 4;
    await reports(asset, anchor, 0, last);
    const active = await call(keeper, 'market_mark', asset);
    assert.deepEqual([active.active, active.published], [[rounds[asset]], m.round]);
    await advance(4);
    const t = await decide(pending, 50, m, effective, [best, first, second], self);
    assert.equal(t.amount - t.filled, amount);
    ++partials;
    const late = await publish(asset, anchor, last);
    assert.ok(late.dispatch_ns > pending.r.created_ns && late.applied_ns > pending.r.final_ns);
    await settle();
    await check();
    const publicBook = await call(keeper, 'book', asset);
    assert.deepEqual([publicBook.orders, publicBook.fills], [[], []]);
    const levels = rows => rows.map(x => [x.price, x.amount]);
    assert.deepEqual(levels(buy ? publicBook.bids : publicBook.asks), [[effective, amount]]);
    assert.deepEqual(levels(buy ? publicBook.asks : publicBook.bids), [[away.price, amount]]);
    await byId(t);
    await cancel(away);
  }

  for (const side of [BUY, SELL]) {
    const buy = side === BUY, price = buy ? BID - 1n : ASK + 1n;
    const m = await prior(BTC);
    const away = await quote(bo, BTC, 1 - side, peers[BTC].unit, buy ? BID : ASK);
    const pending = await park(buy ? 'tight-buy' : 'tight-sell', BTC, side, peers[BTC].unit, price);
    await advance(16);
    const t = await decide(pending, 50, m, price);
    await byId(t);
    await cancel(away);
  }

  // The stalled FOK must never reach the book. Fresh processing after 15s
  // still requires every atom. A one-atom shortfall consumes no maker slice.
  const unit = peers[BTC].unit;
  await prior(BTC);
  const first = await quote(bo, BTC, SELL, unit / 2n, MARK);
  const second = await quote(bo, BTC, SELL, unit / 2n, BID);
  const killed = await park('fok-stall', BTC, BUY, unit, CAP, true);
  await advance(16);
  await decide(killed, 35, {source: 5});
  for (const short of [true, false]) {
    const pending = await park(short ? 'fok-short' : 'fok-full', BTC, BUY, unit + BigInt(short), CAP, true);
    await advance(12);
    await begin(BTC);
    await advance(4);
    const fresh = await publish(BTC);
    assert.ok(fresh.applied_ns > pending.r.created_ns + 15n * SECOND);
    const t = await decide(pending, short ? 35 : 34, fresh, CAP, short ? [] : [first, second]);
    assert.equal(t.status, short ? KILLED : FILLED);
  }

  // Audit the final book and public tape before asking the ledgers for
  // reserve balances. Only the audits should need those balance calls.
  assert.ok(orders.every(t => t.status !== OPEN));
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  await check();
  for (const p of peers) {
    const k = p.asset, total = 2n * deposited[k];
    if (k !== USD) {
      const tape = await call(keeper, 'market_data', k, 0n, 0n, 32, 60);
      const expected = fills.filter(f => f.asset === k);
      assert.deepEqual([tape.code, tape.high_water, tape.has_more, tape.volume_24h],
        [0, expected.at(-1).id, false, expected.reduce((sum, f) => sum + f.gross, 0n)]);
      assert.deepEqual(tape.trades.map(t => [t.id, t.at_ns, t.amount, t.price]),
        expected.map(f => [f.id, f.at_ns, f.amount, f.price]));
    }
    const audit = await admin('reserve_status', k);
    assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.revision, audit.actual, audit.liabilities,
      audit.fees, audit.locked, audit.unresolved], [true, true, false, revision, total, total,
      k === USD ? vault + treasury : 0n, 0n, 0]);
    const external = p.initial - deposited[k] - p.fee;
    assert.equal(await p.balance(alice), external);
    assert.equal(await p.balance(bo), external);
    assert.equal(await p.reserve(), total);
    assert.equal(await p.actor.icrc1_total_supply(), total + 2n * external);
    assert.deepEqual(await p.blocks(), history[k]);
  }
  const result = {journey: 'T-03', markets: bases.map(p => p.symbol), unchangedLedgers: peers.length,
    markE8: String(MARK), bidE8: String(BID), askE8: String(ASK), partials, fills: fills.length, selfCloses, cases};
  console.log(JSON.stringify(result));
  return result;
}
