// R-10. One successful replacement and one failed successor per round.
// Measure the installed customer messages separately from setup, independent
// audits and ICRC traffic. No extrapolation from PocketIC wall time.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const owners = [alice, bo], btc = 1, lot = 100_000_000n;
const held = 4_004_000n, locked = 501_000n, free = 15_000_000n, segregated = 10_000_000n;
const deposit = free + held + locked + segregated;
const replace = 'replace_order', lookup = 'replacement_receipt';
const columns = ['parent', 'key', 'price', 'code', 'cancelled', 'placed', 'receiptRevision',
  'sent', 'timerSet', 'instructions', 'pageInstructions', 'heapPages', 'stablePages',
  'heapTouched', 'heapDirty', 'stableTouched', 'stableDirty'];

function integer(value) {
  const n = Number(value);
  assert.ok(Number.isSafeInteger(n) && n >= 0);
  return n;
}
function pages(ranges) {
  return ranges.reduce((n, [from, to]) => {
    assert.ok(integer(to) >= integer(from));
    return n + integer(to) - integer(from);
  }, 0);
}

function counters(x, wasm, query, method) {
  const p = x.instruction_profile;
  assert.equal(x.module_hash, wasm);
  assert.equal(x.function, 'canister_' + (query ? 'query ' : 'update ') + method);
  assert.equal(x.outcome, 'reply');
  assert.equal(x.attempt.status, 'completed');
  assert.equal(x.disposition.state, query ? 'not_applicable' : 'committed');
  assert.equal(x.detail_truncated, false);
  assert.equal(p.page_details_truncated, false);
  assert.equal(p.ledger.reconciled, true);
  assert.equal(p.ledger.unexplained_instructions, '0');
  assert.equal(p.ledger.reported_instructions, x.instructions);
  const api = name => p.api_calls.filter(c => c.api === name).reduce((n, c) => n + integer(c.calls), 0);
  const sent = api('call_perform');
  assert.deepEqual([api('call_new'), sent, api('global_timer_set'), api('msg_reply')], [0, 0, 0, 1]);
  assert.ok(integer(x.instructions) > integer(x.page_access_instructions));
  assert.deepEqual([pages(x.stable_accessed_pages), pages(x.stable_dirty_pages)], [0, 0]);
  assert.equal(integer(x.page_access_instructions), 80_000 * (pages(x.accessed_pages) + pages(x.dirty_pages)));
  return [sent, api('global_timer_set'), integer(x.instructions), integer(x.page_access_instructions),
    integer(x.wasm_memory_size), integer(x.stable_memory_size), pages(x.accessed_pages),
    pages(x.dirty_pages), pages(x.stable_accessed_pages), pages(x.stable_dirty_pages)];
}

// Include the next four ticks. With no deadline or waiting stage this
// replacement must leave the scheduler idle. Keep an empty dispatch list
// so the same window format can check the earlier self-dispatch experiment.
function profile(ctx, windows, instructions) {
  const {baseline, canisterId, pic} = ctx;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const post = (path, args = target) => pic.client.post(path, args);
  return async (label, owner, args) => {
    const [parent, key,, price] = args;
    const query = label === 'lookup' || label === 'missing', method = query ? lookup : replace;
    const sender = owners[owner], before = await pic.getCyclesBalance(canisterId);
    let bytes = 0, reply;
    await post('/update/start_instruction_profiling', {...target, max_executions: 8});
    try {
      if (query) {
        const wire = baseline.wire[method];
        const raw = await pic.queryCall({canisterId, sender, method: wire.methodName, arg: wire.encodeRequest([key])});
        bytes = raw.byteLength;
        assert.ok(bytes > 0 && bytes < 256);
        reply = wire.decodeResponse(new Uint8Array(raw));
      } else {
        reply = await ctx.callAs(sender, baseline, method, ...args);
      }
      await pic.tick(4);
    } finally {
      await post('/update/stop_memory_access_tracing');
    }
    const cycleDelta = integer(before - await pic.getCyclesBalance(canisterId));
    if (!query) assert.ok(cycleDelta > 0);
    const t = await post('/read/get_memory_access_trace');
    assert.deepEqual([t.truncated, integer(t.dropped_executions), integer(t.dropped_instructions),
      t.dropped_instructions_incomplete, integer(t.wasm_page_size), t.executions.length],
      [false, 0, 0, false, 65536, 1], label + ' at key ' + key);
    const [x, ...dispatch] = t.executions;
    const charges = counters(x, baseline.wasmSha256, query, method);
    await post('/update/clear_memory_access_trace', {
      ...target, expected_server_generation: t.server_generation, expected_trace_generation: t.trace_generation,
      expected_last_sequence_number: t.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number: t.last_runtime_cost_sequence_number,
    });
    const receipt = query ? reply : await ctx.callAs(sender, baseline, lookup, key);
    const row = [integer(parent), integer(key), integer(price), reply.code, integer(reply.cancelled),
      integer(reply.placed), integer(receipt.revision), ...charges];
    assert.equal(row.length, columns.length);
    instructions[label] = t.executions.reduce((n, e) => n + integer(e.instructions), instructions[label] ?? 0);
    windows.push({owner, label, bytes, cycleDelta, row, dispatch});
    return {reply, receipt};
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  assert.equal(new Set([...owners, canisterId, sender].map(p => p.toText())).size, 4);
  const peers = await installLedgers(ctx), usd = peers[0];
  assert.deepEqual([usd.unit, usd.fee, peers[btc].unit], [1_000_000n, 1_000n, lot]);
  const admin = (...args) => ctx.call(baseline, ...args);
  const call = (owner, ...args) => ctx.callAs(owners[owner], baseline, ...args);
  const bid = (owner, key, price) => call(owner, 'order', btc, key, 0, lot, price, 0, 0n);
  for (const l of peers) assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  const until = await nowNs(pic) + 600_000_000_000n;
  const tickets = [], requests = [], orders = [[], []];
  const windows = [], instructions = {}, measure = profile(ctx, windows, instructions);
  let head = 0n, revision = 5n, archivedThrough = 0n, returned = false;
  const compactedAt = [];

  async function remember(owner, key, price) {
    const [{some: entry}] = await call(owner, 'order_status', [key]);
    assert.deepEqual([entry.asset, entry.order.id, entry.order.key, entry.order.side, entry.order.kind,
      entry.order.amount, entry.order.price, entry.order.held, entry.order.status, entry.order.filled],
      [btc, ++head, key, 0, 0, lot, price, price * 1001n / 100_000n, 1, 0n]);
    const order = {...entry.order};
    orders[owner].push(order);
    return order;
  }

  for (const [owner, from] of owners.entries()) {
    const block = await usd.push(from, deposit, 900n);
    await checkReceipt(usd, block, {from, to: canisterId, amount: deposit, key: 900n});
    assert.equal(await call(owner, 'claim_push', 0, deposit, 900n, block), 0);
    assert.equal(await bid(owner, 901n, 4n * lot), 0);
    await remember(owner, 901n, 4n * lot);
    assert.equal(await call(owner, 'prepare_withdraw', 0, locked - usd.fee, 902n, until), 0);
    const ticket = await call(owner, 'transfer_status', 902n);
    assert.deepEqual([ticket.status, ticket.amount, ticket.fee], [1, locked - usd.fee, usd.fee]);
    tickets.push(ticket);
    const id = BigInt(owner + 1);
    assert.equal((await call(owner, 'create_pool', 903n, 'Segregated', true)).pool_id, id);
    assert.equal((await call(owner, 'fund_pool', 904n, id, segregated)).cash_after, segregated);
    revision += 5n;
  }
  // With two permanently resting sentinels, retiring one early order sets
  // both full-book boundaries on a replacement, not on an ordinary order.
  const close = row => Object.assign(row, {status: 3, held: 0n});
  assert.equal(await bid(0, 905n, lot), 0);
  const temp = await remember(0, 905n, lot);
  assert.equal(await call(0, 'cancel', 905n), 0);
  close(temp);
  revision += 2n;
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const before = await histories();

  async function balances(owner, extra = 0n) {
    const a = await call(owner, 'pool_account');
    assert.deepEqual([a.code, a.revision, a.free, a.held, a.locked, a.cash],
      [0, revision, free + (returned ? segregated : 0n) - extra, held + extra,
        locked, returned ? 0n : segregated]);
    assert.deepEqual(await call(owner, 'transfer_status', 902n), tickets[owner]);
    assert.equal((await call(owner, 'maker_state')).through, head);
  }

  async function audit() {
    let count = 0;
    for (const owner of [0, 1]) {
      await balances(owner);
      const old = orders[owner].filter(t => t.id > 2n && t.id <= archivedThrough);
      const live = orders[owner].filter(t => t.id <= 2n || t.id > archivedThrough);
      const snap = await call(owner, 'account_snapshot');
      assert.equal(snap.revision, revision);
      assert.deepEqual(snap.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
        [[free + (returned ? segregated : 0n), held, locked], ...peers.slice(1).map(() => [0n, 0n, 0n])]);
      assert.deepEqual(snap.markets[0].orders.map(t => ({...t})), live);
      assert.ok(snap.markets.every(m => !m.fills.length));
      for (let i = 0; ; i += 64) {
        const page = await call(owner, 'account_archive', revision, i === 0 ? 0n : old[i - 1].id, 0n);
        assert.deepEqual([...page.owner], [...owners[owner].toUint8Array()]);
        assert.deepEqual([page.code, page.revision, page.has_more, page.fills], [0, revision, i + 64 < old.length, []]);
        assert.deepEqual(page.orders.map(r => [r.asset, {...r.order}]), old.slice(i, i + 64).map(t => [btc, t]));
        count += page.orders.length;
        if (!page.has_more) break;
      }
    }
    assert.equal(count, archivedThrough ? Number(archivedThrough - 2n) : 0);
    for (const p of peers) {
      const due = p === usd ? 2n * deposit : 0n;
      const r = await admin('reserve_status', p.asset);
      assert.deepEqual([r.valid, r.exact, r.frozen, r.revision, r.actual, r.liabilities, r.floor,
        r.fees, r.locked, r.unresolved], [true, true, false, revision, due, due, due, 0n,
        p === usd ? 2n * locked : 0n, 0]);
      assert.equal(await p.reserve(), due);
      assert.equal(await p.actor.icrc1_total_supply(), due + await p.balance(alice) + await p.balance(bo));
    }
    assert.deepEqual(await histories(), before);
    await pic.tick(8);
    return count;
  }

  async function change(owner, parent, price, code, compact) {
    const args = [parent.key, parent.key + 1n, lot, price, 0n];
    const label = compact ? 'compact' : code ? 'refused' : 'placed';
    const {reply, receipt} = await measure(label, owner, args);
    const result = {code, cancelled: true, placed: !code};
    assert.deepEqual({...reply}, result);
    assert.ok(receipt.when_ns > 0n);
    assert.deepEqual({...receipt}, {...result, key: args[1], rule: 1, old_key: parent.key,
      asset: btc, side: 0, amount: lot, price, deadline_ns: 0n, revision: ++revision, when_ns: receipt.when_ns});
    requests.push({owner, args, reply, receipt});
    close(parent);
    const [old, successor] = await call(owner, 'order_status', args.slice(0, 2));
    assert.deepEqual({...old.some.order}, parent);
    if (code) {
      assert.equal(successor, null);
      await balances(owner);
      return;
    }
    const next = await remember(owner, args[1], price);
    assert.deepEqual({...successor.some.order}, next);
    assert.equal(next.created_ns, receipt.when_ns);
    await balances(owner, next.held);
    return next;
  }

  await audit();
  for (let i = 0; i < 128; i++) {
    // Both owners reuse numeric keys. Different prices bind each receipt
    // to its actual owner. All 256 outcomes must survive two compactions.
    const owner = i % 2, key = 1n + 3n * BigInt(Math.floor(i / 2));
    assert.equal(await bid(owner, key, 2n * lot), 0);
    ++revision;
    const parent = await remember(owner, key, 2n * lot);
    await pic.tick(8); // drain unrelated setup work from the ordinary order
    const compact = head === 128n || head === 254n;
    const next = await change(owner, parent, (3n + BigInt(owner)) * lot, 0, compact);
    if (compact) {
      archivedThrough = next.id - 1n;
      compactedAt.push(integer(next.id));
    }
    // A 20.02 or 21.021 bid is unaffordable even after cancelling its
    // parent. Spending the customer's segregated pool would make it fit.
    await change(owner, next, (20n + BigInt(owner)) * lot, 6, false);
    if (compact || i === 0 || i === 127) await audit();
  }
  assert.deepEqual(compactedAt, [129, 255]);
  for (const owner of [0, 1]) {
    const r = await call(owner, 'return_pool_cash', 906n, BigInt(owner + 1), segregated);
    assert.deepEqual([r.code, r.op, r.wallet_after, r.cash_after, r.revision], [0, 3, free + segregated, 0n, ++revision]);
  }
  returned = true;
  await audit();
  // Previously refused bids are now affordable. An exact retry is still
  // the old result and a changed price conflicts, even after archival.
  for (const round of [0, 1, 62, 63, 64, 65, 125, 127]) {
    for (const j of [0, 1]) {
      const {owner, args, reply, receipt} = requests[round * 2 + j];
      // Measure a cold query before the update checks warm this key.
      assert.deepEqual((await measure('lookup', owner, args)).reply, receipt);
      const replay = await measure('replay', owner, args);
      assert.deepEqual([replay.reply, replay.receipt], [reply, receipt]);
      const changed = [...args];
      changed[3] += lot;
      const conflict = await measure('conflict', owner, changed);
      assert.deepEqual({...conflict.reply}, {code: 10, cancelled: false, placed: false});
      assert.deepEqual(conflict.receipt, receipt);
      const old = 10_000n + args[0], key = 20_000n + args[1];
      const absent = [old, key, lot, args[3], 0n];
      const missing = await measure('missing', owner, absent);
      const reject = await measure('preflight', owner, absent);
      assert.deepEqual({...reject.reply}, {code: 8, cancelled: false, placed: false});
      assert.deepEqual({...reject.receipt}, {code: 0, cancelled: false, placed: false, key, rule: 0,
        old_key: 0n, asset: 0, side: 0, amount: 0n, price: 0n, deadline_ns: 0n, revision: 0n, when_ns: 0n});
      assert.deepEqual(missing.reply, reject.receipt);
    }
  }
  for (const {owner, args, receipt} of requests) assert.deepEqual(await call(owner, lookup, args[1]), receipt);
  const archived = await audit();
  const result = {journey: 'R-10', owners: 2, placed: requests.filter(r => r.reply.placed).length,
    refused: requests.filter(r => !r.reply.placed).length, retained: requests.length, head: integer(head),
    archived, compactedAt, finalFreeEach: String(free + segregated), heldEach: String(held),
    lockedEach: String(locked), reserve: String(2n * deposit), unchangedLedgers: peers.length,
    revision: String(revision), pageBytes: 65536, columns, windows, instructions};
  console.log(JSON.stringify(result));
  return result;
}
