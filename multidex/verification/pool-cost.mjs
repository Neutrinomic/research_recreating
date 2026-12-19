// M-01, J-14. Local PocketIC. Profile every pool write through two full
// customer registries and full internal exits. ICRC funding and reserve
// reads happen only outside the windows. Costs here are not subnet TPS.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const owners = [alice, bo], count = 64, step = 10_000_000n;
const held = 4_004_000n, locked = 501_000n, free = BigInt(count) * step;
const deposit = free + held + locked;
const create = 'create_pool', fund = 'fund_pool', release = 'return_pool_cash';
const account = 'pool_account', lookup = 'pool_receipt';
const columns = ['key', 'code', 'poolId', 'revision', 'sent', 'timerSet', 'instructions',
  'pageInstructions', 'heapPages', 'stablePages', 'heapTouched', 'heapDirty', 'stableTouched', 'stableDirty'];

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
  // On this heap-only deployment each first access and each first dirty
  // costs 80,000 instructions per 64 KiB region in the PocketIC tariff.
  assert.deepEqual([pages(x.stable_accessed_pages), pages(x.stable_dirty_pages)], [0, 0]);
  assert.equal(integer(x.page_access_instructions), 80_000 * (pages(x.accessed_pages) + pages(x.dirty_pages)));
  return [sent, api('global_timer_set'), integer(x.instructions), integer(x.page_access_instructions),
    integer(x.wasm_memory_size), integer(x.stable_memory_size), pages(x.accessed_pages),
    pages(x.dirty_pages), pages(x.stable_accessed_pages), pages(x.stable_dirty_pages)];
}

// One call per capture bounds the size of the profiler response.
// Match all physical executions including four later ticks. A callback,
// timer dispatch, dropped row or restarted attempt invalidates the run.
function profile(ctx, windows, instructions) {
  const {baseline, canisterId, pic} = ctx;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const post = (path, args = target) => pic.client.post(path, args);
  return async (label, owner, method, requests) => {
    assert.equal(requests.length, 1);
    const query = method === account || method === lookup;
    const values = [], before = await pic.getCyclesBalance(canisterId);
    let bytes = 0;
    await post('/update/start_instruction_profiling', {...target, max_executions: 12});
    try {
      for (const args of requests) {
        if (method === account) {
          const wire = baseline.wire[method];
          const response = await pic.queryCall({canisterId, sender: owners[owner], method: wire.methodName,
            arg: wire.encodeRequest(args)});
          bytes = response.byteLength;
          values.push(wire.decodeResponse(new Uint8Array(response)));
        } else {
          values.push(await ctx.callAs(owners[owner], baseline, method, ...args));
        }
      }
      await pic.tick(4);
    } finally {
      await post('/update/stop_memory_access_tracing');
    }
    const cycleDelta = integer(before - await pic.getCyclesBalance(canisterId));
    if (!query) assert.ok(cycleDelta > 0);
    const t = await post('/read/get_memory_access_trace');
    if(t.truncated) console.error({method, owner, key: requests[0][0], bytes: t.recorded_bytes,
      details: t.executions.map(x => ({truncated: x.detail_truncated, page: x.instruction_profile.page_details_truncated,
        origin: x.instruction_profile.module_origin_map_truncated, stack: x.instruction_profile.stack_details_truncated}))});
    assert.deepEqual([t.truncated, integer(t.dropped_executions), integer(t.dropped_instructions),
      t.dropped_instructions_incomplete, integer(t.wasm_page_size)], [false, 0, 0, false, 65536]);
    assert.deepEqual(t.executions.map(x => x.function),
      requests.map(() => 'canister_' + (query ? 'query ' : 'update ') + method), label);
    const rows = t.executions.map((x, i) => {
      const r = values[i];
      const row = [integer(r.key ?? 0), r.code, integer(r.pool_id ?? 0), integer(r.revision),
        ...counters(x, baseline.wasmSha256, query, method)];
      assert.equal(row.length, columns.length);
      instructions[label] = (instructions[label] ?? 0) + integer(x.instructions);
      return row;
    });
    windows.push({owner, label, method, bytes, cycleDelta, rows});
    await post('/update/clear_memory_access_trace', {
      ...target, expected_server_generation: t.server_generation, expected_trace_generation: t.trace_generation,
      expected_last_sequence_number: t.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number: t.last_runtime_cost_sequence_number,
    });
    return values;
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  assert.equal(new Set([...owners, canisterId, sender].map(p => p.toText())).size, 4);
  const peers = await installLedgers(ctx), [usd, btc] = peers;
  assert.deepEqual([usd.unit, usd.fee, btc.unit], [1_000_000n, 1_000n, 100_000_000n]);
  const admin = (...args) => ctx.call(baseline, ...args);
  const call = (owner, ...args) => ctx.callAs(owners[owner], baseline, ...args);
  for (const l of peers) assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  const until = await nowNs(pic) + 600_000_000_000n;
  const customers = [];
  for (const [owner, from] of owners.entries()) {
    const block = await usd.push(from, deposit, 900n);
    await checkReceipt(usd, block, {from, to: canisterId, amount: deposit, key: 900n});
    assert.equal(await call(owner, 'claim_push', 0, deposit, 900n, block), 0);
    assert.equal(await call(owner, 'order', 1, 901n, 0, btc.unit, 400_000_000n, 0, 0n), 0);
    assert.equal(await call(owner, 'prepare_withdraw', 0, locked - usd.fee, 902n, until), 0);
    const ticket = await call(owner, 'transfer_status', 902n);
    assert.deepEqual([ticket.status, ticket.amount, ticket.fee], [1, locked - usd.fee, usd.fee]);
    customers.push({ticket, free, pools: [], receipts: new Map()});
  }
  await pic.tick(8);
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const before = await histories();
  let revision = 11n; // 5 ledger bindings, 2 deposits, 2 live bids, 2 withdrawal locks.
  const windows = [], instructions = {};
  const measure = profile(ctx, windows, instructions);
  const one = async (label, owner, method, ...args) => (await measure(label, owner, method, [args]))[0];
  const plain = o => ({...o});

  async function checkAccount(owner, label) {
    const c = customers[owner], actual = await one(label, owner, account);
    assert.deepEqual({...actual, pools: Array.from(actual.pools, plain)},
      {code: 0, revision, free: c.free, held, locked, cash: free - c.free, pools: c.pools});
    const bytes = windows.at(-1).bytes;
    assert.ok(bytes > c.pools.length * 256 && bytes < 32_768);
    const wallet = await call(owner, 'wallet');
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), [
      [c.free, held, locked], ...peers.slice(1).map(() => [0n, 0n, 0n])]);
    assert.deepEqual(await call(owner, 'transfer_status', 902n), c.ticket);
    const [order] = await call(owner, 'order_status', [901n]);
    assert.deepEqual([order.some.order.status, order.some.order.held], [1, held]);
  }
  async function audit() {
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
  }

  function record(owner, method, args, index, reply) {
    const c = customers[owner];
    const pool_id = BigInt(owner * count + index + 1);
    const [key, second, third] = args;
    const op = [create, fund, release].indexOf(method) + 1;
    const amount = method === create ? 0n : third;
    ++revision;
    if (method === create) {
      assert.equal(c.pools.length, index);
      c.pools.push({pool_id, name: second, isolated: third, cash: 0n, revision});
    } else {
      assert.equal(second, pool_id);
      const delta = method === fund ? amount : -amount;
      c.free -= delta;
      c.pools[index].cash += delta;
      c.pools[index].revision = revision;
    }
    const {name, isolated, cash} = c.pools[index];
    assert.ok(c.free >= 0n && cash >= 0n && reply.when_ns > 0n);
    assert.deepEqual({...reply}, {code: 0, op, key, pool_id, name, isolated, amount,
      wallet_after: c.free, cash_after: cash, revision, when_ns: reply.when_ns});
    assert.ok(!c.receipts.has(key));
    c.receipts.set(key, {method, args, reply});
  }

  async function series(label, owner, method, requests) {
    for (const [i, args] of requests.entries()) {
      record(owner, method, args, i, await one(label, owner, method, ...args));
    }
  }
  async function refusal(owner, label, method, args, code) {
    const reply = await one(label, owner, method, ...args);
    assert.deepEqual({...reply}, {code, op: 0, key: args[0], pool_id: 0n, name: '', isolated: false,
      amount: 0n, wallet_after: 0n, cash_after: 0n, revision: 0n, when_ns: 0n});
  }

  await audit();
  for (const owner of [0, 1]) {
    const c = customers[owner];
    await checkAccount(owner, 'empty');
    // Equal names and request keys across owners. Distinct local positions
    // share 63 Unicode scalars and differ only in the final four bytes.
    const creates = Array.from({length: count}, (_, i) => {
      const name = '🪙'.repeat(63) + String.fromCodePoint(0x1f600 + i);
      assert.equal(Buffer.byteLength(name), 256);
      return [BigInt(i + 1), name, i % 2 !== 0];
    });
    await series('create', owner, create, creates);
    await refusal(owner, 'cap', create, [193n, 'spare', false], 7);
    await refusal(owner, 'unbound', lookup, [193n], 0);
    await series('fund', owner, fund, c.pools.map((p, i) => [BigInt(i + 65), p.pool_id, step]));
    assert.equal(c.free, 0n);
    await refusal(owner, 'over', fund, [194n, c.pools[0].pool_id, step], 6);
  }
  for (const owner of [0, 1]) await checkAccount(owner, 'funded');
  await audit();
  for (const owner of [0, 1]) {
    const c = customers[owner];
    const args = [195n, c.pools.at(-1).pool_id, step - 1n];
    record(owner, release, args, count - 1, await one('partial', owner, release, ...args));
    assert.equal(c.pools.at(-1).cash, 1n);
    await series('return', owner, release, c.pools.map((p, i) => [BigInt(i + 129), p.pool_id, p.cash]));
    assert.equal(c.free, free);
    for (const key of [1n, 64n, 65n, 128n, 129n, 192n, 195n]) {
      const saved = c.receipts.get(key);
      assert.deepEqual(await one('replay', owner, saved.method, ...saved.args), saved.reply);
      assert.deepEqual(await one('lookup', owner, lookup, key), saved.reply);
    }
    await refusal(owner, 'conflict', fund, [65n, c.pools[1].pool_id, step], 10);
  }
  for (const [owner, c] of customers.entries()) {
    assert.equal(c.receipts.size, 193);
    for (const [key, saved] of c.receipts) {
      assert.deepEqual(await call(owner, lookup, key), saved.reply);
    }
    await checkAccount(owner, 'restored');
  }
  await audit();
  const result = {journey: 'M-01', owners: 2, pools: 128, retained: 386, quotaRefusals: 2,
    nameBytes: 256, peakCash: String(2n * free), finalFreeEach: String(free), heldEach: String(held),
    lockedEach: String(locked), reserve: String(2n * deposit), unchangedLedgers: peers.length,
    revision: String(revision), pageBytes: 65536, columns, windows, instructions};
  console.log(JSON.stringify(result));
  return result;
}
