// D-06. Measure a lost refusal and the entire per-owner closure allowance
// on a full book. A closed key must never become a bid when a slot opens.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const price = 1_000_000_000n, lot = 100_000_000n, hold = 10_010_000n;
const cash = 2_000_000_000n, lock = 1_000_000n;
const first = 135n, last = (1n << 64n) - 1n, spare = 127n;
const keys = [first, ...Array.from({length: 126}, (_, i) => BigInt(i + 1)), last];
const terms = (key, p = price) => [1, key, 0, lot, p, 0, 0n];
const close = 'close_unused_order', lookup = 'order_recovery';

function number(value) {
  const n = Number(value);
  assert.ok(Number.isSafeInteger(n) && n >= 0);
  return n;
}

function pages(ranges) {
  return ranges.reduce((sum, [a, b]) => {
    assert.ok(number(b) >= number(a));
    return sum + number(b) - number(a);
  }, 0);
}

function execution(x, wasm) {
  const p = x.instruction_profile;
  assert.equal(x.module_hash, wasm);
  assert.equal(x.attempt.status, 'completed');
  assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
  assert.equal(p.ledger.unexplained_instructions, '0');
  assert.equal(p.ledger.reported_instructions, x.instructions);
  const api = name => p.api_calls.filter(c => c.api === name).reduce((n, c) => n + number(c.calls), 0);
  const row = {entry: x.function, outcome: x.outcome, sent: api('call_perform'),
    instructions: number(x.instructions), pageInstructions: number(x.page_access_instructions),
    heapPages: number(x.wasm_memory_size), stablePages: number(x.stable_memory_size),
    heapTouched: pages(x.accessed_pages), heapDirty: pages(x.dirty_pages),
    stableTouched: pages(x.stable_accessed_pages), stableDirty: pages(x.stable_dirty_pages)};
  assert.equal(api('call_new'), row.sent);
  assert.ok(row.instructions > row.pageInstructions);
  return row;
}

// All funding, controller audits and startup work are outside measurement.
// One fresh capture per method includes any work it scheduled for later ticks.
function profile(ctx, windows, instructions) {
  const {baseline, canisterId, pic} = ctx;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const post = (path, args = target) => pic.client.post(path, args);
  return async (label, who, method, args, expectedCode = 0) => {
    await post('/update/start_instruction_profiling', {...target, max_executions: 8});
    let result;
    try {
      result = await ctx.callAs(who, baseline, method, ...args);
      await pic.tick(4);
    } finally {
      await post('/update/stop_memory_access_tracing');
    }
    const trace = await post('/read/get_memory_access_trace');
    assert.deepEqual([trace.truncated, number(trace.dropped_executions), number(trace.dropped_instructions),
      trace.dropped_instructions_incomplete, number(trace.wasm_page_size)], [false, 0, 0, false, 65536]);
    const entry = 'canister_' + (method === lookup ? 'query ' : 'update ') + method;
    const rows = trace.executions.map(x => execution(x, baseline.wasmSha256));
    const expected = [[entry, 0, 'reply']];
    // The existing ordinary book and withdrawal updates can notify
    // Reactor. Sealing, even at capacity, cannot schedule any work.
    if (rows.length > 1 && ['vacate', 'place', 'cancel', 'reserve'].includes(label)) {
      expected.push(['canister_global_timer', 1, 'no_response'],
        ['canister_update <cdk-rsx internal> timer_executor', 0, 'reply'],
        ['callback *', 0, 'no_response']);
    }
    assert.deepEqual(rows.map(r => [r.entry.startsWith('callback ') ? 'callback *' : r.entry,
      r.sent, r.outcome]), expected, label);
    const recovery = method === close || method === lookup;
    const key = method === 'prepare_withdraw' ? args[2] : method === 'cancel' || method === 'cancel_transfer'
      ? args[0] : args[1];
    const window = {label, owner: who === alice ? 'alice' : 'bo', key: String(key),
      code: recovery ? result.code : result, rows};
    assert.equal(window.code, expectedCode, label);
    if (recovery) {
      window.state = result.state;
      window.revision = String(result.revision);
    }
    windows.push(window);
    instructions[label] = rows.reduce((total, r) => total + r.instructions, instructions[label] ?? 0);
    await post('/update/clear_memory_access_trace', {
      ...target, expected_server_generation: trace.server_generation,
      expected_trace_generation: trace.trace_generation,
      expected_last_sequence_number: trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number: trace.last_runtime_cost_sequence_number,
    });
    return result;
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  assert.equal(new Set([alice, bo, canisterId, sender].map(p => p.toText())).size, 4);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  assert.deepEqual([usd.unit, usd.fee, btc.unit], [1_000_000n, 1_000n, lot]);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  for (const from of [alice, bo]) {
    const key = 900n, block = await usd.push(from, cash, key);
    await checkReceipt(usd, block, {from, to: canisterId, amount: cash, key});
    assert.equal(await call(from, 'claim_push', 0, cash, key, block), 0);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const blocks = await histories();
  const until = await nowNs(pic) + 600_000_000_000n;
  assert.equal(await call(alice, 'prepare_withdraw', 0, lock - usd.fee, 901n, until), 0);
  const pending = await call(alice, 'transfer_status', 901n);
  assert.deepEqual([pending.status, pending.amount, pending.fee], [1, 999_000n, 1_000n]);

  // Mirror the full book in Admission.tla. Bo owns key 135 in his own
  // namespace. His first 128 orders have already been retired by compaction.
  async function fillBook(start) {
    for (let n = 0; n < 128; n += 32) {
      const bids = Array.from({length: 32}, (_, i) => ({key: BigInt(start + n + i), asset: 1,
        side: 0, amount: lot, price, post_only: false, deadline_ns: 0n}));
      assert.deepEqual([...await call(bo, 'maker_batch', bids)], Array(32).fill(0));
    }
  }
  await fillBook(1001);
  assert.deepEqual({...await call(bo, 'cancel_orders', 1, 128n)}, {code: 0, count: 128});
  await fillBook(129);
  await pic.tick(8);
  const revision = async () => (await call(alice, 'account_snapshot')).revision;
  const initial = await revision();
  assert.equal(initial, 265n); // 5 peers, 2 deposits, 1 lock, 256 bids, 1 cancel-through
  const makerOrders = (await call(bo, 'book', 1)).orders;
  assert.equal(makerOrders.length, 128);
  for (const [i, o] of makerOrders.entries()) {
    const id = BigInt(i + 129);
    assert.deepEqual([o.id, o.key, o.status, o.held, o.price, o.remaining], [id, id, 1, hold, price, lot]);
  }
  async function snapshot(delta, through, count, held = 0n, locked = lock) {
    assert.equal(await revision(), initial + delta);
    for (const who of [alice, bo]) {
      const state = await call(who, 'maker_state');
      assert.deepEqual([state.through, state.generation, state.cutoff_ns, state.fired_ns], [through, 0n, 0n, 0n]);
      const reserved = who === alice ? held : count * hold;
      const outgoing = who === alice ? locked : 0n;
      const wallet = (await call(who, 'wallet')).assets.map(r => [r.free, r.held, r.locked]);
      assert.deepEqual(wallet, [[cash - reserved - outgoing, reserved, outgoing],
        ...peers.slice(1).map(() => [0n, 0n, 0n])]);
    }
    const book = await call(bo, 'book', 1);
    assert.deepEqual([book.asks, book.fills], [[], []]);
    assert.deepEqual(book.bids.map(r => [r.price, r.amount]), [[price, (count + held / hold) * lot]]);
    assert.deepEqual(book.orders.filter(o => o.status === 1), makerOrders.slice(128 - Number(count)));
    if (locked) assert.deepEqual(await call(alice, 'transfer_status', 901n), pending);
    assert.equal(await revision(), initial + delta);
  }

  const windows = [], instructions = {};
  const measure = profile(ctx, windows, instructions);
  async function recover(label, who, method, args, state, delta, code = 0) {
    const r = await measure(label, who, method, args, code);
    assert.deepEqual([r.asset, r.key, r.side, r.amount, r.price, r.kind, r.deadline_ns], args);
    assert.deepEqual([r.state, r.revision], [state, initial + delta], label);
    if (state !== 2) assert.equal(r.order, null);
    return r;
  }
  await snapshot(0n, 256n, 128n);
  await measure('full', alice, 'order', terms(first), 7);
  await recover('missing', alice, lookup, terms(first), 0, 0n);
  const saved = [];
  for (const [i, key] of keys.entries()) {
    saved.push(await recover('seal', alice, close, terms(key), 1, BigInt(i + 1)));
  }
  await recover('cap', alice, close, terms(spare), 0, 128n, 7);
  await recover('unbound', alice, lookup, terms(spare), 0, 128n);
  for (const i of [0, 127]) {
    assert.deepEqual(await recover('replay', alice, close, terms(keys[i]), 1, BigInt(i + 1)), saved[i]);
  }
  await recover('conflict', alice, close, terms(first, price + 1n), 0, 128n, 10);
  for (const i of [0, 63, 127]) {
    assert.deepEqual(await recover('lookup', alice, lookup, terms(keys[i]), 1, BigInt(i + 1)), saved[i]);
  }
  assert.deepEqual(await call(alice, 'order_status', keys), Array(128).fill(null));
  const own = await recover('maker', bo, close, terms(first), 2, 128n);
  assert.deepEqual(own.order.some, makerOrders[6]);
  await snapshot(128n, 256n, 128n);
  await recover('peer', bo, close, terms(1n, price + 1n), 1, 129n);
  assert.deepEqual(await call(alice, lookup, ...terms(1n)), saved[1]);
  await snapshot(129n, 256n, 128n);

  // A refusal at the quota did not consume the spare key. After a slot
  // opens, only that unsealed bid may reach the book. Its ID is still 257.
  await measure('vacate', bo, 'cancel', [129n]);
  for (const key of [first, last]) await measure('late', alice, 'order', terms(key), 10);
  await snapshot(130n, 256n, 127n);
  await measure('place', alice, 'order', terms(spare));
  const live = await recover('winner', alice, close, terms(spare), 2, 131n);
  const ticket = live.order.some;
  assert.deepEqual([ticket.id, ticket.key, ticket.status, ticket.held, ticket.price, ticket.remaining],
    [257n, spare, 1, hold, price, lot]);
  await snapshot(131n, 257n, 127n, hold);
  await measure('cancel', alice, 'cancel', [spare]);
  await snapshot(132n, 257n, 127n);

  // Lock the entire remaining spendable balance under fresh consent, then
  // cancel both unsent payouts. Payment delivery is measured separately.
  const net = cash - lock - usd.fee;
  await measure('reserve', alice, 'prepare_withdraw', [0, net, 902n, until]);
  const exit = await call(alice, 'transfer_status', 902n);
  assert.deepEqual([exit.status, exit.amount, exit.fee], [1, net, usd.fee]);
  await snapshot(133n, 257n, 127n, 0n, cash);
  await measure('release', alice, 'cancel_transfer', [902n]);
  await snapshot(134n, 257n, 127n);
  await measure('release', alice, 'cancel_transfer', [901n]);
  assert.deepEqual(await recover('retained', alice, close, terms(first), 1, 1n), saved[0]);
  await snapshot(135n, 257n, 127n, 0n, 0n);
  for (const [i, key] of keys.entries()) assert.deepEqual(await call(alice, lookup, ...terms(key)), saved[i]);
  for (const p of peers) {
    const r = await admin('reserve_status', p.asset), expected = p === usd ? 2n * cash : 0n;
    assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities, r.fees, r.locked, r.unresolved],
      [true, true, false, initial + 135n, expected, expected, 0n, 0n, 0]);
    assert.equal(await p.reserve(), expected);
    assert.equal(await p.actor.icrc1_total_supply(), expected + await p.balance(alice) + await p.balance(bo));
  }
  assert.deepEqual(await histories(), blocks);
  const result = {journey: 'D-06', live: 128, seals: keys.length, quotaRefusals: 1, peerSeals: 1,
    retained: saved.length, orderId: String(ticket.id), newHold: String(ticket.held), lockedBefore: String(lock),
    netReserved: String(exit.amount), makerHeld: String(127n * hold), finalFree: String(cash),
    initialRevision: String(initial), revisionDelta: 135, unchangedLedgers: peers.length,
    pageBytes: 65536, instructions, windows};
  console.log(JSON.stringify(result));
  return result;
}
