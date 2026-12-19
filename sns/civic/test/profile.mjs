// Disposable load-test installation only. Seeded neurons bypass the sale.
// All calls after seeding use the regular generated governance methods.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {encodeAwaitCanisterCallRequest} from '@dfinity/pic/dist/pocket-ic-client-types.js';
import {setup, DAY} from './harness.mjs';

const directory = process.env.CIVIC_PROFILE_DIR ??
  fileURLToPath(new URL('../target/profile', import.meta.url));
const json = (v, indent) => JSON.stringify(v, (_, x) => typeof x === 'bigint' ? String(x) : x, indent);
const clock = () => performance.now();
const motion = {tag: 'Motion', value: null};
const page = 128;
const burst = 100;

function distribution(values) {
  assert.ok(values.length);
  const a = [...values].sort((a, b) => a - b);
  const percentile = p => a[Math.ceil(a.length * p) - 1];
  return {samples: a.length, p50: percentile(.50), p95: percentile(.95), max: a.at(-1),
          total: a.reduce((x, y) => x + y, 0)};
}

// Balance deltas include the actual canister debits in this local interval.
// Query costs and updates are measured separately. No cycle transfers occur.
async function status({pic, sender, config: {governance: canisterId}}) {
  const reply = await pic.client.updateCall({
    canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId}, sender,
    method: 'canister_status',
    payload: new Uint8Array(IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}])),
  });
  const [s] = IDL.decode([IDL.Record({
    module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)), cycles: IDL.Nat,
    memory_metrics: IDL.Record({wasm_memory_size: IDL.Nat, stable_memory_size: IDL.Nat}),
  })], reply.body);
  return {wasm: Buffer.from(s.module_hash[0]).toString('hex'), cycles: s.cycles,
          heapBytes: s.memory_metrics.wasm_memory_size, stableBytes: s.memory_metrics.stable_memory_size};
}

async function publish(env, proposer, count) {
  const send = (method, ...args) => env.call('governance', proposer, method, ...args);
  const start = clock();
  const id = await send('propose', 'Community work programme', motion);
  const admitted = clock();
  let cursor = 0n;
  const pages = [];
  while (cursor < count) {
    const before = clock();
    const next = await send('continue_roll', id, cursor);
    pages.push(clock() - before);
    assert.equal(next, BigInt(Math.min(count, Number(cursor) + page)));
    cursor = next;
  }
  return {id, pages, elapsed: clock() - start, admission: admitted - start};
}

// Submit the whole burst before the first tick. Poll every outstanding
// ticket after each shared round. Using awaitCall per voter adds 100 ticks.
async function votes(env, wire, id) {
  const {pic, config: {governance: canisterId}, buyers} = env;
  const method = wire.vote;
  const payload = method.encodeRequest([id, true]);
  const pending = new Map();
  const latencies = [];
  const start = clock();
  for (const sender of buyers.slice(16, 16 + burst)) {
    const at = clock();
    const ticket = await pic.client.submitCall({canisterId, sender, method: method.methodName, payload});
    pending.set(encodeAwaitCanisterCallRequest(ticket), at);
  }
  const submitted = clock();
  assert.equal(pending.size, burst);
  const backlog = [pending.size];
  for (let round = 0; pending.size && round < 100; round++) {
    await pic.tick();
    for (const [messageId, at] of pending) {
      const result = await pic.client.ingressStatus({messageId});
      if (!result) continue;
      const decoded = method.decodeResponse(new Uint8Array(result.body));
      assert.ok('ok' in decoded, decoded.err);
      latencies.push(clock() - at);
      pending.delete(messageId);
    }
    backlog.push(pending.size);
  }
  const end = clock();
  assert.equal(pending.size, 0, 'vote burst did not drain within 100 rounds');
  return {completed: latencies.length, backlog, latencyMs: distribution(latencies),
          completionsPerSecond: burst * 1000 / (end - start), submissionMs: submitted - start,
          drainMs: end - submitted, voteRequestBytes: payload.length, timeouts: 0, unexpectedRefusals: 0};
}

// Collect an additional proposal and burst, *outside* wall-clock sampling.
// Enable the expensive origin instrumentation only for the first page,
// admission, and the first vote. The remaining executions still record
// instructions and accessed pages using the profiler's lightweight mode.
async function diagnostics(env, wire, count) {
  const {pic, buyers, config: {governance}, call} = env;
  const query = (name, ...args) => call('governance', buyers[0], name, ...args);
  const post = (path, fields = {}) => pic.client.post(path, {
    canister_id: Buffer.from(governance.toUint8Array()).toString('base64'), ...fields,
  });
  const start = max_executions => post('/update/start_instruction_profiling',
    {max_executions, read_mask: false, write_mask: false});
  await start(2);
  try {
    const {id} = await publish(env, buyers[0], count);
    await start(1);
    await votes(env, wire, id);
    const rows = await query('ballots', id, 0n, page);
    assert.equal(rows.length, page);
    assert.equal(rows.filter(b => b.vote === 1).length, 101);
    await assert.rejects(call('governance', buyers[16], 'vote', id, true), /already voted/);
  } finally {
    await post('/update/stop_memory_access_tracing');
  }
  const trace = await post('/read/get_memory_access_trace');
  trace.canister_id = governance.toText();
  const file = count + '-trace.json.gz';
  await writeFile(join(directory, file), gzipSync(json(trace)));
  const coverage = {originMapTruncated: Object.values(trace.modules).some(m => m.origin_map_truncated),
    truncated: trace.truncated, dropped: Number(trace.dropped_executions),
    droppedInstructions: Number(trace.dropped_instructions), executions: trace.executions.length,
    partial: trace.executions.filter(e => e.detail_truncated || !e.attempt?.instructions_available).length,
    profiles: trace.executions.filter(e => e.instruction_profile).length};
  assert.ok(!coverage.originMapTruncated && !coverage.truncated && !coverage.dropped &&
    !coverage.droppedInstructions && !coverage.partial && coverage.profiles === 3,
    'incomplete instruction capture ' + json(coverage));
  const select = name => trace.executions.filter(e => e.function.endsWith(' ' + wire[name].methodName));
  const charges = rows => distribution(rows.map(e => Number(e.instructions)));
  const pages = select('continue_roll');
  const ballots = select('ballots');
  const voting = select('vote');
  assert.equal(pages.length, Math.ceil(count / page));
  assert.equal(voting.length, burst + 1);
  assert.equal(ballots.length, 1);
  assert.equal(select('propose').length, 1);
  const instructions = {
    publication: charges([...select('propose'), ...pages]).total,
    rollPage: charges(pages), vote: charges(voting.slice(0, burst)),
    refusedVote: Number(voting.at(-1).instructions), ballotQuery: Number(ballots[0].instructions),
  };
  return {file, profilerHash: trace.server_binary_hash, coverage, instructions};
}

async function workload(ctx, count) {
  const env = await setup(ctx, {count, profile: true});
  const {buyers, call, advance, config} = env;
  const read = (method, ...args) => call('governance', buyers[0], method, ...args);
  assert.equal((await read('stats')).neurons, BigInt(count));
  const before = await status(env);
  assert.equal(before.wasm, ctx.baseline.wasmSha256);
  const proposals = [];
  for (const proposer of buyers.slice(0, 16)) {
    proposals.push(await publish(env, proposer, count));
  }
  const built = await status(env);
  assert.equal((await read('stats')).open, 16n);
  const {id} = proposals[0];
  const queries = [];
  for (const proposal of proposals) {
    const start = clock();
    const rows = await read('ballots', proposal.id, 0n, page);
    queries.push(clock() - start);
    assert.equal(rows.length, page);
    assert.equal(rows.at(-1).id, BigInt(page));
  }
  const beforeVotes = await status(env);
  const voting = await votes(env, ctx.baseline.wire, id);
  const afterVotes = await status(env);
  const proposal = (await read('proposal', id)).some;
  assert.equal(proposal.supporters, 101n);
  assert.equal(proposal.status, 'Open');
  const blocked = clock();
  await assert.rejects(call('governance', buyers[16], 'vote', id, false), /already voted/);
  const refusalMs = clock() - blocked;
  assert.equal((await read('proposal', id)).some.yes, proposal.yes);

  // The timer may already have finalized one of the motions on the jump.
  // Time the entire close, including any idempotent finalizations.
  const closing = clock();
  await advance(5n * DAY);
  for (const {id} of proposals) await read('finalize', id);
  const closeMs = clock() - closing;
  assert.equal((await read('stats')).open, 0n);
  const first = (await read('proposal', id)).some;
  assert.equal(first.status, first.yes * 100n >= first.total * 3n ? 'Adopted' : 'Rejected');
  const diagnostic = await diagnostics(env, ctx.baseline.wire, count);
  const result = {count, canister: config.governance.toText(), wasm: before.wasm,
    participantSeedHash: createHash('sha256').update(buyers.map(p => p.toText()).join(',')).digest('hex'),
    publicationMs: distribution(proposals.map(p => p.elapsed)), admissionMs: distribution(proposals.map(p => p.admission)),
    rollPageMs: distribution(proposals.flatMap(p => p.pages)), ballotPageMs: distribution(queries),
    memory: {seededHeap: before.heapBytes, seededStable: before.stableBytes,
      heapGrowth: afterVotes.heapBytes - before.heapBytes, stableGrowth: afterVotes.stableBytes - before.stableBytes},
    cycles: {publishing16: before.cycles - built.cycles, voting100: beforeVotes.cycles - afterVotes.cycles},
    voting, refusalMs, closeMs, closedMotions: proposals.length, firstOutcome: first.status, diagnostic};
  await writeFile(join(directory, count + '-summary.json'), json(result, 2));
  console.log('Civic profile', json(result));
  return result;
}

export async function profile(ctx) {
  await mkdir(directory, {recursive: true});
  const results = [];
  for (const count of [1_000, 10_000]) results.push(await workload(ctx, count));
  const summary = {node: process.version, os: process.platform, arch: process.arch, mode: 'load-test', results};
  await writeFile(join(directory, 'summary.json'), json(summary, 2));
  return summary;
}
