// Run only against the scratch trap image followed by its clean KEEP, or
// through the control export against the frozen marks image in PocketIC.
import assert from 'node:assert/strict';
import {alice, bo, cy, identity} from '../exchange/test/ledgers.mjs';
import {args, prepare} from './route-trap.mjs';
export {args};

const BTC = 1, ICP = 3, SOL = 4, P = 100_000_000n, SECOND = 1_000_000_000n;
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const slots = reporters.map(p => p.toUint8Array()), rotated = [...slots].reverse();
const markets = [BTC, 2, ICP, SOL];
const held = 20_020_000n, locked = 1_000_000_000n;
const delay = async (pic, ms) => {
  await pic.advanceTime(ms);
  await pic.tick(8);
};

function client(ctx, image) {
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const mark = async k => {
    const {now_ns, active, ...m} = await as(cy, 'market_mark', k);
    assert.ok(now_ns > 0n && m.code === 0);
    return {...m, active: [...active]};
  };
  const sample = (k, id, epoch = 1n) => as(cy, 'price_sample', k, epoch, id);
  const inspect = async () => ({
    marks: await Promise.all(markets.map(mark)),
    first: await sample(BTC, 1n), primary: await sample(BTC, 2n), fallback: await sample(ICP, 1n),
  });
  const report = (k, id, i, price) => as(reporters[i], 'report_price', k, 1n, id, i, price);
  return {as, admin, mark, sample, inspect, report,
    quorum: () => report(BTC, 2n, 4, 101n * P),
    finish: () => as(cy, 'finish_prices', ICP, 1n, 1n),
    rotate: () => admin('configure_prices', 2n, rotated),
  };
}

// A resting bid, two other orders and the full payout lock must remain
// intact. Compare both owners' projections and every ledger independently.
async function custody(f, s) {
  const accounts = [];
  for (const who of [alice, bo]) {
    const row = await f.as(who, 'account_snapshot');
    const {now, ...wallet} = row.wallet.wallet;
    assert.ok(now > 0n);
    accounts.push({...row, wallet: {...row.wallet, wallet}});
  }
  assert.equal(accounts[0].revision, accounts[1].revision);
  const a = accounts[0].wallet.wallet.assets;
  assert.deepEqual([a[0].held, a[SOL].locked, a[SOL].free], [held, locked, locked]);
  const pending = await f.as(alice, 'transfer_status', 901n);
  assert.deepEqual([pending.status, pending.attempts, pending.amount + pending.fee], [1, 0, locked]);
  for (const l of s.peers) {
    const total = s.before.reserves[l.asset].actual;
    assert.equal(await l.reserve(), total);
    assert.equal(await l.actor.icrc1_total_supply(), total + await l.balance(alice) + await l.balance(bo));
    assert.deepEqual(await l.blocks(), s.before.blocks[l.asset]);
  }
  return {accounts, pending};
}

async function setup(ctx) {
  const s = await prepare(ctx), f = client(ctx, ctx.baseline);
  assert.equal(await f.as(alice, 'prepare_withdraw', SOL, locked - s.peers[SOL].fee, 901n, s.deadline), 0);
  s.custody = await custody(f, s);
  assert.equal(await f.admin('configure_prices', 1n, slots), 0);
  assert.equal(await f.as(reporters[8], 'report_anchor', ICP, 1n, 1n, 9950n, 2, 0n), 0);
  assert.equal(await f.admin('begin_prices', ICP, 1n, 1n), 0);
  assert.equal(await f.report(ICP, 1n, 0, 0n), 0);
  assert.equal(await f.admin('begin_prices', BTC, 1n, 1n), 0);
  for (let i = 0; i < 5; i++) assert.equal(await f.report(BTC, 1n, i, 100n * P), 0);

  // The missing vote is due later than the ICP timeout. KEEP can then
  // recover both in the same instance without expiring the BTC round.
  await delay(ctx.pic, 5_000);
  assert.equal(await f.admin('begin_prices', BTC, 1n, 2n), 0);
  for (let i = 0; i < 4; i++) assert.equal(await f.report(BTC, 2n, i, 101n * P), 0);
  await ctx.pic.tick(8);
  const stop = await f.admin('set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  s.beforePrice = await f.inspect();
  const {marks, first, primary, fallback} = s.beforePrice;
  const btc = marks[BTC - 1], icp = marks[ICP - 1];
  assert.deepEqual([btc.active, btc.published, btc.accepted, btc.price, first.reason, first.decision_mask],
    [[2n], 1n, 1n, 100n * P, 1, 31]);
  assert.deepEqual([primary.mask, primary.reason, primary.arrivals[4], primary.closed_ns, primary.decision_mask],
    [15, 0, 0n, 0n, 0]);
  assert.deepEqual([icp.active, icp.price, icp.anchor, icp.fallbacks, fallback.mask, fallback.closed_ns],
    [[1n], 0n, 9_950_000_000n, 0n, 1, 0n]);
  assert.ok(fallback.arrivals[0] > 0n && fallback.prices[0] === 0n);
  assert.deepEqual(await custody(f, s), s.custody);
  assert.equal(await f.finish(), 12);
  await delay(ctx.pic, 4_000);
  // Pause only SDK scheduling so finish_prices must drive the timeout.
  assert.deepEqual(await f.inspect(), s.beforePrice);
  return s;
}

export async function seed(ctx) {
  const s = await setup(ctx), f = client(ctx, ctx.baseline);
  for (const [command, diagnostic] of [
    [f.quorum, /LOCAL_PRICE_QUORUM/],
    [f.finish, /LOCAL_PRICE_TIMEOUT/],
    [f.rotate, /LOCAL_PRICE_ROTATION/],
  ]) {
    await assert.rejects(command(), diagnostic);
    assert.deepEqual(await f.inspect(), s.beforePrice, 'price state changed at ' + diagnostic);
    assert.deepEqual(await custody(f, s), s.custody, 'custody changed at ' + diagnostic);
  }
  return s;
}

async function recover(ctx, image, s) {
  const f = client(ctx, image), before = s.beforePrice;
  // KEEP automatically resumes Reactor. A due timeout may win the race
  // against the retry. Only that one ICP decision may precede the retry.
  const resumed = await f.inspect();
  assert.deepEqual(resumed.primary, before.primary);
  assert.deepEqual(resumed.first, before.first);
  for (const k of markets.filter(k => k !== ICP)) assert.deepEqual(resumed.marks[k - 1], before.marks[k - 1]);
  if (!resumed.fallback.closed_ns) assert.deepEqual(resumed, before);
  assert.equal(await f.quorum(), 0);
  assert.equal(await f.finish(), 0);
  const settled = await f.inspect(), {marks, first, primary, fallback} = settled;
  const btc = marks[BTC - 1], icp = marks[ICP - 1];
  assert.deepEqual(first, before.first);
  assert.deepEqual([btc.epoch, btc.active, btc.published, btc.price, btc.source, btc.accepted, btc.fallbacks],
    [1n, [], 2n, 101n * P, 1, 2n, 0n]);
  assert.deepEqual([primary.reason, primary.outcome, primary.mask, primary.decision_mask, primary.prices[4],
    primary.observed_ns, primary.closed_ns], [1, 1, 31, 31, 101n * P, before.primary.arrivals[0], btc.applied_ns]);
  assert.deepEqual(primary.arrivals.slice(0, 4), before.primary.arrivals.slice(0, 4));
  assert.equal(primary.arrivals[4], primary.closed_ns);
  assert.deepEqual([icp.epoch, icp.active, icp.published, icp.source, icp.accepted, icp.fallbacks, icp.price,
    icp.observed_ns, icp.applied_ns], [1n, [], 1n, 2, 1n, 1n, before.marks[ICP - 1].anchor,
    before.marks[ICP - 1].anchor_ns, fallback.closed_ns]);
  assert.deepEqual([fallback.reason, fallback.outcome, fallback.mask, fallback.decision_mask, fallback.candidate],
    [3, 2, 1, 1, icp.price]);
  assert.ok(fallback.closed_ns >= fallback.dispatch_ns + 8n * SECOND &&
    fallback.closed_ns < fallback.dispatch_ns + 16n * SECOND);
  if (resumed.fallback.closed_ns) {
    assert.deepEqual(fallback, resumed.fallback);
    assert.deepEqual(icp, resumed.marks[ICP - 1]);
  }
  assert.equal(await f.quorum(), 0);
  assert.equal(await f.report(BTC, 2n, 4, 102n * P), 10);
  assert.equal(await f.finish(), 0);
  assert.deepEqual(await f.inspect(), settled);
  assert.deepEqual(await custody(f, s), s.custody);

  assert.equal(await f.rotate(), 0);
  const reset = await f.inspect();
  for (const m of reset.marks) {
    assert.deepEqual([m.epoch, m.active, m.latest, m.published, m.price, m.pending, m.anchor, m.sequence, m.accepted, m.fallbacks],
      [2n, [], 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
    assert.deepEqual(m.publishers.map(p => [...p]), rotated.map(p => [...p]));
  }
  assert.deepEqual([reset.first.code, reset.primary.code, reset.fallback.code], [10, 10, 10]);
  assert.equal(await f.admin('begin_prices', BTC, 2n, 1n), 0);
  const fresh = await f.inspect(), sample = await f.sample(BTC, 1n, 2n);
  assert.deepEqual([sample.code, sample.mask, fresh.marks[0].active], [0, 0, [1n]]);
  // Replay after new work. A second reset would erase this open round.
  assert.equal(await f.rotate(), 0);
  assert.equal(await f.admin('configure_prices', 2n, slots), 10);
  assert.equal(await f.report(BTC, 1n, 0, 100n * P), 10);
  assert.equal(await f.as(reporters[0], 'report_price', BTC, 2n, 1n, 0, 100n * P), 1);
  assert.deepEqual(await f.sample(BTC, 1n, 2n), sample);
  assert.deepEqual(await f.inspect(), fresh);
  assert.equal(await f.as(reporters[8], 'report_price', BTC, 2n, 1n, 0, 100n * P), 0);
  assert.equal((await f.sample(BTC, 1n, 2n)).mask, 1);
  assert.deepEqual(await custody(f, s), s.custody);
  return {primaryAccepts: Number(btc.accepted), decisionMask: primary.decision_mask, fallbacks: Number(icp.fallbacks),
    epoch: Number(reset.marks[0].epoch), replacementMask: 1, held: Number(held), locked: Number(locked), ledgers: s.peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  const observed = await recover(ctx, ctx.current, ctx.state);
  console.log(JSON.stringify(observed));
  return 'Three named price traps rolled back a quorum, a timeout and an epoch change. After KEEP one new primary, one fallback and one rotation committed. Five ledger histories and both customer accounts stayed unchanged.';
}

export async function control(ctx) {
  console.log(JSON.stringify(await recover(ctx, ctx.baseline, await setup(ctx))));
}
