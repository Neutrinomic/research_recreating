// T-03. Trap at ten sites in the disposable baseline. The trade has
// sufficient depth to fill the FOK, but a stalled FOK must never trade.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const summary = 'Traps at two timer and eight ingress sites preserved the held funds, pending queue, ask and '
  + 'Rechain tip. One FOK refund and one repriced limit committed. Cancellation by ID '
  + 'returned the remainder once. All five ledgers matched.';
const USD = 0, BTC = 1, EPOCH = 1n, FOK = 40n, LIMIT = 41n, ASK = 11n;
const CASH = 250_000_000n, LOT = 100_000_000n, CAP = 12n * LOT, MARK = 10n * LOT;
const EFFECTIVE = 1_020_000_000n, PRICE = 1_015_000_000n, GROSS = 10_150_000n;
const REFUND = 12_012_000n, RESERVE = 24_024_000n, REST = 10_210_200n;
const TAKER = 10_150n, MAKER = 5_075n, STALL = 15_000_000_000n;
const totals = [CASH, LOT, 0n, 0n, 0n];
const sites = ['DRAFT', 'BOOK', 'LISTENER', 'REPLY'];
const drivers = sites.map((_, i) => identity(80 + i));
const observer = identity(86), sentinel = 2n ** 64n - 1n;
const as = (ctx, image) => (who, ...cmd) => ctx.callAs(who, image, ...cmd);
const terms = (key, end) => [BTC, key, 0, key === FOK ? LOT : 2n * LOT, CAP, EPOCH, end];
const method = key => key === FOK ? 'stage_stall_fok' : 'stage_stall_limit';

// Check each receipt, order, hold and fee against the expected phase. Also
// return all reads for byte-for-byte comparisons across interruptions, with
// only the moving query clock stripped out.
function noClock({now_ns, ...fields}) {
  assert.ok(now_ns > 0n);
  return fields;
}

async function snapshot(ctx, image, peers, phase) {
  const call = as(ctx, image);
  const killed = phase !== 'waiting', paid = phase === 'matched' || phase === 'closed';
  const closed = phase === 'closed';
  const [first, second] = await Promise.all([FOK, LIMIT].map(key => call(alice, 'stage_detail', key)));
  const fok = first.receipt, limit = second.receipt;
  const mark = noClock(await call(cy, 'market_mark', BTC));
  assert.deepEqual([mark.epoch, mark.published, mark.source, mark.price, mark.active], [EPOCH, 1n, 1, MARK, []]);
  assert.ok(mark.dispatch_ns <= mark.observed_ns && mark.observed_ns <= mark.applied_ns
    && mark.applied_ns < fok.created_ns && fok.created_ns <= limit.created_ns);
  assert.equal(fok.deadline_ns, limit.deadline_ns);
  assert.equal(first.order, null);
  for (const [i, r] of [fok, limit].entries()) {
    const key = i ? LIMIT : FOK, n = BigInt(i + 1);
    assert.deepEqual(await call(alice, 'stage_status', key), r);
    assert.deepEqual([r.key, r.code, r.asset, r.side, r.epoch, r.ordinal, r.sequence, r.amount, r.price, r.reserved],
      [key, 0, BTC, 0, EPOCH, n, n, n * LOT, CAP, i ? RESERVE : REFUND]);
    if (i ? paid : killed) assert.ok(r.created_ns + STALL <= r.final_ns && r.final_ns < r.deadline_ns);
    else assert.equal(r.final_ns, 0n);
    assert.deepEqual([r.status, r.source, r.mark, r.round, r.dispatch_ns, r.observed_ns, r.applied_ns,
      r.order_id, r.gross, r.fee], i && paid
      ? [50, 3, MARK, 1n, mark.dispatch_ns, mark.observed_ns, mark.applied_ns, 2n, GROSS, TAKER]
      : [i ? 49 : killed ? 35 : 33, !i && killed ? 5 : 0, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
  }
  const accounts = [], fees = [], ledgers = [];
  const held = paid ? closed ? 0n : REST : RESERVE + (killed ? 0n : REFUND);
  const free = CASH - held - (paid ? GROSS + TAKER : 0n);
  for (const owner of [alice, bo]) {
    const maker = owner === bo;
    const head = await call(owner, 'account_snapshot');
    const {now, ...wallet} = head.wallet.wallet;
    assert.ok(now >= limit.created_ns + STALL && now < limit.deadline_ns && wallet.member && !wallet.paused);
    const page = noClock(await call(owner, 'stage_list', 0n, 32));
    assert.deepEqual([page.code, page.next, page.revision, page.rows],
      [0, 0n, head.revision, maker ? [] : [second, first]]);
    const claims = maker ? [[paid ? GROSS - MAKER : 0n, 0n], [0n, paid ? 0n : LOT]]
      : [[free, held], [paid ? LOT : 0n, 0n]];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      peers.map((_, i) => [...(claims[i] ?? [0n, 0n]), 0n]));
    assert.ok(head.markets.slice(1).every(m => !m.orders.length && !m.fills.length));
    const {orders, fills} = head.markets[0];
    assert.deepEqual(fills.map(f => [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns]),
      paid ? [[1n, maker ? ASK : LIMIT, Number(maker), maker, LOT,
        PRICE, GROSS, maker ? MAKER : TAKER, limit.final_ns]] : []);
    if (maker) {
      assert.deepEqual(orders.map(o => [o.id, o.key, o.status, o.price, o.amount, o.held, o.remaining, o.filled]),
        [[1n, ASK, paid ? 2 : 1, PRICE, LOT, paid ? 0n : LOT, paid ? 0n : LOT, paid ? LOT : 0n]]);
    } else {
      const [killedTicket, ticket] = await call(owner, 'order_status', [FOK, LIMIT]);
      assert.equal(killedTicket, null);
      if (paid) {
        assert.deepEqual(orders.map(o => [o.id, o.key, o.side, o.kind, o.status, o.amount, o.price,
          o.held, o.filled, o.remaining, o.gross, o.fee, o.created_ns, o.deadline_ns]),
          [[2n, LIMIT, 0, 0, closed ? 3 : 1, 2n * LOT, EFFECTIVE, held,
            LOT, LOT, GROSS, TAKER, limit.final_ns, limit.deadline_ns]]);
        assert.deepEqual(ticket.some.order, orders[0]);
        assert.deepEqual(second.order.some, orders[0]);
      } else assert.deepEqual([orders, ticket, second.order], [[], null, null]);
    }
    accounts.push({...head, wallet: {...head.wallet, wallet}, page});
  }
  const revision = accounts[0].revision;
  assert.equal(accounts[1].revision, revision);
  const book = noClock(await call(cy, 'book', BTC));
  assert.deepEqual(book.bids.map(b => [b.price, b.amount]), paid && !closed ? [[EFFECTIVE, LOT]] : []);
  assert.deepEqual(book.asks.map(a => [a.price, a.amount]), paid ? [] : [[PRICE, LOT]]);
  const tape = noClock(await call(cy, 'market_data', BTC, 0n, 0n, 16, 60));
  assert.deepEqual(tape.trades.map(f => [f.id, f.amount, f.price, f.at_ns]),
    paid ? [[1n, LOT, PRICE, limit.final_ns]] : []);
  for (const p of peers) {
    const total = totals[p.asset], collected = paid && p.asset === USD ? TAKER + MAKER : 0n;
    const protocol = await call(alice, 'protocol_fees', p.asset);
    assert.deepEqual([protocol.code, protocol.vault, protocol.treasury, protocol.revision],
      [0, collected / 2n, collected - collected / 2n, revision]);
    fees.push(protocol);
    const sum = accounts.reduce((n, account) => {
      const a = account.wallet.wallet.assets[p.asset];
      return n + a.free + a.held + a.locked;
    }, collected);
    assert.equal(sum, total);
    if (paid) {
      const audit = await ctx.call(image, 'reserve_status', p.asset);
      assert.deepEqual([audit.valid, audit.exact, audit.frozen, audit.revision, audit.actual,
        audit.liabilities, audit.fees, audit.locked, audit.unresolved],
        [true, true, false, revision, total, total, collected, 0n, 0]);
    }
    const a = await p.balance(alice), b = await p.balance(bo), reserve = await p.reserve();
    const supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, total);
    assert.equal(supply, a + b + reserve);
    ledgers.push({a, b, reserve, supply, blocks: await p.blocks()});
  }
  return {accounts, revision, fok, limit, mark, book, tape, fees, ledgers, held, free};
}

async function pause(ctx) {
  for (let i = 0; i < 12; ++i) {
    const state = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
    assert.equal(state.paused, true);
    if (!state.pending_timer_callbacks && !state.pending_call_callbacks) return;
    await ctx.pic.tick(2);
  }
  assert.fail('dispatch did not drain');
}

// The timer has no ingress reply. Read its named trap from PocketIC's IC
// management canister as the local controller. Waiting alone proves nothing.
async function logs({pic, sender, canisterId}) {
  const reply = await pic.queryCall({
    canisterId: Principal.managementCanister(), sender, method: 'fetch_canister_logs',
    targetSubnetId: await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const row = IDL.Record({idx: IDL.Nat64, timestamp_nanos: IDL.Nat64, content: IDL.Vec(IDL.Nat8)});
  const [result] = IDL.decode([IDL.Record({canister_log_records: IDL.Vec(row)})], reply);
  return result.canister_log_records.map(r => ({index: r.idx, at: r.timestamp_nanos,
    text: Buffer.from(r.content).toString('utf8')}));
}

async function interrupt(ctx, peers, phase, before) {
  const call = as(ctx, ctx.baseline);
  const fok = phase === 'waiting';
  const prefix = 'LOCAL_STALL_' + (fok ? 'FOK_' : 'LIMIT_');
  const receipt = fok ? before.fok : before.limit;
  const journal = () => call(observer, 'stage_status', sentinel);
  const tip = await journal();
  assert.deepEqual([tip.code, tip.status, tip.source, tip.order_id, tip.amount, tip.sequence, tip.ordinal],
    [200, fok ? 2 : 1, 1, 1n, receipt.key, before.revision, before.revision]);
  assert.ok(tip.key > 0n && (tip.gross !== 0n || tip.fee !== 0n));
  async function unchanged(tag) {
    assert.deepEqual(await journal(), tip, 'journal changed at ' + tag);
    assert.deepEqual(await snapshot(ctx, ctx.baseline, peers, phase), before, 'accounting changed at ' + tag);
  }
  for (const [i, site] of sites.entries()) {
    const tag = prefix + site;
    await assert.rejects(call(drivers[i], 'settle_stages'), new RegExp(tag));
    await unchanged(tag);
  }
  const last = (await logs(ctx)).at(-1)?.index ?? -1n;
  assert.equal((await ctx.call(ctx.baseline, 'set_dispatch_paused', false)).paused, false);
  await ctx.pic.tick(12);
  await pause(ctx);
  const tag = prefix + 'TIMER';
  const seen = (await logs(ctx)).filter(r => r.index > last && r.text.includes('[TRAP]'));
  // The due deadline and the immediate resume wake can both be delivered.
  // Every observed trap must be the same site, within the authorized window.
  assert.ok(seen.length === 1 || seen.length === 2, 'missing timer trap or repeated retry loop at ' + tag);
  assert.equal(new Set(seen.map(r => r.index)).size, seen.length);
  for (const r of seen) {
    assert.equal(r.text, '[TRAP]: ' + tag);
    assert.ok(receipt.created_ns + STALL <= r.at && r.at < receipt.deadline_ns);
  }
  await unchanged(tag);
}

async function replay(call, deadline) {
  for (const key of [FOK, LIMIT]) {
    const args = terms(key, deadline);
    assert.equal(await call(alice, method(key), ...args), 0);
    assert.equal(await call(alice, method(key).replace('_stall', ''), ...args), 10);
    assert.equal(await call(alice, method(key), ...terms(key, deadline - 1n)), 10);
  }
}

async function setup(ctx, trap) {
  const {baseline, canisterId, pic} = ctx, call = as(ctx, baseline);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  const reporters = Array.from({length: 9}, (_, i) => identity(20 + i));
  const roles = [ctx.sender, canisterId, alice, bo, cy, ...reporters, observer, ...drivers];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const [p, who, amount] of [[usd, alice, CASH], [btc, bo, LOT]]) {
    const key = 900n + BigInt(p.asset), block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, key, amount, pull: false});
    assert.equal(await call(who, 'claim_push', p.asset, amount, key, block), 0);
  }
  const funded = await Promise.all(peers.map(p => p.blocks()));
  await pause(ctx);
  assert.equal(await admin('configure_prices', EPOCH, reporters.map(p => p.toUint8Array())), 0);
  assert.equal(await admin('begin_prices', BTC, EPOCH, 1n), 0);
  for (let i = 0; i < 5; i++) {
    assert.equal(await call(reporters[i], 'report_price', BTC, EPOCH, 1n, i, MARK), 0);
  }
  assert.equal(await call(bo, 'order', BTC, ASK, 1, LOT, PRICE, 0, 0n), 0);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  await pic.setTime(start);
  const deadline = BigInt(start + 45_000) * 1_000_000n;
  for (const key of [FOK, LIMIT]) {
    assert.equal(await call(alice, method(key), ...terms(key, deadline)), 0);
  }
  await pic.setTime(start + 16_000);
  await pic.tick(1);
  const before = await snapshot(ctx, baseline, peers, 'waiting');
  assert.deepEqual(before.ledgers.map(l => l.blocks), funded);
  await replay(call, deadline);
  assert.deepEqual(await snapshot(ctx, baseline, peers, 'waiting'), before);
  if (trap) await interrupt(ctx, peers, 'waiting', before);
  assert.equal(await call(cy, 'settle_stages'), 0);
  const killed = await snapshot(ctx, baseline, peers, 'killed');
  assert.equal(killed.revision, before.revision + 1n);
  assert.deepEqual({...killed.fok}, {...before.fok, status: 35, source: 5, final_ns: killed.fok.final_ns});
  assert.deepEqual(killed.limit, before.limit);
  assert.deepEqual(killed.ledgers, before.ledgers);
  if (trap) await interrupt(ctx, peers, 'killed', killed);
  return {peers, before, killed, deadline};
}

export async function seed(ctx) {
  return setup(ctx, true);
}

async function recover(ctx, image, {peers, before, killed, deadline}) {
  const call = as(ctx, image);
  assert.equal((await call(observer, 'stage_status', sentinel)).code, 8);
  assert.equal(await call(cy, 'settle_stages'), 0);
  assert.equal((await ctx.call(image, 'set_dispatch_paused', false)).paused, false);
  const paid = await snapshot(ctx, image, peers, 'matched');
  assert.equal(paid.revision, killed.revision + 1n);
  assert.deepEqual(paid.fok, killed.fok);
  assert.deepEqual({...paid.limit}, {...killed.limit, status: 50, source: 3, final_ns: paid.limit.final_ns,
    order_id: 2n, round: 1n, mark: MARK, dispatch_ns: before.mark.dispatch_ns,
    observed_ns: before.mark.observed_ns, applied_ns: before.mark.applied_ns, gross: GROSS, fee: TAKER});
  assert.deepEqual(paid.mark, before.mark);
  assert.deepEqual(paid.ledgers, before.ledgers);
  await replay(call, deadline);
  for (const driver of drivers) assert.equal(await call(driver, 'settle_stages'), 0);
  assert.deepEqual(await snapshot(ctx, image, peers, 'matched'), paid);
  assert.equal(await call(alice, 'cancel_released', paid.limit.order_id), 0);
  const closed = await snapshot(ctx, image, peers, 'closed');
  assert.equal(closed.revision, paid.revision + 1n);
  assert.deepEqual(closed.fok, killed.fok);
  assert.deepEqual(closed.limit, paid.limit);
  assert.deepEqual(closed.ledgers, before.ledgers);
  assert.deepEqual(closed.tape, paid.tape);
  assert.equal(closed.free - paid.free, paid.held);
  assert.equal(await call(alice, 'cancel_released', paid.limit.order_id), 0);
  assert.equal(await call(alice, 'cancel_stage', LIMIT), 0);
  await replay(call, deadline);
  assert.deepEqual(await snapshot(ctx, image, peers, 'closed'), closed);
  return {fokKey: Number(killed.fok.key), key: Number(paid.limit.key), refunded: Number(killed.free - before.free),
    reserved: Number(paid.limit.reserved), submitted: Number(paid.limit.price),
    effective: Number(paid.accounts[0].markets[0].orders[0].price), orderId: Number(paid.limit.order_id),
    gross: Number(paid.limit.gross), takerFee: Number(paid.limit.fee),
    makerFee: Number(paid.accounts[1].markets[0].fills[0].fee), improvement: Number(paid.free - killed.free),
    held: Number(paid.held), afterCancel: Number(closed.free), fills: paid.tape.trades.length,
    decisions: Number(paid.revision - before.revision), cancellations: Number(closed.revision - paid.revision),
    ledgers: peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  console.log(JSON.stringify(await recover(ctx, ctx.current, ctx.state)));
  return summary;
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx, false))));
}
