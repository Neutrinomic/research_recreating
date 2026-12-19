// Run with node verification/guard/cost.mjs. Each sample has its own local
// installation. Only matching and admission updates are inside the traces.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {alice, bo, checkReceipt, identity, installLedgers} from '../../exchange/test/ledgers.mjs';

export const args = () => [null];
const price = 100n * 100_000_000n;
const lot = 1_000_000n; // 0.01 ckBTC. At the maker price the gross is 1 test ckUSDC.
const groups = [32, 32, 32, 31];
const gross = 1_000_000n;
const count = 127n;
const makerFee = gross / 2000n, takerFee = gross / 1000n;
const totalFees = count * (makerFee + takerFee);
const amounts = [1_000_000_000n, 200_000_000n, 0n, 0n, 0n];
const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const marks = [price, price / 2n, price, price / 10n];
const integer = value => {
  const x = Number(value);
  assert.ok(Number.isSafeInteger(x) && x >= 0);
  return x;
};

async function measured(ctx, output, who, orders, method, ...params) {
  const {baseline, canisterId, pic} = ctx;
  const post = (path, params = {}) => pic.client.post(path, {
    canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64'), ...params});
  await pic.tick(3);
  await post('/update/start_instruction_profiling', {max_executions: 8});
  let response;
  try {
    response = await ctx.callAs(who, baseline, method, ...params);
    await pic.tick(3);
  } finally {
    await post('/update/stop_memory_access_tracing');
  }
  const trace = await post('/read/get_memory_access_trace');
  assert.deepEqual([trace.truncated, integer(trace.dropped_executions), integer(trace.dropped_instructions),
    trace.dropped_instructions_incomplete, trace.executions.length], [false, 0, 0, false, 1]);
  const [x] = trace.executions, profile = x.instruction_profile;
  assert.deepEqual([x.function, x.module_hash, x.attempt.status, x.disposition.state, x.outcome],
    ['canister_update ' + method, baseline.wasmSha256, 'completed', 'committed', 'reply']);
  assert.deepEqual([x.detail_truncated, profile.page_details_truncated, profile.ledger.reconciled,
    profile.ledger.unexplained_instructions, profile.ledger.reported_instructions],
    [false, false, true, '0', x.instructions]);
  const calls = api => profile.api_calls.filter(x => x.api === api).reduce((n, c) => n + integer(c.calls), 0);
  assert.deepEqual([calls('call_new'), calls('call_perform')], [0, 0]);
  const instructions = integer(x.instructions), pageInstructions = integer(x.page_access_instructions);
  assert.ok(instructions > pageInstructions && pageInstructions > 0);
  writeFileSync(process.env.MDX_COST_PATH + '-' + output.length + '.json.gz', gzipSync(JSON.stringify(trace)));
  output.push({method, orders, instructions, pageInstructions, outboundCalls: calls('call_perform')});
  await post('/update/clear_memory_access_trace', {
    expected_server_generation: trace.server_generation, expected_trace_generation: trace.trace_generation,
    expected_last_sequence_number: x.sequence_number,
    expected_last_runtime_cost_sequence_number: trace.last_runtime_cost_sequence_number});
  return response;
}

export async function seed(ctx) {
  const {baseline, pic, sender, canisterId} = ctx;
  assert.ok(['on', 'off'].includes(process.env.MDX_COST_GUARD));
  const guard = process.env.MDX_COST_GUARD === 'on';
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0, cmd[0]);
  const wallet = async who => (await call(who, 'wallet')).assets.map(a => [a.free, a.held, a.locked]);
  const revision = async () => (await call(alice, 'account_snapshot')).revision;
  const peers = await installLedgers(ctx);
  for (const p of peers) {
    await ok(sender, 'configure', p.asset, p.canisterId.toUint8Array());
    const amount = amounts[p.asset];
    if (!amount) continue;
    const owner = p.asset === 0 ? alice : bo, key = 900n + BigInt(p.asset);
    const block = await p.push(owner, amount, key);
    await checkReceipt(p, block, {from: owner, to: canisterId, amount, key, pull: false});
    await ok(owner, 'claim_push', p.asset, amount, key, block);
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
  // Use the same accepted primary and fallback prices as guard-orders.mjs.
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  async function at(sec) {
    await pic.setTime(start + sec * 1000);
    await pic.tick(1);
  }
  async function publish(asset, round, value) {
    await ok(sender, 'begin_prices', asset, 1n, round);
    for (let i = 0; i < (value ? 5 : 8); ++i) {
      await ok(reporters[i], 'report_price', asset, 1n, round, i, value);
    }
    const m = await call(alice, 'market_mark', asset);
    assert.deepEqual([m.price, m.published, m.source], [marks[asset-1], round, value ? 1 : 2]);
  }
  await at(0);
  await publish(1, 1n, price);
  await at(181);
  for (const asset of [2,3,4]) await publish(asset, 1n, marks[asset-1]);
  await at(182);
  await ok(reporters[8], 'report_anchor', 1, 1n, 1n, price, 8, 0n);
  await at(183);
  await publish(1, 2n, 0n);
  if (guard) await ok(sender, 'enable_test_price_guard', 1n);

  const windows = [], before = await revision();
  let posted = 0n;
  for (const n of groups) {
    const batch = Array.from({length:n}, (_, i) => ({key:posted + BigInt(i+1), asset:1, side:1,
      amount:lot, price, post_only:true, deadline_ns:0n}));
    const statuses = await measured(ctx, windows, bo, n, 'maker_batch', batch);
    assert.deepEqual([...statuses], Array(n).fill(0));
    posted += BigInt(n);
    assert.equal(await revision(), before + posted);
    assert.deepEqual((await wallet(bo))[1], [amounts[1] - posted * lot, posted * lot, 0n]);
  }
  assert.equal(posted, count);
  const review = await call(alice, 'price_guard', 1, 0, price);
  assert.equal(review.rule, guard ? 2 : 0);
  if (guard) assert.deepEqual([review.code, review.mark, review.touch, review.source], [0, price, price, 2]);
  assert.equal(await measured(ctx, windows, alice, 1, 'order', 1, 128n, 0, lot*count, price, 2, 0n), 0);
  assert.equal(await revision(), before + count + 1n);
  const expected = [[amounts[0] - count*(gross+takerFee), count*lot],
    [count*(gross-makerFee), amounts[1] - count*lot]];
  for (const [i, owner] of [alice, bo].entries()) {
    const fills = await call(owner, 'my_fills', 0n, 200);
    assert.equal(fills.length, Number(count));
    for (const [j, {asset, fill:f}] of fills.entries()) {
      const id = BigInt(j+1);
      assert.deepEqual([asset, f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee],
        [1, id, i ? id : 128n, i, Boolean(i), lot, price, gross, i ? makerFee : takerFee]);
    }
    assert.deepEqual(await wallet(owner), [...expected[i],0n,0n,0n].map(n => [n,0n,0n]));
  }
  assert.deepEqual(await histories(), initial);
  // The separate reserve audit reads the ledgers. Reopen dispatch after
  // stopping every profile, so those calls cannot enter the trading sample.
  assert.equal((await call(sender, 'set_dispatch_paused', false)).paused, false);
  await pic.tick(5);
  for (const p of peers) {
    const total = amounts[p.asset], fees = p.asset === 0 ? totalFees : 0n;
    assert.equal(await p.reserve(), total);
    assert.equal(await p.actor.icrc1_total_supply(), 2n * p.initial - (total ? p.fee : 0n));
    for (const [i, owner] of [alice, bo].entries())
      assert.equal(await p.balance(owner), p.initial - (total && i === p.asset ? total + p.fee : 0n));
    const r = await call(sender, 'reserve_status', p.asset);
    assert.deepEqual([r.valid, r.exact, r.actual, r.liabilities, r.floor, r.fees, r.locked, r.unresolved],
      [true, true, total, total, total, fees, 0n, 0]);
  }
  const outcome = {guard, windows, fills: Number(count), feeAtoms: String(totalFees), ledgers: peers.length};
  console.log(JSON.stringify(outcome));
  return outcome;
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '../..'), app = join(root, 'exchange');
  const manifest = join(app, 'artifacts/guard/exchange.manifest.json');
  const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const output = mkdtempSync(join(app, 'target/guard-cost.'));
  console.error('Local PocketIC traces and receipts in ' + output);
  const script = join(output, 'verification/guard/cost.mjs');
  mkdirSync(join(output, 'verification/guard'), {recursive:true});
  copyFileSync(import.meta.filename, script);
  mkdirSync(join(output, 'exchange'));
  symlinkSync(join(app, 'test'), join(output, 'exchange/test'));
  symlinkSync(join(app, 'test/node_modules'), join(output, 'node_modules'));
  const identity = {manifest:sha(manifest), wasm:sha(join(app, 'artifacts/guard/exchange.wasm')),
    scenario:sha(script), ledgerHarness:sha(join(app, 'test/ledgers.mjs'))};
  const observations = {}, receipts = [];
  for (const mode of ['off', 'on', 'on', 'off']) {
    const path = join(output, mode + receipts.length);
    const result = spawnSync('cdk-rsx', ['test', '--artifact', manifest, '--scenario', script, '--output', path + '.json'],
      {cwd:app, env:{...process.env, MDX_COST_PATH:path, MDX_COST_GUARD:mode}, encoding:'utf8'});
    writeFileSync(path+'.log', result.stdout + result.stderr);
    if (result.status !== 0) throw Error(result.stdout + result.stderr);
    const receipt = JSON.parse(readFileSync(path + '.json'));
    const lines = result.stdout.split('\n').filter(line => line.startsWith('{'));
    assert.equal(lines.length, 1);
    const row = JSON.parse(lines[0]);
    assert.deepEqual([receipt.status, receipt.assertionsPassed, receipt.installedWasmSha256, receipt.artifact.sha256,
      receipt.scenario.sha256, row.guard], ['PASS', true, identity.wasm, identity.manifest, identity.scenario, mode === 'on']);
    identity.runner ??= receipt.pocketIc.sha256;
    assert.equal(receipt.pocketIc.sha256, identity.runner);
    if (observations[mode]) assert.deepEqual(row, observations[mode], 'repeated instructions changed');
    observations[mode] = row;
    receipts.push({mode, status:receipt.status, assertions:receipt.assertionsPassed, ticks:receipt.ticks,
      sha256:sha(path+'.json'), traces:row.windows.map((_, i) => sha(path+'-'+i+'.json.gz'))});
    console.log(JSON.stringify(row));
  }
  const report = {scope:'Local PocketIC. Five updates per install, four batches and one FOK sweep. Dispatch paused. No throughput inference.',
    identity, groups, marksE8:marks.map(String), receipts, observations};
  const json = JSON.stringify(report, null, 2)+'\n';
  if (process.argv[2] === '--write') writeFileSync(join(root, 'results/guard-cost.json'), json);
  else {
    const retained = JSON.parse(readFileSync(join(root, 'results/guard-cost.json')));
    assert.deepEqual(identity, retained.identity);
    assert.deepEqual(observations, retained.observations);
  }
}
