export {args} from "./chunked.mjs";
// cdk-rsx test --artifact ... --scenario test/benchmark.mjs --output ...
// For a separate, one-trade instruction capture also set
// POCKET_IC_MEMORY_ACCESS_VIEWER_PORT and RANGESWAP_PROFILE_DIR (fresh absolute path).
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {arch, availableParallelism, cpus, platform, release} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, named, intent, setup, waitFor} from './rehearse.mjs';

const PULL = 2, FILLED = 2, REFUNDED = 3, UNKNOWN = 3, PAID = 4;
const INITIAL = 500_000n;
const now = () => performance.now();
const round = value => Number(value.toFixed(3));
const sum = values => values.reduce((a, b) => a + b, 0);

function distribution(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  const rank = q => round(sorted[Math.ceil(n * q) - 1]);
  return n ? {n, p50: rank(.5), p95: rank(.95)} : {n};
}

// Each run starts with a new market and new ledgers. Even histories of
// token1/token0 pairs leave the same Q96 price and no outstanding payments.
const single = {width: 1, history: 4, waves: 32, amount: 100n, delay: 0};
const cases = [
  {...single, name: 'single'},
  {...single, name: 'history', history: 64},
  {...single, name: 'pair', width: 2, waves: 16},
  {...single, name: 'burst', width: 8, waves: 4},
  {...single, name: 'delayed', delay: 255},
  {...single, name: 'recovery', delay: 255, loseOutputReply: true},
  {...single, name: 'partial', amount: 8000n, history: 1, waves: 20},
  {...single, name: 'fullOnly', amount: 4000n, waves: 20},
];

async function snapshot({pic, sender}, f) {
  const result = {};
  const metrics = IDL.Record({wasm_memory_size: IDL.Nat, stable_memory_size: IDL.Nat});
  const response = IDL.Record({
    cycles: IDL.Nat, memory_metrics: metrics, module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)),
  });
  for (const [name, id] of Object.entries({pool: f.canisterId, token0: f.token0.id, token1: f.token1.id})) {
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender, method: 'canister_status',
      targetSubnetId: await pic.getCanisterSubnetId(id),
      arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: id}]),
    });
    const [{cycles, memory_metrics: memory, module_hash: [hash]}] = IDL.decode([response], reply);
    result[name] = {
      wasm: Buffer.from(hash).toString('hex'), cycles,
      heapBytes: memory.wasm_memory_size, stableBytes: memory.stable_memory_size,
    };
  }
  const {tick, records} = await f.desk('metadata');
  const {count} = await f.desk('activity_status');
  return {...result, tick, records, fills: count};
}

function costs(before, after) {
  const changes = {};
  for (const name of ['pool', 'token0', 'token1']) {
    const a = before[name], b = after[name];
    assert.equal(a.wasm, b.wasm);
    changes[name] = {
      cyclesDebited: a.cycles - b.cycles,
      heapGrowthBytes: b.heapBytes - a.heapBytes,
      stableGrowthBytes: b.stableBytes - a.stableBytes,
    };
  }
  return changes;
}

// The burst submits identical terms from independent wallets. The ledger
// may choose any ordering. At widths 1, 2 and 8 the expected output multiset
// is exact. Each rightward 99-atom curve step yields 98. On the way back,
// the last rounded step to Q yields 98 and the others each yield 99.
function checkEconomics(batch, f) {
  const {zero_for_one: left, amount, partial} = batch[0].request;
  const input = Number(!left), out = 1 - input;
  const inFee = f.tokens[input].fee, outFee = f.tokens[out].fee;
  const refundOnly = !partial && amount === 4000n;
  const expected = refundOnly ? [0n, 0n, 0n]
    : !partial ? [100n, 98n, 1n]
    : amount === 4000n ? [3015n, 2995n, 10n]
    // At 8,000 the trade reenters at one initialized tick and exits at
    // the other. Leftward execution rounds separately on both sides of Q.
    : left ? [6021n, 5999n, 20n] : [6019n, 5999n, 19n];
  const [used, gross, fee] = expected;
  const residual = amount - used;
  const outputs = batch.map(t => t.op.gross).sort((a, b) => Number(a - b));
  assert.deepEqual(outputs, batch.map((_, i) => gross + (left && i ? 1n : 0n)));
  for (const {request, op, trader, quote} of batch) {
    if (batch.length === 1) {
      assert.deepEqual([quote.used, quote.gross, quote.fee], refundOnly ? [3015n, 2995n, 10n] : expected);
    }
    assert.deepEqual([op.id, op.settled, op.decision, op.used, op.fee],
      [request.id, true, refundOnly ? REFUNDED : FILLED, used, fee]);
    if (partial) assert.equal(op.tick, left ? -887272 : 887271);
    assert.deepEqual([op.funding.state, op.funding.gross, op.funding.fee], [PAID, amount + inFee, inFee]);
    assert.equal(typeof op.funding.block?.some, 'bigint');
    for (const [leg, value, charge] of [[op.output, op.gross, outFee], [op.refund, residual, inFee]]) {
      assert.equal(leg.state, value ? PAID : 0);
      if (value) {
        assert.deepEqual([leg.gross, leg.fee], [value, charge]);
        assert.equal(typeof leg.block?.some, 'bigint');
      }
    }
    // Includes both approval and pull fees plus a refund fee when needed.
    trader.wallet[input] -= amount + 2n * inFee;
    if (residual) trader.wallet[input] += residual - inFee;
    if (op.gross) trader.wallet[out] += op.gross - outFee;
    f.vault[input] += used;
    f.vault[out] -= op.gross;
  }
}

async function audit(f) {
  for (const trader of f.traders) {
    const b = await trader.desk('balances');
    assert.deepEqual([b.high, b.available0, b.available1, b.reserved0, b.reserved1],
      [trader.id, 0n, 0n, 0n, 0n]);
    for (const [i, token] of f.tokens.entries()) {
      assert.equal(await token.balance(trader.owner), trader.wallet[i]);
      assert.equal((await token.allowance(trader.owner)).allowance, 0n);
    }
  }
  for (const [i, token] of f.tokens.entries()) assert.equal(await token.balance(f.canisterId), f.vault[i]);
}

async function prepare(f, spec, left) {
  const {amount, width, delay, loseOutputReply} = spec;
  const input = f.tokens[Number(!left)], output = f.tokens[Number(left)];
  const batch = [];
  for (const trader of f.traders.slice(0, width)) {
    const request = intent(++trader.id, PULL, amount, {
      expires: f.expires, zero_for_one: left, partial: spec.name === 'partial',
    });
    const start = now();
    const quote = await trader.desk('quote', left, amount);
    const quoteMs = now() - start;
    assert.ok(quote.gross > 0n);
    const approvalStart = now();
    await input.approve(trader.owner, amount + input.fee);
    batch.push({request, trader, quote, quoteMs, approvalMs: now() - approvalStart});
  }
  if (delay) await output.delay(delay);
  if (loseOutputReply) await output.fault(2);
  return batch;
}

// Submit all tickets before driving a single PocketIC round. Poll each
// outstanding request once per pass so the order of callbacks is free.
async function execute(f, batch, spec) {
  const {pic, canisterId, submit} = f;
  const start = now();
  for (const t of batch) {
    t.start = now();
    const payload = submit.encodeRequest([t.request]);
    t.bytes = payload.length;
    t.ticket = await pic.client.submitCall({canisterId, sender: t.trader.owner, method: submit.methodName, payload});
  }
  const submitted = now();
  for (const t of batch) {
    const reply = await pic.client.awaitCall(t.ticket);
    assert.equal(submit.decodeResponse(new Uint8Array(reply.body)), 0, 'admission refused');
    t.admissionMs = now() - t.start;
  }
  const active = new Set(batch);
  let peakPending = 0, polls = 0;
  for (let poll = 0; poll < 160 && active.size; ++poll) {
    for (const t of active) {
      const {id} = t.request;
      const op = await t.trader.desk('operation', id);
      const seen = now();
      ++polls;
      assert.equal(op.id, id);
      if (op.funding.state === PAID) t.fundingReceiptMs ??= seen - t.start;
      if (op.decision > 1) t.commitMs ??= seen - t.start;
      if (op.output.state === UNKNOWN && !t.recovering) {
        assert.ok(spec.loseOutputReply && !op.settled);
        t.recovering = seen;
        assert.equal(await t.trader.desk('reconcile', id, 1), true);
      }
      if (op.settled) {
        t.op = op;
        t.settlementMs = seen - t.start;
        if (t.recovering) t.recoveryMs = seen - t.recovering;
        assert.equal(Boolean(t.recovering), Boolean(spec.loseOutputReply));
        active.delete(t);
      }
    }
    peakPending = Math.max(peakPending, active.size);
    if (active.size) await pic.tick(2);
  }
  const end = now();
  assert.equal(active.size, 0, 'settlement timeout after 160 polling passes');
  checkEconomics(batch, f);
  return {elapsed: end - start, drain: end - submitted, peakPending, polls};
}

async function fixture(ctx, spec, fresh) {
  const f = await setup(ctx, {fresh});
  f.submit = ctx.baseline.wire.submit;
  f.tokens = [f.token0, f.token1];
  f.vault = [2996n, 2996n];
  f.traders = [];
  for (let i = 0; i < spec.width; ++i) {
    const owner = i ? named('benchmark-' + i) : alice;
    for (const token of f.tokens) await token.mint(owner, INITIAL);
    f.traders.push({owner, desk: f.as(owner), id: 0n, wallet: [INITIAL, INITIAL]});
  }
  const partial = spec.name === 'partial';
  const warmup = partial ? {...spec, amount: 4000n} : single;
  for (let i = 0; i < spec.history; ++i) {
    const [t] = await prepare(f, warmup, partial || i % 2 === 1);
    assert.equal(await t.trader.desk('submit', t.request), 0);
    t.op = await waitFor(f.pic, t.trader.desk, t.request.id);
    checkEconomics([t], f);
  }
  return f;
}

async function ordinary(ctx, spec, fresh) {
  const f = await fixture(ctx, spec, fresh);
  const before = await snapshot(ctx, f);
  assert.equal(before.pool.wasm, ctx.baseline.wasmSha256);
  assert.equal(before.fills, BigInt(spec.history));
  const trades = [], waves = [], partialTicks = [];
  if (spec.name === 'partial') partialTicks.push(before.tick);
  const start = now();
  for (let i = 0; i < spec.waves; ++i) {
    const batch = await prepare(f, spec, i % 2 === 1);
    waves.push(await execute(f, batch, spec));
    trades.push(...batch);
    if (spec.name === 'partial') {
      assert.equal(batch.length, 1);
      const from = partialTicks.at(-1), to = batch[0].op.tick;
      // This fixture has exactly two initialized boundaries. Each measured
      // swap must span both, even if the ending tick over 20 waves is flat.
      assert.deepEqual([from, to], i % 2 ? [887271, -887272] : [-887272, 887271]);
      partialTicks.push(to);
    }
  }
  const wall = now() - start;
  const after = await snapshot(ctx, f);
  await audit(f);
  const elapsed = sum(waves.map(w => w.elapsed));
  const submitted = spec.width * spec.waves;
  const settled = trades.filter(t => t.op.settled).length;
  const fills = trades.filter(t => t.op.decision === FILLED).length;
  assert.equal(after.fills - before.fills, BigInt(fills));
  const latencyMs = {};
  for (const key of ['quoteMs', 'approvalMs', 'admissionMs', 'fundingReceiptMs', 'commitMs', 'settlementMs', 'recoveryMs']) {
    latencyMs[key] = distribution(trades.map(t => t[key]).filter(Number.isFinite));
  }
  return {
    ...spec, submitted, settled, fills, refunded: settled - fills, timeouts: submitted - settled,
    statusQueries: sum(waves.map(w => w.polls)),
    admissionRefusals: submitted - trades.length, submitBytes: distribution(trades.map(t => t.bytes)),
    latencyMs, waveDrainMs: distribution(waves.map(w => w.drain)),
    startBacklog: 0, peakObservedPending: Math.max(...waves.map(w => w.peakPending)), endBacklog: submitted - settled,
    partialTicks,
    initializedTickCrossings: partialTicks.slice(1).reduce((total, to, i) =>
      total + [-60, 60].filter(t => (partialTicks[i] < t) !== (to < t)).length, 0),
    submitToSettlementMs: round(elapsed), settledOperationsPerSecond: round(1000 * settled / elapsed),
    filledSwapsPerSecond: round(1000 * fills / elapsed), wallMs: round(wall),
    offeredPerWallSecond: round(1000 * submitted / wall), before, after, costs: costs(before, after),
  };
}

async function capture(ctx, directory) {
  const port = Number(process.env.POCKET_IC_MEMORY_ACCESS_VIEWER_PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535 && isAbsolute(directory));
  await mkdir(directory, {mode: 0o700});
  const f = await fixture(ctx, single, false);
  const batch = await prepare(f, single, false);
  const api = 'http://127.0.0.1:' + port + '/api' + f.pic.client.instancePath + '/canisters/' + f.canisterId.toText();
  const request = async (path, body) => {
    const res = await fetch(api + path, body && {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    });
    assert.ok(res.ok, 'PocketIC viewer ' + path + ' failed with HTTP ' + res.status);
    return res.json();
  };
  assert.equal((await request('/profile', {max_executions: 64})).tracing, true);
  try {
    await execute(f, batch, single);
  } finally {
    await request('/stop', {});
  }
  const summary = await request('/summary?top=64');
  const options = {flag: 'wx', mode: 0o600};
  await writeFile(join(directory, 'summary.json'), JSON.stringify(summary), options);
  const raw = await f.pic.client.post('/read/get_memory_access_trace', {
    canister_id: Buffer.from(f.canisterId.toUint8Array()).toString('base64'),
  });
  await writeFile(join(directory, 'trace.json.gz'), gzipSync(JSON.stringify(raw)), options);
  await audit(f);
  assert.equal(raw.truncated || raw.dropped_instructions_incomplete, false);
  assert.equal(BigInt(raw.dropped_executions) + BigInt(raw.dropped_instructions), 0n);
  assert.equal(Number(summary.executions), raw.executions.length);
  assert.ok(raw.executions.length > 0 && raw.executions.length <= 64);
  let query = 0n, replicated = 0n;
  for (const e of raw.executions) {
    assert.equal(e.module_hash, ctx.baseline.wasmSha256);
    assert.ok(e.attempt.instructions_available && e.instruction_profile);
    if (e.api_type === 'non replicated query') query += BigInt(e.instructions);
    else replicated += BigInt(e.instructions);
  }
  assert.equal(query + replicated, BigInt(summary.instructions.total));
  return {
    history: single.history, settled: 1, width: 1, amount: single.amount,
    poolExecutions: summary.executions, poolQueryInstructions: query,
    poolReplicatedInstructions: replicated, pages: summary.pages, outcomes: summary.outcomes,
    truncatedDetails: raw.executions.filter(e => e.detail_truncated || e.instruction_profile.truncated).length,
    profilerSha256: summary.server_binary_hash,
  };
}

export async function seed(ctx) {
  const directory = process.env.RANGESWAP_PROFILE_DIR;
  const catalog = await fetch(ctx.pic.client.serverClient.baseUrl + '/computation_catalog');
  // Standard PocketIC builds can still run the ordinary workload. The
  // cdk-rsx test report independently records the digest of its executable.
  const server = catalog.ok ? await catalog.json() : {};
  const report = {
    mode: directory ? 'instruction-capture' : 'ordinary',
    pocketIcVersion: server.server_version, pocketIcSha256: server.server_binary_sha256,
    poolWasmSha256: ctx.baseline.wasmSha256,
    wireDescriptorSha256: createHash('sha256').update(JSON.stringify(ctx.baseline.descriptor)).digest('hex'),
    machine: {platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model,
      parallelism: availableParallelism(), node: process.version},
    seed: {tick: 0, liquidity: 1_000_000, range: [-60, 60], feePpm: 3000, ledgerFees: [2, 3],
      walletEach: INITIAL, vaultEach: 2996, firstInput: 'token1', order: 'alternate direction per wave'},
  };
  if (directory) {
    report.capture = await capture(ctx, directory);
  } else {
    report.measurement = {
      latency: 'Nearest-rank milliseconds. Funding receipt and decision are first observed by status polls every two ticks.',
      throughput: 'Sum of wave durations from first submission through final settled status. Wall time adds quote, approval and fixture fault controls.',
      drain: 'Time from final ticket submitted to last settlement observed. Pending counts sampled after each poll pass.',
      costs: 'Canister status deltas across measured waves, including ledger approvals and fault controls. Activity forwarding disabled.',
      delay: 'Output ledger self-calls after commit. Recovery also loses the reply and reconciles the saved receipt.',
    };
    report.runs = [];
    for (const spec of cases) report.runs.push(await ordinary(ctx, spec, report.runs.length > 0));
  }
  console.log('RANGESWAP_BENCHMARK ' + JSON.stringify(report, (_, v) => typeof v === 'bigint' ? String(v) : v));
}
