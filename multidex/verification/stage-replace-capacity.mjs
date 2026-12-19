// D-06. Two funded customers at the shared 128-slot boundary. Only the
// replacement and its immediate Reactor work belong to a measured window.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const owners = [alice, bo], reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const btc = 1, icp = 3, epoch = 1n, price = 100n * 100_000_000n, lot = 1_000_000n;
const max = 128, positions = [1, 65, 128], lock = 501_000n, pool = 15_000_000n;
// Both bases have eight decimals. At this price one native atom costs
// exactly one quote atom. Crossing 1,000,000 also raises the fee ceiling.
const reserve = amount => amount + (amount + 999n) / 1000n;
const cash = 64n * reserve(lot) + 2n, deposit = cash + lock + pool;
const method = 'replace_with_stage';
const columns = ['sent', 'timerSets', 'instructions', 'pageInstructions', 'heapPages',
  'stablePages', 'heapTouched', 'heapDirty', 'stableTouched', 'stableDirty'];

function integer(value) {
  const n = Number(value);
  assert.ok(Number.isSafeInteger(n) && n >= 0);
  return n;
}
function pages(ranges) {
  return ranges.reduce((sum, [a, b]) => {
    assert.ok(integer(b) >= integer(a));
    return sum + integer(b) - integer(a);
  }, 0);
}

function execution(x, wasm) {
  const p = x.instruction_profile;
  assert.equal(x.module_hash, wasm);
  assert.equal(x.attempt.status, 'completed');
  assert.equal(x.disposition.state, 'committed');
  assert.equal(x.detail_truncated, false);
  assert.equal(p.page_details_truncated, false);
  assert.equal(p.ledger.reconciled, true);
  assert.equal(p.ledger.unexplained_instructions, '0');
  assert.equal(p.ledger.reported_instructions, x.instructions);
  const api = name => p.api_calls.filter(c => c.api === name).reduce((n, c) => n + integer(c.calls), 0);
  assert.equal(api('call_new'), api('call_perform'));
  const row = [api('call_perform'), api('global_timer_set'),
    integer(x.instructions), integer(x.page_access_instructions),
    integer(x.wasm_memory_size), integer(x.stable_memory_size),
    pages(x.accessed_pages), pages(x.dirty_pages), pages(x.stable_accessed_pages), pages(x.stable_dirty_pages)];
  assert.equal(row.length, columns.length);
  assert.ok(row[2] > row[3] && row[3] > 0);
  return {entry: x.function, outcome: x.outcome, row};
}

function profile(ctx, windows, instructions, startNs) {
  const {baseline, canisterId, pic} = ctx;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const post = (path, args = target) => pic.client.post(path, args);
  return async (label, owner, position, args) => {
    // Drain every setup action before starting. Include complete timer
    // triples after the ingress, even if a future scheduler coalesces them.
    await pic.tick(8);
    const before = await pic.getCyclesBalance(canisterId);
    let reply;
    await post('/update/start_instruction_profiling', {...target, max_executions: 8});
    try {
      reply = await ctx.callAs(owners[owner], baseline, method, ...args);
      await pic.tick(8);
    } finally {
      await post('/update/stop_memory_access_tracing');
    }
    const cycleDelta = integer(before - await pic.getCyclesBalance(canisterId));
    assert.ok(cycleDelta > 0);
    const trace = await post('/read/get_memory_access_trace');
    assert.deepEqual([trace.truncated, integer(trace.dropped_executions), integer(trace.dropped_instructions),
      trace.dropped_instructions_incomplete, integer(trace.wasm_page_size)], [false, 0, 0, false, 65536]);
    const rows = trace.executions.map(x => execution(x, baseline.wasmSha256));
    const path = rows.map(x => [x.entry, x.outcome, x.row[0]]);
    assert.deepEqual(path.shift(), ['canister_update ' + method, 'reply', 0]);
    if (label === 'replay') assert.equal(rows[0].row[1], 0);
    else if (path.length) {
      assert.deepEqual(path.shift(), ['canister_global_timer', 'no_response', 1]);
      assert.deepEqual(path.shift(), ['canister_update <cdk-rsx internal> timer_executor', 'reply', 0]);
      const [entry, outcome, sent] = path.shift();
      assert.match(entry, /^callback \(table index [0-9]+\)$/);
      assert.deepEqual([outcome, sent], ['no_response', 0]);
    }
    assert.deepEqual(path, []);
    await post('/update/clear_memory_access_trace', {
      ...target, expected_server_generation: trace.server_generation, expected_trace_generation: trace.trace_generation,
      expected_last_sequence_number: trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number: trace.last_runtime_cost_sequence_number,
    });
    const decision = [reply.old_key, reply.parent_id, reply.waiting, reply.key, reply.asset, reply.amount,
      reply.code, reply.cancelled, reply.parked, reply.sequence, reply.revision, reply.deadline_ns - startNs].map(integer);
    const a = await ctx.callAs(owners[owner], baseline, 'pool_account');
    const balance = [a.free, a.held, a.locked, a.cash, a.revision].map(integer);
    windows.push({label, owner, position, decision, balance, cycleDelta, rows});
    instructions[label] = rows.reduce((n, r) => n + r.row[2], instructions[label] ?? 0);
    return reply;
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  const principals = [...owners, ...reporters, sender, canisterId];
  assert.equal(new Set(principals.map(p => p.toText())).size, principals.length);
  const admin = (...args) => ctx.call(baseline, ...args);
  const call = (owner, ...args) => ctx.callAs(owners[owner], baseline, ...args);
  const peers = await installLedgers(ctx), usd = peers[0];
  assert.deepEqual([peers.length, usd.unit, usd.fee, peers[btc].unit, peers[icp].unit],
    [5, 1_000_000n, 1_000n, 100_000_000n, 100_000_000n]);
  for (const p of peers) assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  assert.equal(await admin('configure_prices', epoch, reporters.map(p => p.toUint8Array())), 0);
  const until = await nowNs(pic) + 600_000_000_000n, tickets = [];
  for (const [owner, from] of owners.entries()) {
    const block = await usd.push(from, deposit, 901n);
    await checkReceipt(usd, block, {from, to: canisterId, amount: deposit, key: 901n, pull: false});
    assert.equal(await call(owner, 'claim_push', 0, deposit, 901n, block), 0);
    assert.equal(await call(owner, 'prepare_withdraw', 0, lock - usd.fee, 902n, until), 0);
    const ticket = await call(owner, 'transfer_status', 902n);
    assert.deepEqual([ticket.status, ticket.amount, ticket.fee], [1, lock - usd.fee, usd.fee]);
    tickets.push(ticket);
    const id = BigInt(owner + 1);
    assert.equal((await call(owner, 'create_pool', 903n, 'Segregated', true)).pool_id, id);
    assert.equal((await call(owner, 'fund_pool', 904n, id, pool)).cash_after, pool);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const blocks = await histories();
  const start = (Math.floor(await pic.getTime() / 1000) + 182) * 1000;
  const at = async ms => { await pic.setTime(start + ms); await pic.tick(8); };
  const time = ms => BigInt(start + ms) * 1_000_000n;
  const end = time(15_000);
  await at(0);

  const windows = [], instructions = {}, measure = profile(ctx, windows, instructions, time(0));
  const stages = [], publicRows = [], saved = [];
  const waiting = () => stages.filter(s => s.status === 17);
  const resting = () => publicRows.filter(s => s.ticket === 1);
  const held = owner => [...waiting(), ...resting()].reduce((v, s) =>
    s.owner === owner ? v + reserve(s.amount) : v, 0n);
  let revision = 13n, overLimit = 0;
  function append(owner, asset, key, amount, deadline = end) {
    stages.push({owner, asset, key, amount, deadline, status: 17, id: 0n, sequence: BigInt(stages.length + 1)});
  }
  async function park(owner, asset, key, amount, deadline = end) {
    assert.equal(await call(owner, 'stage_limit', asset, key, 0, amount, price, epoch, deadline), 0);
    append(owner, asset, key, amount, deadline);
    revision++;
  }
  async function balances() {
    for (const owner of [0, 1]) {
      const expected = held(owner), a = await call(owner, 'pool_account');
      assert.deepEqual([a.code, a.revision, a.free, a.held, a.locked, a.cash],
        [0, revision, cash - expected, expected, lock, pool]);
      assert.deepEqual(await call(owner, 'transfer_status', 902n), tickets[owner]);
    }
  }
  async function full() {
    assert.equal(waiting().length + resting().length, max);
    for (const owner of [0, 1]) {
      assert.ok(cash - held(owner) >= reserve(1n));
      assert.equal(await call(owner, 'stage_limit', icp, 911n, 0, 1n, price, epoch, end), 7);
      assert.equal((await call(owner, 'stage_status', 911n)).code, 8);
      overLimit++;
    }
    await balances();
  }

  // Read every private receipt, joined public ticket and ordinal. Expected
  // public IDs come from filtering the original global acceptance order.
  async function snapshot() {
    await balances();
    for (const owner of [0, 1]) {
      const mine = stages.filter(s => s.owner === owner), rows = [];
      let before = 0n;
      while (rows.length < mine.length) {
        const p = await call(owner, 'stage_list', before, 32);
        const size = Math.min(32, mine.length - rows.length);
        const left = mine.length - rows.length - size;
        before = left ? BigInt(left + 1) : 0n;
        assert.deepEqual([p.code, p.revision, p.rows.length, p.next], [0, revision, size, before]);
        rows.push(...p.rows);
      }
      const orders = [];
      for (const [i, {receipt: r, order}] of rows.reverse().entries()) {
        const s = mine[i];
        assert.deepEqual([r.code, r.asset, r.side, r.key, r.amount, r.price, r.epoch, r.deadline_ns,
          r.status, r.sequence, r.ordinal, r.reserved, r.order_id, r.gross, r.fee],
          [0, s.asset, 0, s.key, s.amount, price, epoch, s.deadline,
            s.status, s.sequence, BigInt(i + 1), reserve(s.amount), s.id, 0n, 0n]);
        assert.ok(r.created_ns > 0n && r.created_ns < s.deadline);
        if (s.created) assert.equal(r.created_ns, s.created);
        s.created = r.created_ns;
        if (s.terminal) assert.deepEqual(r, s.terminal);
        if (s.status !== 17) s.terminal = r;
        if (!s.id) {
          assert.deepEqual([r.source, r.round, r.mark, r.dispatch_ns, order], [0, 0n, 0n, 0n, null]);
          if (s.status === 17) assert.equal(r.final_ns, 0n);
          if (s.status === 20) assert.equal(r.final_ns, s.cancelled);
          if (s.status === 21) assert.ok(r.final_ns >= s.deadline);
          continue;
        }
        assert.deepEqual([r.round, r.mark, r.source], [1n, price, 1]);
        assert.ok(r.created_ns < r.dispatch_ns && r.dispatch_ns <= r.applied_ns &&
          r.applied_ns <= r.final_ns && r.final_ns < end);
        const o = order.some;
        assert.deepEqual([o.id, o.key, o.kind, o.side, o.price, o.amount, o.status, o.filled, o.remaining,
          o.held, o.gross, o.fee, o.created_ns, o.deadline_ns], [s.id, s.key, 0, 0, price, s.amount,
          s.ticket, 0n, s.amount, s.ticket === 1 ? reserve(s.amount) : 0n, 0n, 0n, r.final_ns, end]);
        orders.push(o);
      }
      assert.equal((await call(owner, 'maker_state')).through, BigInt(publicRows.length));
      const book = await call(owner, 'book', btc), depth = resting().reduce((n, s) => n + s.amount, 0n);
      assert.deepEqual([book.orders, book.asks, book.fills], [orders, [], []]);
      assert.deepEqual(book.bids.map(b => [b.price, b.amount]), depth ? [[price, depth]] : []);
      const other = await call(owner, 'book', icp);
      assert.deepEqual([other.orders, other.bids, other.asks, other.fills], [[], [], [], []]);
      const wallet = await call(owner, 'wallet');
      assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
        [[cash - held(owner), held(owner), lock], ...peers.slice(1).map(() => [0n, 0n, 0n])]);
    }
  }
  async function audit() {
    for (const p of peers) {
      const due = p === usd ? 2n * deposit : 0n;
      const r = await admin('reserve_status', p.asset);
      assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities, r.floor,
        r.fees, r.locked, r.unresolved], [true, true, false, revision, due, due, due, 0n,
        p === usd ? 2n * lock : 0n, 0]);
      assert.equal(await p.reserve(), due);
      assert.equal(await p.actor.icrc1_total_supply(), due + await p.balance(alice) + await p.balance(bo));
    }
    assert.deepEqual(await histories(), blocks);
  }

  async function replace(parent, position, refused) {
    const {owner, asset, key: old, id} = parent, pending = !id;
    const available = cash - held(owner) + reserve(parent.amount);
    const amount = refused ? available - 1_000n : parent.amount - 1n;
    if (refused) {
      assert.ok(amount > lot && amount < lot + 1_000n);
      assert.equal(reserve(amount), available + 1n);
    }
    const key = 5_000n - BigInt(saved.length), selector = id || parent.sequence;
    const deadline = pending && publicRows.length && !refused && position === 1 ? time(14_500) : end;
    const args = [old, selector, pending, key, asset, 0, amount, price, epoch, deadline, false];
    const label = refused ? 'refused' : 'parked';
    const reply = await measure(label, owner, position, args);
    const expected = {code: refused ? 6 : 0, cancelled: true, parked: !refused, key, rule: 1,
      old_key: old, parent_id: selector, waiting: pending, asset, side: 0, amount, price, epoch,
      deadline_ns: deadline, extended: false, sequence: refused ? 0n : BigInt(stages.length + 1),
      revision: ++revision, when_ns: reply.when_ns};
    assert.deepEqual({...reply}, expected);
    assert.deepEqual(await call(owner, 'stage_replacement', key), reply);
    assert.ok(reply.when_ns < deadline && reply.when_ns >= parent.created + 3_000_000_000n);
    saved.push({owner, position, args, reply});
    if (pending) {
      parent.status = 20;
      parent.cancelled = reply.when_ns;
    } else parent.ticket = 3;
    if (refused) {
      assert.equal((await call(owner, 'stage_status', key)).code, 8);
      await balances(); // refund is visible even though the next bid failed
      await park(owner, asset, 8_000n - BigInt(saved.length), parent.amount);
    } else {
      append(owner, asset, key, amount, deadline);
      stages.at(-1).created = reply.when_ns;
      assert.equal(await call(owner, 'cancel_stage', key), 14);
    }
    await balances();
  }
  async function sweepPositions(ms, size, refused) {
    await at(ms);
    // Tail first, so positions refer to the same original waiting cohort.
    for (const pos of [size, size / 2 + 1, 1]) {
      const list = waiting();
      assert.equal(list.length, size);
      await replace(list[pos - 1], pos, refused);
    }
    await full();
    await snapshot();
  }

  // Every owner has equal depth on each market. Descending keys and
  // interleaved principals make key order and owner order observably wrong.
  for (let i = 0; i < max; i++)
    await park((i >> 1) % 2, i % 2 ? icp : btc, 10_000n - BigInt(i), lot);
  await full();
  await snapshot();
  await audit();
  await sweepPositions(3_100, max, true);
  await sweepPositions(6_200, max, false);

  await at(7_000);
  assert.equal(await admin('begin_prices', btc, epoch, 1n), 0);
  for (let i = 0; i < 5; i++)
    assert.equal(await ctx.callAs(reporters[i], baseline, 'report_price', btc, epoch, 1n, i, price), 0);
  await pic.tick(32);
  for (const s of waiting().filter(s => s.asset === btc)) {
    s.status = 18;
    s.ticket = 1;
    s.id = BigInt(publicRows.push(s));
    revision++;
  }
  const priority = publicRows.map(s => integer(s.sequence));
  assert.equal(priority.length, 64);
  assert.ok(priority.at(-1) > max);
  await full();
  await snapshot();
  await sweepPositions(9_300, 64, true);
  await sweepPositions(12_400, 64, false);
  await replace(publicRows.at(-1), 64, true);
  await replace(publicRows[0], 1, false);
  await full();
  await snapshot();
  await audit();

  // The shortened successor must preempt the old timer without expiring
  // any peer. The shared hard deadline then clears all 127 remaining slots.
  await at(14_499);
  await snapshot();
  const expiredWaiting = waiting().length, expiredResting = resting().length;
  assert.deepEqual([expiredWaiting, expiredResting], [66, 62]);
  const early = waiting().filter(s => s.deadline < end);
  assert.equal(early.length, 1);
  await at(14_500);
  early[0].status = 21;
  revision++;
  await snapshot();
  await at(14_999);
  await snapshot();
  await at(15_000);
  for (const s of waiting()) s.status = 21;
  for (const s of resting()) s.ticket = 4;
  revision++;
  await snapshot();
  await audit();
  for (const {owner, position, args, reply} of saved) {
    assert.deepEqual(await measure('replay', owner, position, args), reply);
    assert.deepEqual(await call(owner, 'stage_replacement', reply.key), reply);
  }
  await snapshot();
  // Reuse both previously refused overflow keys. A fresh clock is
  // necessary now. Neither the old decisions nor old holds can be revived.
  for (const owner of [0, 1]) await park(owner, icp, 911n, 1n, time(21_000));
  await snapshot();
  await at(21_000);
  for (const s of waiting()) s.status = 21;
  revision++;
  await snapshot();
  await audit();
  const result = {journey: 'D-06', owners: 2, waiting: max, positions, overLimit,
    released: publicRows.length, priority, expiredWaiting, expiredResting, earlySequence: integer(early[0].sequence), reused: 2,
    parked: saved.filter(s => s.reply.parked).length, refused: saved.filter(s => !s.reply.parked).length,
    replayed: saved.length, unchangedLedgers: peers.length, finalFreeEach: String(cash),
    lockedEach: String(lock), poolEach: String(pool), reserve: String(2n * deposit), revision: String(revision),
    pageBytes: 65536, columns, windows, instructions};
  console.log(JSON.stringify(result));
  return result;
}
