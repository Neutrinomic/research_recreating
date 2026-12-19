// Explicit price limits on the installed local exchange. All five ledgers
// remain running. Pause Reactor dispatch so release and expiry have named
// turns, then resume it for the ledger payment and reserve checks.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ETH = 2, ICP = 3, SOL = 4;
const BUY = 0, SELL = 1, LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const STALE = 22, HIGH = 24, LOW = 25, CROSS = 26;
const S = 1_000_000_000n, E8 = 100_000_000n;
const PAR = 100n * E8, TOP = 105n * E8, FLOOR = 95n * E8, CAP = TOP / 2n;
const owners = [alice, bo], reporters = Array.from({length: 9}, (_, i) => identity(40 + i));

// Inspect the whole PocketIC execution including three idle ticks. Each
// guarded update must complete in one execution with no outgoing call.
async function measured({pic, canisterId, baseline}, method, run) {
  const {client} = pic;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  await client.post('/update/start_instruction_profiling', {...target, max_executions: 8});
  let result;
  try {
    result = await run();
    await pic.tick(3);
  } finally {
    await client.post('/update/stop_memory_access_tracing', target);
  }
  const trace = await client.post('/read/get_memory_access_trace', target);
  assert.deepEqual([trace.truncated, Number(trace.dropped_executions), Number(trace.dropped_instructions),
    trace.dropped_instructions_incomplete, trace.executions.length], [false, 0, 0, false, 1], method);
  const [x] = trace.executions, p = x.instruction_profile;
  assert.deepEqual([x.function, x.module_hash, x.attempt.status, x.outcome],
    ['canister_update ' + method, baseline.wasmSha256, 'completed', 'reply']);
  assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
  assert.equal(p.ledger.unexplained_instructions, '0');
  assert.equal(p.ledger.reported_instructions, x.instructions);
  assert.ok(Number.isSafeInteger(Number(x.instructions)) && Number(x.instructions) > 0);
  for (const api of ['call_new', 'call_perform']) {
    assert.equal(Number(p.api_calls.find(c => c.api === api)?.calls ?? '0'), 0, method + ' ' + api);
  }
  await client.post('/update/clear_memory_access_trace', {...target,
    expected_server_generation: trace.server_generation, expected_trace_generation: trace.trace_generation,
    expected_last_sequence_number: x.sequence_number,
    expected_last_runtime_cost_sequence_number: trace.last_runtime_cost_sequence_number});
  return result;
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const roles = [sender, canisterId, ...owners, ...reporters];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0, cmd.join(' '));
  const revision = async () => (await call(alice, 'account_snapshot')).revision;
  const wallet = async who => (await call(who, 'wallet')).assets.map(a => [a.free, a.held, a.locked]);
  const balances = async () => [await revision(), await wallet(alice), await wallet(bo)];
  const mark = asset => call(alice, 'market_mark', asset);
  const quote = (asset, side, price, who = alice) => call(who, 'price_guard', asset, side, price);
  const ticket = async (who, key) => (await call(who, 'order_status', [key]))[0]?.some.order ?? null;
  const stage = key => call(alice, 'stage_status', key);
  const profiles = [];
  async function profile(who, ...cmd) {
    const result = await measured(ctx, cmd[0], () => call(who, ...cmd));
    profiles.push(cmd[0]);
    return result;
  }
  async function refuse(code, ...cmd) {
    const before = await balances();
    assert.equal(await call(alice, ...cmd), code, cmd.join(' '));
    assert.deepEqual(await balances(), before, cmd.join(' '));
  }
  const peers = await installLedgers(ctx), [usd, btc, eth, icp, sol] = peers;
  const deposits = peers.map(p => p === usd ? 1_000n * p.unit : 2n * p.unit);
  for (const p of peers) {
    await ok(sender, 'configure', p.asset, p.canisterId.toUint8Array());
    const key = 900n + BigInt(p.asset), amount = deposits[p.asset];
    for (const who of owners) {
      const block = await p.push(who, amount, key);
      await checkReceipt(p, block, {from: who, to: canisterId, amount, key, pull: false});
      await ok(who, 'claim_push', p.asset, amount, key, block);
    }
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await histories();
  await ok(sender, 'configure_prices', 1n, reporters.map(p => p.toUint8Array()));
  let pause = await call(sender, 'set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; ++i) {
    await pic.tick(2);
    pause = await call(sender, 'set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks, pause.pending_call_callbacks], [true, 0, 0n]);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  const time = sec => BigInt(start + sec * 1000) * 1_000_000n;
  async function at(sec) {
    await pic.setTime(start + sec * 1000);
    await pic.tick(1);
  }
  async function report(asset, round, price) {
    await ok(sender, 'begin_prices', asset, 1n, round);
    for (let slot = 0; slot < (price ? 5 : 8); slot++) {
      await ok(reporters[slot], 'report_price', asset, 1n, round, slot, price);
    }
    return mark(asset);
  }

  // Neither missing marks, stale marks, a different epoch nor a customer
  // identity can activate the conversion. Old orders keep their priority.
  await at(0);
  const enable = ['enable_test_price_guard', 1n];
  const legacy = ['order', BTC, 1n, SELL, btc.unit / 5n, PAR, LIMIT, 0n];
  await ok(bo, ...legacy);
  const original = await ticket(bo, 1n), base = await balances();
  assert.equal((await quote(BTC, BUY, PAR)).rule, 0);
  assert.equal(await call(sender, ...enable), STALE);
  assert.equal((await report(BTC, 1n, PAR)).published, 1n);
  await at(181);
  for (const [asset, price] of [[ETH, PAR / 2n], [ICP, PAR], [SOL, PAR / 10n]]) {
    const m = await report(asset, 1n, price);
    assert.deepEqual([m.published, m.source, m.price], [1n, 1, price]);
  }
  assert.equal(await call(sender, ...enable), STALE);
  await at(182);
  await ok(reporters[8], 'report_anchor', BTC, 1n, 1n, PAR, 8, 0n);
  const observed = (await mark(BTC)).anchor_ns;
  await at(183);
  const published = await report(BTC, 2n, 0n);
  assert.deepEqual([published.published, published.source, published.observed_ns, published.price],
    [2n, 2, observed, PAR]);
  assert.equal(await call(sender, 'enable_test_price_guard', 2n), STALE);
  assert.equal(await call(alice, ...enable), 1);
  assert.equal((await quote(BTC, BUY, PAR)).rule, 0);
  assert.deepEqual(await balances(), base);
  assert.equal(await profile(sender, ...enable), 0);
  await ok(sender, ...enable);
  await ok(bo, ...legacy);
  assert.deepEqual(await ticket(bo, 1n), original);
  assert.deepEqual(await balances(), [base[0] + 1n, ...base.slice(1)]);

  // All four forms of order reject a bid one tick past the crossing band.
  // At equality the former key is still unused. The partially filled ask,
  // even when owned by the caller, stays in the opposing price calculation.
  const buy = (key, kind, price) => ['order', BTC, key, BUY, btc.unit / 10n, price, kind, 0n];
  for (const kind of [LIMIT, IOC, FOK, POST]) {
    const key = BigInt(10 + kind);
    await refuse(CROSS, ...buy(key, kind, TOP + 1n));
    assert.equal(await ticket(alice, key), null);
  }
  for (const exact of [true, false]) {
    const terms = [11n * usd.unit, TOP + 1n, btc.unit / 10n, time(200)];
    assert.equal((await call(alice, 'direct_quote', BTC, BUY, exact, ...terms)).code, CROSS);
    await refuse(CROSS, 'direct_swap', BTC, BUY, exact, 12n, ...terms);
  }
  const accepted = buy(12n, FOK, TOP);
  assert.equal(await profile(alice, ...accepted), 0);
  assert.equal((await ticket(bo, 1n)).remaining, btc.unit / 10n);
  for (const [price, code] of [[E8 - 1n, LOW], [E8, 0], [TOP, 0], [TOP + 1n, CROSS],
    [100n * PAR + 1n, HIGH], [(1n << 128n) - 1n, HIGH]]) {
    const {now_ns, ...q} = await quote(BTC, BUY, price, bo);
    assert.ok(now_ns >= published.applied_ns);
    assert.deepEqual(q, {code, rule: 2, asset: BTC, side: BUY, price, epoch: 1n, round: 2n,
      mark: PAR, touch: PAR, observed_ns: observed, applied_ns: published.applied_ns, source: 2, conversion: 1});
  }
  await refuse(LOW, ...buy(13n, POST, E8 - 1n));
  await refuse(HIGH, ...buy(13n, POST, 100n * PAR + 1n));
  await ok(alice, ...buy(13n, POST, E8));

  // An accepted item affects later rows even within one synchronous batch.
  const item = (key, asset, side, amount, price, post_only = true) =>
    ({key, asset, side, amount, price, post_only, deadline_ns: 0n});
  const size = eth.unit / 10_000n;
  const batch = [item(2n, ICP, BUY, icp.unit, PAR),
    item(3n, ICP, SELL, icp.unit, FLOOR - 1n, false),
    item(4n, ETH, SELL, 2998n * size, PAR / 2n), item(5n, ETH, SELL, size, PAR * 50n + 1n),
    item(6n, SOL, SELL, sol.unit, PAR / 10n), item(7n, SOL, BUY, sol.unit, E8 / 10n - 1n)];
  const before = await revision();
  assert.deepEqual([...await profile(bo, 'maker_batch', batch)], [0, CROSS, 0, HIGH, 0, LOW]);
  assert.equal(await revision(), before + 3n);
  for (const key of [3n, 5n, 7n]) assert.equal(await ticket(bo, key), null);

  // A move after admission makes the original SOL cap ineligible for a
  // new order. The earlier stage still settles against its original limit.
  await at(184);
  const staged = ['stage_fok', 'stage_limit', 'stage_stall_fok', 'stage_stall_limit'];
  const parks = [];
  for (const [i, method] of staged.entries()) {
    const key = BigInt(20 + i), end = time(i < 2 ? 198 : 218);
    const park = price => [method, SOL, key, BUY, sol.unit / 10n, price, 1n, end];
    await refuse(CROSS, ...park(TOP / 10n + 1n));
    assert.equal((await stage(key)).code, 8);
    const cmd = park(TOP / 10n);
    assert.equal(await profile(alice, ...cmd), 0);
    parks.push(cmd);
    const r = await stage(key);
    assert.deepEqual([r.status, r.reserved, r.sequence], [[1, 17, 33, 49][i], 1_051_050n, BigInt(i + 1)]);
  }
  await at(188);
  for (const key of [21n, 22n, 23n]) await ok(alice, 'cancel_stage', key);
  const moved = 99n * E8 / 10n;
  assert.equal((await report(SOL, 2n, moved)).price, moved);
  assert.equal((await quote(SOL, BUY, TOP / 10n)).code, CROSS);
  await ok(alice, 'settle_stages');
  const released = await stage(20n);
  assert.deepEqual([released.status, released.round, released.mark, released.price, released.gross, released.fee],
    [2, 2n, moved, TOP / 10n, 1_000_000n, 1_000n]);
  await refuse(CROSS, 'stage_fok', SOL, 24n, BUY, sol.unit / 10n, TOP / 10n, 1n, time(200));

  // Both quote paths and both legs of a pair use the same test. Moving just
  // one tick outside either bound leaves both customer keys available.
  const end = time(300), lot = icp.unit / 10n;
  const directTerms = floor => [ICP, SELL, true, lot, floor, 9_990_000n, end];
  const direct = (floor, key = 30n) => ['direct_swap', ICP, SELL, true, key, ...directTerms(floor).slice(3)];
  const exact = (floor, cap) => ['cross_swap', ICP, ETH, 31n, 32n, lot, floor, 1000n * size, cap, end];
  const partialTerms = (floor, cap) => [ICP, ETH, 10_010_000n, floor, cap, 1998n * size, 1998n * size, end];
  const partial = (floor, cap) => ['partial_swap', ICP, ETH, 33n, 34n, ...partialTerms(floor, cap).slice(2)];
  const fresh = await balances();
  for (const [floor, cap, code] of [[FLOOR - 1n, CAP, CROSS], [FLOOR, CAP + 1n, CROSS],
    [E8 - 1n, CAP, LOW], [FLOOR, PAR * 50n + 1n, HIGH]]) {
    if (floor !== FLOOR) {
      assert.equal((await call(alice, 'direct_quote', ...directTerms(floor))).code, code);
      await refuse(code, ...direct(floor));
    }
    assert.equal((await call(alice, 'partial_quote', ...partialTerms(floor, cap))).code, code);
    await refuse(code, ...exact(floor, cap));
    await refuse(code, ...partial(floor, cap));
  }
  for (let key = 30n; key <= 34n; key++) assert.equal(await ticket(alice, key), null);
  assert.deepEqual(await balances(), fresh);
  function checkDirect(row) {
    assert.deepEqual([row.code, row.status, row.gross, row.fee, row.spent, row.received],
      [0, 2, 10_000_000n, 10_000n, lot, 9_990_000n]);
  }
  checkDirect(await call(alice, 'direct_quote', ...directTerms(FLOOR)));
  assert.equal(await profile(alice, ...direct(FLOOR)), 0);
  checkDirect(await call(alice, 'direct_status', 30n));
  assert.equal(await profile(alice, ...exact(FLOOR, CAP)), 0);
  for (const [key, gross] of [[31n, 10_000_000n], [32n, 5_000_000n]]) {
    const r = await ticket(alice, key);
    assert.deepEqual([r.status, r.gross, r.fee], [2, gross, gross / 1000n]);
  }
  // The full 10,010,000 ICP atoms and one fewer pay the same net amount.
  // Require the smaller sale, only the remaining ETH depth and no top-up.
  function checkPartial(row) {
    assert.deepEqual([row.code, row.status, row.sold, row.received, row.sale_gross,
      row.sale_fee, row.buy_gross, row.buy_fee, row.residual],
    [0, 2, 10_009_999n, 1998n * size, 10_009_999n, 10_009n, 9_990_000n, 9_990n, 0n]);
  }
  checkPartial(await call(alice, 'partial_quote', ...partialTerms(FLOOR, CAP)));
  assert.equal(await profile(alice, ...partial(FLOOR, CAP)), 0);
  checkPartial(await call(alice, 'partial_status', 33n));

  // Crossing is symmetric. A low bid meeting a discounted offer and a
  // high ask meeting an expensive bid both fail. One tick short of the
  // touch, the same customer can post a passive quote in the wide band.
  for (const [key, side, price] of [[35n, BUY, FLOOR / 2n - 1n], [36n, SELL, CAP + 1n]]) {
    const passive = price + (side === BUY ? -1n : 1n);
    await ok(bo, 'order', ETH, key, 1 - side, size, price, POST, 0n);
    assert.equal((await quote(ETH, side, price)).code, CROSS);
    await refuse(CROSS, 'order', ETH, key, side, size, price, LIMIT, 0n);
    assert.equal((await quote(ETH, side, passive)).code, 0);
    await ok(alice, 'order', ETH, key, side, size, passive, POST, 0n);
    await ok(alice, 'cancel', key);
    await ok(bo, 'cancel', key);
  }

  // The ETH ask is now exhausted. An opposite order timed out but not
  // swept must also be absent, for both hard deadlines and disconnects.
  await at(189);
  const high = CAP + 1n;
  const above = key => ['order', ETH, key, BUY, size, high, POST, 0n];
  for (const [key, lease, sec] of [[41n, false, 195], [42n, true, 201]]) {
    if (lease) await ok(alice, 'cancel_after', 0n, {some: 5});
    await ok(alice, 'order', ETH, key, SELL, size, high, LIMIT, lease ? 0n : time(sec));
    const crossing = await quote(ETH, BUY, high, bo);
    assert.deepEqual([crossing.touch, crossing.code], [high, CROSS]);
    const preview = () => call(bo, 'direct_quote', ETH, BUY, false, usd.unit, high, size, time(210));
    assert.equal((await preview()).code, CROSS);
    assert.equal(await call(bo, ...above(key)), CROSS);
    await at(sec);
    const lapsed = await quote(ETH, BUY, high, bo);
    assert.deepEqual([lapsed.touch, lapsed.code], [0n, 0]);
    const killed = await preview();
    assert.deepEqual([killed.code, killed.status, killed.reason], [0, 5, 1]);
    await ok(bo, ...above(key));
    assert.equal((await ticket(bo, key)).status, 1);
    await ok(bo, 'cancel', key);
  }
  // The disconnect also returned Alice's standing BTC bid.
  assert.equal((await ticket(alice, 13n)).held, 0n);
  // A fresh but unconfirmed 30% jump cannot change the approved mark or
  // refresh the accepted anchor. Measure age from observation, not close.
  const pending = await report(BTC, 3n, 130n * E8);
  assert.deepEqual([pending.pending, pending.published, pending.observed_ns], [130n * E8, 2n, observed]);
  const guard = await quote(BTC, BUY, TOP + 1n);
  assert.deepEqual([guard.code, guard.round, guard.mark, guard.touch], [CROSS, 2n, PAR, PAR]);
  // Only ICP is stale in this pair. Switching the direction must never
  // let the fresh BTC publication stand in for the second market.
  await at(361.5);
  assert.equal((await quote(BTC, BUY, TOP)).code, 0);
  assert.equal((await quote(ICP, BUY, TOP)).code, STALE);
  for (const [source, target] of [[BTC, ICP], [ICP, BTC]]) {
    const terms = [lot, FLOOR, TOP, 1n, 1n, time(400)];
    assert.equal((await call(alice, 'partial_quote', source, target, ...terms)).code, STALE);
    await refuse(STALE, 'partial_swap', source, target, 51n, 52n, ...terms);
    await refuse(STALE, 'cross_swap', source, target, 51n, 52n, lot, FLOOR, lot, TOP, time(400));
  }
  // Execute at exactly 180s. The next update is one replica tick later.
  await at(362);
  await ok(alice, ...buy(51n, POST, E8));
  const boundary = await ticket(alice, 51n);
  assert.equal(boundary.created_ns - observed, 180n * S);
  assert.equal((await quote(BTC, BUY, TOP)).code, 0);
  assert.equal(await call(alice, ...buy(52n, POST, E8)), STALE);
  const stale = await quote(BTC, BUY, TOP);
  assert.deepEqual([stale.code, stale.rule, stale.now_ns - observed], [STALE, 2, 180n * S + 1n]);
  assert.equal(await ticket(alice, 52n), null);
  await at(370);
  await refuse(STALE, 'stage_limit', BTC, 53n, BUY, lot, PAR, 1n, time(380));
  const staleDirect = directTerms(FLOOR);
  staleDirect[6] = time(400);
  assert.equal((await call(alice, 'direct_quote', ...staleDirect)).code, STALE);
  await refuse(STALE, 'direct_swap', ...staleDirect.slice(0, 3), 54n, ...staleDirect.slice(3));
  const stalePair = partialTerms(FLOOR, CAP);
  stalePair[7] = time(400);
  assert.equal((await call(alice, 'partial_quote', ...stalePair)).code, STALE);
  await refuse(STALE, 'partial_swap', ICP, ETH, 55n, 56n, ...stalePair.slice(2));
  assert.deepEqual([...await call(bo, 'maker_batch', [batch[0], batch[1]])], [0, STALE]);
  const saved = await balances();
  for (const cmd of [accepted, ...parks, direct(FLOOR), exact(FLOOR, CAP), partial(FLOOR, CAP)]) {
    await ok(alice, ...cmd);
  }
  await refuse(10, ...buy(12n, FOK, TOP - 1n));
  await refuse(10, ...direct(FLOOR + 1n));
  await refuse(10, ...exact(FLOOR, CAP - 1n));
  await refuse(10, ...partial(FLOOR, CAP - 1n));
  assert.deepEqual(await balances(), saved);
  await ok(alice, 'cancel', 51n);
  for (const key of [1n, 2n, 6n]) await ok(bo, 'cancel', key);

  // Reconstruct wallet changes from the seven expected fills and reconcile
  // each customer independently, including per-slice maker/taker rounding.
  const fills = [
    [12n, 1n, BTC, BUY, btc.unit / 10n, PAR],
    [20n, 6n, SOL, BUY, sol.unit / 10n, PAR / 10n],
    [30n, 2n, ICP, SELL, lot, PAR],
    [31n, 2n, ICP, SELL, lot, PAR],
    [32n, 4n, ETH, BUY, 1000n * size, PAR / 2n],
    [33n, 2n, ICP, SELL, 10_009_999n, PAR],
    [34n, 4n, ETH, BUY, 1998n * size, PAR / 2n],
  ];
  const claims = owners.map(() => [...deposits]);
  let fees = 0n;
  for (const [i, who] of owners.entries()) {
    const expected = fills.map(([take, make, asset, takerSide, amount, price], j) => {
      const gross = amount * price * usd.unit / (peers[asset].unit * E8);
      const fee = gross / (i ? 2000n : 1000n), side = i ? 1 - takerSide : takerSide;
      fees += fee;
      claims[i][asset] += side === BUY ? amount : -amount;
      claims[i][USD] += (side === BUY ? -gross : gross) - fee;
      return [BigInt(j + 1), i ? make : take, asset, side, Boolean(i), amount, price, gross, fee];
    });
    const tape = await call(who, 'my_fills', 0n, 32);
    assert.deepEqual(tape.map(({asset, fill: f}) =>
      [f.id, f.key, asset, f.side, f.maker, f.amount, f.price, f.gross, f.fee]), expected);
    assert.deepEqual(await wallet(who), claims[i].map(n => [n, 0n, 0n]));
  }
  assert.equal(fees, 83_998n);
  assert.deepEqual(await histories(), initial);

  // Repay all of Alice's free quote including the ledger fee. Retrying
  // after settlement must leave exactly one new block and no residual lock.
  assert.equal((await call(sender, 'set_dispatch_paused', false)).paused, false);
  const payout = 60n, debit = claims[0][USD], amount = debit - usd.fee;
  await ok(alice, 'prepare_withdraw', USD, amount, payout, time(600));
  const lock = await call(alice, 'transfer_status', payout);
  assert.deepEqual((await wallet(alice))[USD], [0n, 0n, debit]);
  await ok(alice, 'execute_transfer', payout);
  const block = BigInt(initial[USD].length);
  let paid;
  for (let i = 0; i < 50; i++) {
    await pic.tick(2);
    paid = await call(alice, 'transfer_status', payout);
    if (paid.status === 4) break;
    assert.equal(paid.status, 2);
  }
  assert.deepEqual({...paid}, {...lock, status: 4, attempts: 1, block});
  await ok(alice, 'execute_transfer', payout);
  await pic.tick(8);
  await checkReceipt(usd, block, {from: canisterId, to: alice, amount, key: payout, created: lock.created});
  assert.deepEqual((await wallet(alice))[USD], [0n, 0n, 0n]);
  const final = await histories();
  assert.equal(final[USD].length, initial[USD].length + 1);
  final[USD].pop();
  assert.deepEqual(final, initial);
  for (const p of peers) {
    const deposited = deposits[p.asset], total = 2n * deposited - (p === usd ? debit : 0n);
    const external = p.initial - deposited - p.fee;
    assert.equal(await p.balance(alice), external + (p === usd ? amount : 0n));
    assert.equal(await p.balance(bo), external);
    assert.equal(await p.reserve(), total);
    assert.equal(await p.actor.icrc1_total_supply(), total + 2n * external + (p === usd ? amount : 0n));
    const r = await call(sender, 'reserve_status', p.asset);
    assert.deepEqual([r.valid, r.exact, r.actual, r.liabilities, r.floor, r.fees, r.locked, r.unresolved],
      [true, true, total, total, total, p === usd ? fees : 0n, 0n, 0]);
  }
  const summary = {rule: 2, activationSources: [1, 2], profiles, outboundCalls: 0,
    staleAfterNs: String(180n * S + 1n), fills: fills.length, feeAtoms: String(fees),
    withdrawalAtoms: String(amount), payoutBlocks: 1, ledgers: peers.length};
  console.log(JSON.stringify(summary));
  return summary;
}
