// Local T-01 rollback. Every interruption uses the same held order, earlier
// resting maker and full working book. Only the throwaway image has traps.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const diagnostics = ['RELEASE', 'ARCHIVE', 'BOOK', 'RECEIPT', 'LISTENER', 'REPLY'];
const driver = n => identity(80 + n);
const observer = identity(86), sentinel = 2n ** 64n - 1n;
const BTC = 1, USD = 0, EPOCH = 1n, KEY = 41n, ASK = 11n;
const LOT = 100_000_000n, CASH = 250_000_000n;
const CAP = 101n * LOT, PRICE = 100n * LOT, MARK = 93n * LOT;
const HOLD = 202_202_000n, REST = 101_101_000n, GROSS = 100_000_000n;
const TAKER = 100_000n, MAKER = 50_000n;
const totals = [CASH, LOT, 0n, 0n, 0n];
const request = (deadline, method = 'stage_limit') => [method, BTC, KEY, 0, 2n * LOT, CAP, EPOCH, deadline];
const as = (ctx, image) => (who, ...cmd) => ctx.callAs(who, image, ...cmd);
const summary = 'Six staged limit traps preserved the original hold, wallets, archive, ask and Rechain tip. '
  + 'After KEEP one decision retired 127 orders, bought one ckBTC and kept 101101000 quote '
  + 'atoms for the remainder. Cancellation returned only that hold. All five ledgers matched.';

// Ignore only the moving query clock. Every economic timestamp is compared.
function withoutClock({now_ns, ...fields}) {
  assert.ok(now_ns > 0n);
  return fields;
}

async function archive(call, who, revision, released) {
  const saved = [];
  for (const count of released && who === alice ? [64, 63] : [0]) {
    const p = await call(who, 'account_archive', revision, saved.at(-1)?.id ?? 0n, 0n);
    assert.deepEqual([...p.owner], [...who.toUint8Array()]);
    assert.deepEqual([p.code, p.revision, p.has_more, p.orders.length, p.fills],
      [0, revision, count === 64, count, []]);
    for (const {asset, order} of p.orders) {
      assert.equal(asset, BTC);
      saved.push(order);
    }
  }
  return saved;
}

function checkOldOrders(rows) {
  assert.equal(rows.length, 127);
  for (const [i, o] of rows.entries()) {
    assert.deepEqual([o.id, o.key, o.kind, o.side, o.status, o.price, o.amount, o.remaining,
      o.held, o.filled, o.fee, o.gross], [BigInt(i + 1), BigInt(1000 + i), 2, 0, 5, CAP, LOT,
      LOT, 0n, 0n, 0n, 0n]);
  }
}

async function accounting(ctx, image, peers, phase) {
  const call = as(ctx, image), accounts = [], ledgers = [], audits = [], fees = [];
  const released = phase !== 'waiting', closed = phase === 'closed';
  const detail = await call(alice, 'stage_detail', KEY), row = detail.receipt;
  assert.deepEqual(await call(alice, 'stage_status', KEY), row);
  assert.deepEqual([row.code, row.status, row.key, row.asset, row.side, row.sequence, row.ordinal,
    row.epoch, row.amount, row.price, row.reserved],
    [0, released ? 18 : 17, KEY, BTC, 0, 1n, 1n, EPOCH, 2n * LOT, CAP, HOLD]);
  const foreign = await call(bo, 'stage_detail', KEY);
  assert.deepEqual([foreign.receipt.code, foreign.order], [8, null]);
  const mark = withoutClock(await call(cy, 'market_mark', BTC));
  const sample = await call(cy, 'price_sample', BTC, EPOCH, 1n);
  assert.deepEqual([mark.epoch, mark.published, mark.source, mark.price, mark.accepted, mark.active,
    sample.decision_mask, sample.reason, sample.outcome], [EPOCH, 1n, 1, MARK, 1n, [], 31, 1, 1]);
  assert.ok(row.created_ns < mark.dispatch_ns && mark.dispatch_ns <= mark.observed_ns
    && mark.observed_ns <= mark.applied_ns && mark.applied_ns < row.deadline_ns);
  if (released) {
    assert.ok(mark.applied_ns <= row.final_ns && row.final_ns < row.deadline_ns);
    assert.deepEqual([row.round, row.source, row.mark, row.dispatch_ns, row.observed_ns, row.applied_ns,
      row.order_id, row.gross, row.fee],
      [1n, 1, MARK, mark.dispatch_ns, mark.observed_ns, mark.applied_ns, 129n, GROSS, TAKER]);
  } else {
    assert.deepEqual([row.round, row.source, row.mark, row.dispatch_ns, row.observed_ns, row.applied_ns,
      row.order_id, row.gross, row.fee, row.final_ns], [0n, 0, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
  }

  for (const who of [alice, bo]) {
    const maker = who === bo, head = await call(who, 'account_snapshot');
    const {now, ...wallet} = head.wallet.wallet;
    assert.ok(now > 0n && now < row.deadline_ns && wallet.member && !wallet.paused);
    const page = withoutClock(await call(who, 'stage_list', 0n, 32));
    assert.deepEqual([page.code, page.revision, page.next, page.rows],
      [0, head.revision, 0n, maker ? [] : [detail]]);
    const expected = maker
      ? [[released ? GROSS - MAKER : 0n, 0n], [0n, released ? 0n : LOT]]
      : [[closed ? 149_900_000n : released ? 48_799_000n : 47_798_000n, closed ? 0n : released ? REST : HOLD],
         [released ? LOT : 0n, 0n]];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      peers.map((_, i) => [...(expected[i] ?? [0n, 0n]), 0n]));
    const saved = await archive(call, who, head.revision, released);
    assert.ok(head.markets.slice(1).every(m => !m.orders.length && !m.fills.length));
    const {orders, fills} = head.markets[0];
    assert.deepEqual(fills.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]),
      released ? [[1n, maker ? ASK : KEY, Number(maker), maker, LOT,
        PRICE, GROSS, maker ? MAKER : TAKER, row.final_ns]] : []);
    if (maker) {
      assert.deepEqual(orders.map(o => [o.id, o.key, o.status, o.price, o.amount, o.held,
        o.remaining, o.filled, o.gross, o.fee]), [[128n, ASK, released ? 2 : 1,
        PRICE, LOT, released ? 0n : LOT, released ? 0n : LOT, released ? LOT : 0n,
        released ? GROSS : 0n, released ? MAKER : 0n]]);
    } else {
      checkOldOrders(released ? saved : orders);
      const [ticket] = await call(who, 'order_status', [KEY]);
      if (released) {
        assert.deepEqual(orders.map(o => [o.id, o.key, o.side, o.kind, o.status, o.amount, o.price,
          o.held, o.filled, o.remaining, o.gross, o.fee, o.created_ns, o.deadline_ns]),
          [[129n, KEY, 0, 0, closed ? 3 : 1, 2n * LOT, CAP, closed ? 0n : REST,
            LOT, LOT, GROSS, TAKER, row.final_ns, row.deadline_ns]]);
        assert.deepEqual(ticket.some.order, orders[0]);
        assert.deepEqual(detail.order.some, orders[0]);
      } else {
        assert.deepEqual([ticket, detail.order], [null, null]);
      }
    }
    accounts.push({...head, wallet: {...head.wallet, wallet}, page, saved});
  }
  const revision = accounts[0].revision;
  assert.equal(accounts[1].revision, revision);
  assert.equal((await call(cy, 'maker_state')).through, released ? 129n : 128n);
  const book = withoutClock(await call(cy, 'book', BTC));
  assert.deepEqual([book.orders, book.fills], [[], []]);
  assert.deepEqual(book.bids.map(b => [b.price, b.amount]), released && !closed ? [[CAP, LOT]] : []);
  assert.deepEqual(book.asks.map(a => [a.price, a.amount]), released ? [] : [[PRICE, LOT]]);
  const tape = withoutClock(await call(cy, 'market_data', BTC, 0n, 0n, 16, 60));
  assert.deepEqual([tape.code, tape.high_water, tape.volume_24h], [0, released ? 1n : 0n, released ? GROSS : 0n]);
  assert.deepEqual(tape.trades.map(f => [f.id, f.amount, f.price, f.at_ns]),
    released ? [[1n, LOT, PRICE, row.final_ns]] : []);

  for (const p of peers) {
    const total = totals[p.asset];
    const protocol = await call(alice, 'protocol_fees', p.asset);
    const split = released && p.asset === USD ? 75_000n : 0n;
    assert.deepEqual([protocol.code, protocol.vault, protocol.treasury, protocol.revision],
      [0, split, split, revision]);
    const claims = accounts.reduce((sum, account) => {
      const {free, held, locked} = account.wallet.wallet.assets[p.asset];
      return sum + free + held + locked;
    }, 0n);
    assert.equal(claims + protocol.vault + protocol.treasury, total);
    fees.push(protocol);
    // The test suspends outbound dispatch before publication. Read the
    // five independent ledgers directly, then audit after dispatch resumes.
    if (released) {
      const audit = await ctx.call(image, 'reserve_status', p.asset);
      assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.revision, audit.actual,
        audit.liabilities, audit.fees, audit.locked, audit.unresolved],
        [true, true, false, revision, total, total, p.asset === USD ? TAKER + MAKER : 0n, 0n, 0]);
      audits.push(audit);
    }
    const a = await p.balance(alice), b = await p.balance(bo), reserve = await p.reserve();
    const supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, total);
    assert.equal(supply, a + b + reserve);
    ledgers.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return {accounts, revision, row, book, tape, mark, sample, audits, ledgers, fees};
}

async function journal(call, revision) {
  // Probe-only read of both archive indexes, the extra promised closure,
  // and both 16-byte halves of the original journal tip.
  const r = await call(observer, 'stage_status', sentinel);
  assert.deepEqual([r.code, r.status, r.source, r.sequence, r.ordinal, r.order_id, r.amount, r.reserved],
    [200, 1, 1, revision, revision, 128n, 0n, 0n]);
  assert.ok(r.key > 0n && (r.gross !== 0n || r.fee !== 0n));
  return r;
}

async function retry(call, deadline) {
  assert.equal(await call(alice, ...request(deadline)), 0);
  assert.equal(await call(alice, ...request(deadline - 1n)), 10);
  assert.equal(await call(alice, ...request(deadline, 'stage_fok')), 10);
  assert.equal(await call(alice, 'order', BTC, KEY, 0, 2n * LOT, CAP, 0, deadline), 10);
}

async function setup(ctx) {
  const {baseline, canisterId, pic} = ctx, call = as(ctx, baseline);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [p, who, amount] of [[usd, alice, CASH], [btc, bo, LOT]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, key, amount, pull: false});
    assert.equal(await call(who, 'claim_push', p.asset, amount, key, block), 0);
  }
  const funded = await Promise.all(peers.map(p => p.blocks()));
  const reporters = Array.from({length: 9}, (_, i) => identity(20 + i));
  const roles = [ctx.sender, alice, bo, cy, ...reporters, observer, ...diagnostics.map((_, i) => driver(i))];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  assert.equal(await admin('configure_prices', EPOCH, reporters.map(p => p.toUint8Array())), 0);
  for (const p of peers) {
    const audit = await admin('reserve_status', p.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees],
      [true, true, totals[p.asset], totals[p.asset], 0n]);
  }
  let stop = await admin('set_dispatch_paused', true);
  for (let i = 0; i < 10 && stop.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    stop = await admin('set_dispatch_paused', true);
  }
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  // One late ask must move from slot 128 to slot 1 while retaining ID 128.
  // The 127 failed FOK outcomes must survive the same compaction intact.
  for (let i = 0; i < 127; i++) {
    assert.equal(await call(alice, 'order', BTC, BigInt(1000 + i), 0, LOT, CAP, 2, 0n), 0);
  }
  assert.equal(await call(bo, 'order', BTC, ASK, 1, LOT, PRICE, 0, 0n), 0);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  const deadline = BigInt(start + 15_000) * 1_000_000n;
  assert.equal(await call(alice, ...request(deadline)), 0);
  await pic.setTime(start + 1000);
  assert.equal(await admin('begin_prices', BTC, EPOCH, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await call(reporters[i], 'report_price', BTC, EPOCH, 1n, i, MARK), 0);
  }
  const before = await accounting(ctx, baseline, peers, 'waiting');
  assert.equal(before.row.deadline_ns, deadline);
  assert.deepEqual(before.ledgers.map(l => l.blocks), funded);
  await retry(call, deadline);
  assert.deepEqual(await accounting(ctx, baseline, peers, 'waiting'), before);
  return {peers, before, deadline};
}

export async function seed(ctx) {
  const state = await setup(ctx), call = as(ctx, ctx.baseline);
  const tip = await journal(call, state.before.revision);
  for (const [i, name] of diagnostics.entries()) {
    const tag = 'LOCAL_LIMIT_' + name;
    await assert.rejects(call(driver(i), 'settle_stages'), new RegExp(tag));
    assert.deepEqual(await journal(call, state.before.revision), tip, 'journal changed at ' + tag);
    assert.deepEqual(await accounting(ctx, ctx.baseline, state.peers, 'waiting'), state.before,
      'accounting changed at ' + tag);
  }
  const stop = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

async function recover(ctx, image, {peers, before, deadline}) {
  const call = as(ctx, image);
  // A resumed timer and an explicit keeper can both try. Exactly one
  // economic record must cover the fill, the hold and all archive changes.
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal(await call(driver(5), 'settle_stages'), 0);
  assert.equal((await ctx.call(image, 'set_dispatch_paused', false)).paused, false);
  const after = await accounting(ctx, image, peers, 'resting');
  assert.equal(after.revision, before.revision + 1n);
  assert.deepEqual(after.accounts[0].saved, before.accounts[0].markets[0].orders);
  assert.deepEqual(after.ledgers, before.ledgers);
  assert.deepEqual(after.mark, before.mark);
  assert.deepEqual(after.sample, before.sample);
  const r = after.row, h = before.row;
  assert.deepEqual({...r}, {...h, status: 18, final_ns: r.final_ns, order_id: 129n,
    source: 1, round: 1n, mark: MARK, dispatch_ns: before.mark.dispatch_ns,
    observed_ns: before.mark.observed_ns, applied_ns: before.mark.applied_ns, gross: GROSS, fee: TAKER});
  await retry(call, deadline);
  for (const i of diagnostics.keys()) assert.equal(await call(driver(i), 'settle_stages'), 0);
  assert.deepEqual(await accounting(ctx, image, peers, 'resting'), after);
  assert.equal(await call(alice, 'cancel_stage', KEY), 0);
  const closed = await accounting(ctx, image, peers, 'closed');
  assert.equal(closed.revision, after.revision + 1n);
  assert.deepEqual(closed.row, r);
  assert.deepEqual(closed.accounts[0].saved, after.accounts[0].saved);
  assert.deepEqual(closed.ledgers, before.ledgers);
  assert.deepEqual(closed.tape, after.tape);
  assert.equal(await call(alice, 'cancel', KEY), 0);
  assert.equal(await call(alice, 'cancel_stage', KEY), 0);
  await retry(call, deadline);
  assert.deepEqual(await accounting(ctx, image, peers, 'closed'), closed);
  const cash = a => a.accounts[0].wallet.wallet.assets[USD];
  const order = after.accounts[0].markets[0].orders[0];
  return {key: Number(r.key), reserved: Number(r.reserved), orderId: Number(r.order_id),
    retired: after.accounts[0].saved.length, gross: Number(r.gross), takerFee: Number(r.fee),
    makerFee: Number(after.audits[USD].fees - r.fee), improvement: Number(cash(after).free - cash(before).free),
    held: Number(cash(after).held), filled: Number(order.filled), remaining: Number(order.remaining),
    afterCancel: Number(cash(closed).free), fills: after.tape.trades.length,
    decisions: Number(after.revision - before.revision), cancellations: Number(closed.revision - after.revision),
    ledgers: peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx))));
}
