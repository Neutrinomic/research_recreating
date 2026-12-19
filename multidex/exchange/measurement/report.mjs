// Aggregate only fully verified installs with identical app, profile binary,
// scenario, fixture, and ledger hashes. Do not mix profiled and ordinary time.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {cpus, arch, platform, availableParallelism} from 'node:os';
import {join} from 'node:path';

const directory = process.argv[2];
const read = file => readFileSync(join(directory, file), 'utf8').trim();
const first = read('inputs.sha256').split('\n').map(line => line.split(/\s+/, 2));
const inputs = Object.fromEntries(first.map(([digest, file]) => [file, digest]));
const round = value => Math.round(value * 1000) / 1000;
const sorted = a => [...a].sort((a, b) => a - b);
const percentile = (a, p) => round(sorted(a)[Math.ceil(a.length * p) - 1]);
const sum = a => a.reduce((x, y) => x + y, 0);
const latency = samples => {
  const values = samples.map(r => r.ms);
  return {count: values.length, p50Ms: percentile(values, .50), p95Ms: percentile(values, .95)};
};
const group = (runs, key) => runs.flatMap(r => r[key].replies);
const timed = [], profiles = [], funding = [], collisions = [], capacity = [], sweep = [];
let identity;
function load(seats, width, trial) {
  const prefix = seats + '-' + width + '-' + trial + '/';
  const r = JSON.parse(read(prefix + 'load.json'));
  const check = JSON.parse(read(prefix + 'test.json'));
  assert.equal(check.status, 'PASS');
  assert.ok(check.assertionsPassed);
  assert.equal(check.scenario.sha256, inputs['test/load.mjs']);
  assert.equal(check.artifact.sha256, first[0][0]);
  assert.equal(check.installedWasmSha256, r.wasm);
  assert.equal(check.pocketIc.sha256, r.profiler);
  const versions = {wasm: r.wasm, profiler: r.profiler, ledger: r.ledger, node: r.node};
  identity ??= versions;
  assert.deepEqual(identity, versions);
  assert.deepEqual([r.seats, r.width, r.profile], [seats, width, trial === 'profile']);
  assert.equal(r.sustained, trial === 'sustained');
  if (r.sustained) {
    const {total, proof, stream} = r.results;
    assert.deepEqual([total.count, total.completed, total.fills, total.refused, total.timeouts, total.undrained],
      [1152, 1152, 576, 0, 0, 0]);
    assert.deepEqual([proof.orders, proof.fills, proof.cancellations, proof.reconciledLedgers], [1152, 576, 0, 5]);
    assert.deepEqual(proof.receipts, Array(12).fill(96));
    assert.equal(stream.length, 192);
    assert.ok(stream.every(b => b.replies.length === 6 && b.replies.every(row => row.code === 0)));
    assert.deepEqual([r.extra.pages, r.extra.lastOrderId], [6, 1152]);
    assert.ok(r.extra.replayedOrderId >= 7 && r.extra.replayedOrderId <= 12);
    return r;
  }
  assert.equal(r.results.proof.fills, 48);
  assert.equal(r.results.total.completed, 96);
  assert.equal(r.results.total.timeouts + r.results.total.undrained, 0);
  assert.equal(r.final.fills, 78);
  assert.equal(r.final.orders, 128);
  assert.equal(r.final.cancellations, 1);
  assert.equal(r.final.reconciledLedgers, 5);
  assert.deepEqual(r.full.replies.map(r => r.code), Array(6).fill(7));
  assert.deepEqual(r.rollover, {resting: 128, released: 1, resumedId: 257});
  return r;
}

for (const seats of [2, 12]) {
  const pulls = [], withdrawals = [];
  for (const width of [1, 6]) {
    const runs = [1, 2, 3].map(trial => load(seats, width, trial));
    const trials = runs.map(r => r.results.total);
    const samples = runs.flatMap(r => r.results.stream.flatMap(batch => batch.replies));
    const seconds = sum(trials.map(t => t.ms)) / 1000;
    const completed = sum(trials.map(t => t.completed));
    const fills = sum(trials.map(t => t.fills));
    const cycles = sum(runs.map(r => r.results.cycleDelta));
    const early = runs.flatMap(r => r.results.stream.slice(0, 12 / width).flatMap(b => b.replies));
    const late = runs.flatMap(r => r.results.stream.slice(-12 / width).flatMap(b => b.replies));
    assert.equal(samples.length, completed);
    timed.push({seats, width, ...latency(samples), completed, fills,
      refused: sum(trials.map(t => t.refused)), timeouts: sum(trials.map(t => t.timeouts)),
      undrained: sum(trials.map(t => t.undrained)), maxRounds: Math.max(...trials.map(t => t.maxRounds)),
      firstWave: latency(early), lastWave: latency(late), cyclesPerUpdate: round(cycles / completed),
      seconds: round(seconds), updatesPerSec: round(completed / seconds),
      fillsPerSec: round(fills / seconds), trialUpdatesPerSec: trials.map(t => round(t.updatesPerSec))});
    pulls.push(...runs.flatMap(r => r.funding.times));
    withdrawals.push(...runs.map(r => r.payout));
    collisions.push(...group(runs, 'contention'));
    capacity.push(...group(runs, 'full'));
    sweep.push(...group(runs, 'sweep'));
  }
  for (const [kind, samples] of [['pull', pulls], ['withdraw', withdrawals]]) {
    funding.push({seats, kind, ...latency(samples), maxPolls: Math.max(...samples.map(p => p.poll)),
      cyclesPerPayment: round(sum(samples.map(p => p.cycleDelta)) / samples.length)});
  }
  const run = load(seats, 1, 'profile');
  const traces = {};
  for (const [label, {server, pageBytes, rows}] of Object.entries(run.traces)) {
    assert.equal(server, run.profiler);
    assert.equal(pageBytes, 65536);
    traces[label] = rows.map(r => ({
      entry: r.entry, instructions: r.instructions, pageInstructions: r.pageInstructions,
      callPerform: r.callPerform, heapPages: r.heapPages, stablePages: r.stablePages,
      touched: r.heapTouched, dirty: r.heapDirty,
      truncated: [r.diagnosticTruncation, r.stackTruncation, r.originTruncation],
    }));
  }
  profiles.push({seats, traces});
}
function decisions(samples) {
  const codes = {};
  for (const row of samples) codes[row.code] = (codes[row.code] ?? 0) + 1;
  return {...latency(samples), codes};
}

const rolling = load(12, 6, 'sustained');
const sustained = {
  seats: rolling.seats, width: rolling.width, ...rolling.results.total,
  firstWave: rolling.results.firstWave, lastWave: rolling.results.lastWave,
  cyclesPerUpdate: round(rolling.results.cycleDelta / rolling.results.total.completed),
  proof: rolling.results.proof, ...rolling.extra, payout: rolling.payout,
};
const evidence = {
  identity, inputs, tools: read('versions').split('\n'),
  host: {platform: platform(), arch: arch(), cpu: cpus()[0].model, availableParallelism: availableParallelism()},
  timed, sustained, funding, collisions: decisions(collisions), capacity: decisions(capacity),
  sweep30: decisions(sweep), profiles,
};
const path = join(directory, 'summary.json');
writeFileSync(path, JSON.stringify(evidence, null, 2) + '\n', {flag: 'wx'});
console.log('Verified summary saved in ' + path);
