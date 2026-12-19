// PocketIC 16.1 RSX profiler adapter. Captures are confined to the instance
// created by cdk-rsx test. No public replica or arbitrary network URL is used.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {gzipSync} from 'node:zlib';

const body = cid => ({canister_id: Buffer.from(cid.toUint8Array()).toString('base64')});
const count = ranges => ranges.reduce((sum,[from,to]) => sum + Number(to) - Number(from), 0);
const asNumber = s => {
  const value = Number(s);
  assert.ok(Number.isSafeInteger(value), 'unsafe profiler integer');
  return value;
};

function reportRow(x) {
  const p = x.instruction_profile;
  assert.ok(p?.ledger.reconciled, 'unreconciled or absent instruction charge ledger');
  assert.equal(p.ledger.unexplained_instructions, '0');
  assert.equal(x.attempt.status, 'completed');
  assert.equal(p.ledger.reported_instructions, x.instructions);
  assert.equal(p.page_details_truncated, false);
  assert.equal(x.detail_truncated, false);
  const api = name => asNumber(p.api_calls.find(c => c.api === name)?.calls ?? '0');
  const pages = key => count(x[key]);
  return {
    entry: x.function, apiType: x.api_type, outcome: x.outcome,
    instructions: asNumber(x.instructions), pageInstructions: asNumber(x.page_access_instructions),
    callPerform: api('call_perform'), callNew: api('call_new'),
    heapPages: asNumber(x.wasm_memory_size), stablePages: asNumber(x.stable_memory_size),
    heapTouched: pages('accessed_pages'), heapDirty: pages('dirty_pages'),
    stableTouched: pages('stable_accessed_pages'), stableDirty: pages('stable_dirty_pages'),
    diagnosticTruncation: p.truncated, stackTruncation: p.stack_details_truncated,
    originTruncation: p.module_origin_map_truncated,
  };
}

export async function capture(ctx, directory, name, action, limit = 16) {
  const {client} = ctx.pic;
  const target = body(ctx.canisterId);
  await client.post('/update/start_instruction_profiling', {...target, max_executions: limit});
  try {
    await action();
  } finally {
    await client.post('/update/stop_memory_access_tracing', target);
  }
  // Preserve the exact response including any large numeric timestamps before
  // pic-js converts JSON to JS numbers. Trace export is performed serially.
  const server = client.serverClient;
  const original = server.request;
  let raw, trace;
  server.request = async function (request) {
    const response = await original.call(this, request);
    if (response.status === 200) {
      const bytes = Buffer.from(await response.clone().arrayBuffer());
      if (bytes.includes('"wasm_page_size"') && bytes.includes('"executions"')) raw = bytes;
    }
    return response;
  };
  try {
    trace = await client.post('/read/get_memory_access_trace', target);
  } finally {
    server.request = original;
  }
  assert.ok(raw?.length);
  writeFileSync(join(directory, name + '.json.gz'), gzipSync(raw, {level: 2}), {flag: 'wx'});
  assert.equal(trace.truncated, false);
  assert.equal(asNumber(trace.dropped_executions), 0);
  assert.equal(asNumber(trace.dropped_instructions), 0);
  assert.equal(trace.dropped_instructions_incomplete, false);
  assert.ok(trace.executions.length && trace.executions.length < limit);
  assert.ok(trace.executions.every(e => e.module_hash === ctx.baseline.wasmSha256));
  const rows = trace.executions.map(reportRow);
  const payment = name === 'pull' || name === 'withdraw';
  for (const row of rows) {
    assert.equal(row.callPerform, row.callNew);
    if (!payment) assert.equal(row.callPerform, 0, 'unexpected exchange call in ' + name);
  }
  if (payment) {
    const sends = rows.filter(r => r.entry === 'canister_update execute_transfer');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].callPerform, 1);
  } else {
    assert.equal(rows.length, 1, 'unexpected execution alongside ' + name);
    assert.equal(rows[0].outcome, 'reply');
  }
  await client.post('/update/clear_memory_access_trace', {
    ...target, expected_server_generation: trace.server_generation,
    expected_trace_generation: trace.trace_generation,
    expected_last_sequence_number: trace.executions.at(-1).sequence_number,
    expected_last_runtime_cost_sequence_number: trace.last_runtime_cost_sequence_number,
  });
  return {server: trace.server_binary_hash, pageBytes: asNumber(trace.wasm_page_size), rows};
}

// The host profile is a separate window. Do not mix the cost of recording
// traces, exporting JSON or converting charge ledgers into measured timings.
export async function systemWindow({pic}, directory, action) {
  const server = pic.client.serverClient.baseUrl;
  assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/);
  const invoke = (...args) => JSON.parse(execFileSync(process.env.POCKET_IC_BIN,
    ['profile', ...args, '--server', server], {encoding: 'utf8', maxBuffer: 128 * 1024 * 1024}));
  const session = invoke('start', '--name', 'exchange-burst', '--memory-detail-interval-ms', '0');
  assert.ok(session.run_id);
  let stop;
  try {
    await action();
  } finally {
    stop = invoke('stop', '--run', session.run_id);
  }
  const summary = invoke('summary', '--run', session.run_id);
  execFileSync(process.env.POCKET_IC_BIN, ['profile', 'export', '--run', session.run_id,
    '--server', server, '--output', join(directory, 'contention.icprofile')]);
  writeFileSync(join(directory, 'system.json'), JSON.stringify({stop, summary}, null, 2), {flag: 'wx'});
  assert.equal(stop.status, 'stopped');
  for (const key of ['dropped_events', 'dropped_metrics', 'dropped_observer_segments', 'dropped_samples']) {
    assert.equal(stop.quality[key], '0', key);
  }
  assert.deepEqual(stop.quality.collector_errors, []);
  return {run: session.run_id, status: stop.status, summary: summary.summary};
}
