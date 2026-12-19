// T-03. Fill the entire staging queue, stop halfway, then release one
// intent by permissionless ingress. No publication or wallet operation
// should be necessary to release the other 127 bids at their soft cutoffs.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const count = 128, half = count / 2, pageSize = 32, market = 1, epoch = 1n;
const lot = 1_000_000n, cash = 300_000_000n;
// 0.01 ckBTC bid at 101, clamped to 94.86 at a 93 reference.
// Both reserves include the maximum buyer fee, rounded up to quote atoms.
const submitted = 10_100_000_000n, mark = 9_300_000_000n, effective = 9_486_000_000n;
const original = 1_011_010n, reduced = 949_549n;
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));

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
  const api = name => number(p.api_calls.find(c => c.api === name)?.calls ?? '0');
  const sent = api('call_perform');
  assert.equal(api('call_new'), sent);
  const instructions = number(x.instructions), pageInstructions = number(x.page_access_instructions);
  assert.ok(instructions > 0 && instructions >= pageInstructions);
  return {entry: x.function, outcome: x.outcome, sent, instructions, pageInstructions,
    heapPages: number(x.wasm_memory_size), stablePages: number(x.stable_memory_size),
    heapTouched: pages(x.accessed_pages), heapDirty: pages(x.dirty_pages),
    stableTouched: pages(x.stable_accessed_pages), stableDirty: pages(x.stable_dirty_pages)};
}

// Keep separate windows so a missing callback cannot be supplied by a
// later user command. Only complete timer self-dispatch groups may send.
function checkWindow(label, method, rows) {
  const path = rows.map(r => [r.entry, r.sent, r.outcome]);
  let observed = 0, dispatches = 0;
  while (path.length) {
    if (method && path[0][0] === 'canister_' + method) {
      assert.deepEqual(path.shift(), ['canister_' + method, 0, 'reply'], label);
      observed++;
      continue;
    }
    const n = path[0][1];
    assert.ok(n === 1 || n === 2, label);
    assert.deepEqual(path.shift(), ['canister_global_timer', n, 'no_response'], label);
    for (let i = 0; i < n; i++) {
      assert.deepEqual(path.shift(), ['canister_update <cdk-rsx internal> timer_executor', 0, 'reply'], label);
    }
    for (let i = 0; i < n; i++) {
      const [entry, sent, outcome] = path.shift();
      assert.match(entry, /^callback /);
      assert.deepEqual([sent, outcome], [0, 'no_response']);
    }
    dispatches += n;
  }
  assert.equal(observed, method ? 1 : 0, label);
  if (!method || label === 'resume') assert.ok(dispatches > 0, label);
  if (label === 'manual') assert.equal(dispatches, 0);
}

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const post = (path, args = target) => pic.client.post(path, args);
  const windows = [], instructions = {};
  async function measure(label, method, action, ticks = 4) {
    const max = 32;
    await post('/update/start_instruction_profiling', {...target, max_executions: max});
    let result;
    try {
      result = await action();
      await pic.tick(ticks);
    } finally {
      await post('/update/stop_memory_access_tracing');
    }
    const trace = await post('/read/get_memory_access_trace');
    assert.deepEqual([trace.truncated, number(trace.dropped_executions), number(trace.dropped_instructions),
      trace.dropped_instructions_incomplete, number(trace.wasm_page_size)], [false, 0, 0, false, 65536]);
    assert.ok(trace.executions.length && trace.executions.length < max, label);
    const rows = trace.executions.map(x => execution(x, baseline.wasmSha256));
    checkWindow(label, method, rows);
    await post('/update/clear_memory_access_trace', {
      ...target, expected_server_generation: trace.server_generation,
      expected_trace_generation: trace.trace_generation,
      expected_last_sequence_number: trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number: trace.last_runtime_cost_sequence_number,
    });
    windows.push({label, rows});
    instructions[label] = rows.reduce((n, r) => n + r.instructions, instructions[label] ?? 0);
    return result;
  }

  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const read = (...cmd) => call(alice, ...cmd);
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const peers = await installLedgers(ctx), [usd] = peers;
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  assert.equal(await admin('configure_prices', epoch, reporters.map(p => p.toUint8Array())), 0);
  const block = await usd.push(alice, cash, 9n);
  await checkReceipt(usd, block, {from: alice, to: canisterId, amount: cash, key: 9n, pull: false});
  assert.equal(await read('claim_push', usd.asset, cash, 9n, block), 0);
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const blocks = await histories();
  const start = (Math.floor(await pic.getTime() / 1000) + 182) * 1000;
  const at = ms => pic.setTime(start + ms);
  const end = BigInt(start + 48_000) * 1_000_000n;

  // Publish exactly once before any reservation. Every release must use
  // that same observation, including the release that compacts the book.
  await at(-2_000);
  await pic.tick(8);
  assert.equal(await admin('begin_prices', market, epoch, 1n), 0);
  for (let i = 0; i < 5; i++)
    assert.equal(await call(reporters[i], 'report_price', market, epoch, 1n, i, mark), 0);
  const ref = await read('market_mark', market);
  assert.deepEqual([ref.epoch, ref.published, ref.price, ref.source], [epoch, 1n, mark, 1]);
  await at(0);
  await pic.tick(8);
  const first = (await read('stage_page', 0n, 1)).revision;
  const terms = id => [market, 1000n - BigInt(id), 0, lot, submitted, epoch, end];
  const park = async (label, id, code = 0) => {
    assert.equal(await measure(label, 'update stage_stall_limit',
      () => read('stage_stall_limit', ...terms(id))), code);
    if (code) assert.equal((await read('stage_status', terms(id)[1])).code, 8);
  };
  const turn = async label => assert.equal(await measure(label, 'update settle_stages',
    () => call(bo, 'settle_stages')), 0);
  const close = async (label, id, who = alice, code = 0) =>
    assert.equal(await measure(label, 'update cancel_released',
      () => call(who, 'cancel_released', BigInt(id))), code);

  const created = new Map(), receipts = new Map();
  // Predict revision from the accepted economic actions. A timer poll,
  // repeated command or sweep without a due expiry must not advance it.
  async function snapshot(total, released, cancelled = [], expired = false) {
    const live = expired ? 0 : released - cancelled.length;
    const held = BigInt(total - released) * original + BigInt(live) * reduced;
    const revision = first + BigInt(total + released + cancelled.length + Number(expired));
    const wallet = (await read('wallet')).assets.map(a => [a.free, a.held, a.locked]);
    assert.deepEqual(wallet, [[cash - held, held, 0n], ...peers.slice(1).map(() => [0n, 0n, 0n])]);
    assert.equal((await read('maker_state')).through, BigInt(released));
    const book = await read('book', market);
    assert.deepEqual(book.bids.map(r => [r.price, r.amount]), live ? [[effective, BigInt(live) * lot]] : []);
    assert.deepEqual([book.asks, book.fills], [[], []]);
    const rows = [];
    let before = 0n;
    while (rows.length < total) {
      const list = () => read('stage_list', before, pageSize);
      // The second page joins the single manual release at ID 65 with
      // the next 31 still-private requests. Charge that mixed page once.
      const page = total === count && released === half + 1 && rows.length === pageSize
        ? await measure('page', 'query stage_list', list) : await list();
      const size = Math.min(pageSize, total - rows.length);
      const remaining = total - rows.length - size;
      before = remaining ? BigInt(remaining + 1) : 0n;
      assert.deepEqual([page.code, page.revision, page.rows.length, page.next], [0, revision, size, before]);
      rows.push(...page.rows);
    }
    rows.reverse();
    const tickets = [];
    for (const [i, {receipt: r, order}] of rows.entries()) {
      const id = i + 1, n = BigInt(id), waiting = id > released;
      assert.deepEqual([r.asset, r.key, r.side, r.amount, r.price, r.epoch, r.deadline_ns], terms(id));
      assert.deepEqual([r.code, r.status, r.sequence, r.ordinal, r.reserved, r.order_id, r.gross, r.fee],
        [0, waiting ? 49 : 50, n, n, original, waiting ? 0n : n, 0n, 0n]);
      if (created.has(id)) assert.equal(r.created_ns, created.get(id));
      created.set(id, r.created_ns);
      if (waiting) {
        assert.deepEqual([r.final_ns, r.round, r.mark, r.source, order], [0n, 0n, 0n, 0, null]);
        continue;
      }
      assert.deepEqual([r.round, r.mark, r.source, r.dispatch_ns, r.observed_ns, r.applied_ns],
        [1n, mark, 3, ref.dispatch_ns, ref.observed_ns, ref.applied_ns]);
      assert.ok(r.dispatch_ns < r.created_ns && r.created_ns + 15_000_000_000n <= r.final_ns &&
        r.final_ns < end && (!i || rows[i - 1].receipt.final_ns <= r.final_ns));
      if (receipts.has(id)) assert.deepEqual(r, receipts.get(id));
      receipts.set(id, r);
      const o = order.some, status = cancelled.includes(id) ? 3 : expired ? 4 : 1;
      assert.deepEqual([o.id, o.key, o.kind, o.route_peer, o.side, o.price, o.amount, o.status, o.filled,
        o.remaining, o.held, o.gross, o.fee, o.created_ns, o.deadline_ns],
        [n, r.key, 0, 0n, 0, effective, lot, status, 0n, lot, status === 1 ? reduced : 0n,
          0n, 0n, r.final_ns, end]);
      // Only after compaction is the cancelled ID absent from the working
      // book. Its complete joined receipt must remain in the owner's page.
      if (released <= count || id !== half) tickets.push(o);
    }
    assert.deepEqual(book.orders, tickets);
    return {held, revision};
  }

  for (let id = 1; id <= count; id++) {
    if (id === half + 1) await at(1_000);
    await park('park', id);
  }
  await park('full', count + 1, 7);
  await at(14_999);
  await turn('early');
  const waiting = await snapshot(count, 0);
  await measure('first', null, () => at(15_050), 32);
  await turn('idle');
  await snapshot(count, half);

  // Stop timer dispatch, not trading. The remaining 64 are now all due.
  // A replay at the soft timeout cannot add a spurious expiry record.
  const pause = await measure('pause', 'update set_dispatch_paused', () => admin('set_dispatch_paused', true));
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks, pause.pending_call_callbacks], [true, 0, 0n]);
  await at(16_050);
  await park('retry', half + 1);
  await snapshot(count, half);
  await turn('manual');
  await snapshot(count, half + 1);
  assert.equal((await measure('resume', 'update set_dispatch_paused',
    () => admin('set_dispatch_paused', false), 32)).paused, false);
  await park('full', count + 1, 7);
  const resting = await snapshot(count, count);
  assert.deepEqual((await call(bo, 'stage_list', 0n, pageSize)).rows, []);

  // Closing one permanent ID makes room for ID 129, whose release must
  // compact a full working set while preserving the original receipts.
  await close('cancel', half);
  await park('park', count + 1);
  await park('full', count + 2, 7);
  await snapshot(count + 1, count, [half]);
  await measure('compact', null, () => at(31_100), 8);
  await close('replay', half);
  await close('foreign', half + 1, bo, 8);
  await park('retry', half);
  await snapshot(count + 1, count + 1, [half]);
  await close('moved', half + 1);
  await close('replay', half + 1);
  await snapshot(count + 1, count + 1, [half, half + 1]);

  // One hard expiry turn must return the other 127 holds. Replaying a
  // placement or cancellation after expiry cannot recreate a reservation.
  await measure('expire', null, () => at(48_000), 8);
  await close('replay', count + 1);
  await park('retry', count + 1);
  await turn('idle');
  const done = await snapshot(count + 1, count + 1, [half, half + 1], true);
  assert.equal(done.held, 0n);
  for (const p of peers) {
    const expected = p === usd ? cash : 0n;
    const r = await admin('reserves', p.asset);
    assert.deepEqual([r.valid, r.exact, r.actual, r.liabilities, r.fees, r.locked, r.unresolved],
      [true, true, expected, expected, 0n, 0n, 0]);
    assert.equal(await p.reserve(), expected);
    assert.equal(await p.actor.icrc1_total_supply(), expected + await p.balance(alice) + await p.balance(bo));
  }
  assert.deepEqual(await histories(), blocks);
  const result = {waiting: count, firstBatch: half, manual: 1, resumed: count - half - 1,
    resting: count, archivedId: String(half), movedId: String(half + 1), lastId: String(receipts.size),
    cancelled: 2, expired: count - 1, submitted: String(submitted), effective: String(effective),
    heldBefore: String(waiting.held), heldAfter: String(resting.held),
    releasedAtoms: String(waiting.held - resting.held), revisionDelta: number(done.revision - first),
    unchangedLedgers: peers.length, pageBytes: 65536, instructions, windows};
  console.log(JSON.stringify(result));
  return result;
}
