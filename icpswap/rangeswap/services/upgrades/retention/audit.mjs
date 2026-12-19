// Verify the local rehearsal and its two chained view receipts. Only read an
// archived trial under this script's target directory. No upgrade adapter.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, realpathSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {retention} from './retention.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => sha(JSON.stringify(value));
const file = path => sha(readFileSync(path));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const inputs = json(join(root, 'inputs.json'));
const paths = process.argv.slice(2);
assert.ok(paths.length > 0, 'supply a local cdk-rsx upgrade rehearse report');
const rows = [];
for (const path of paths) {
  const report = json(path);
  assert.equal(report.status, 'PASS');
  assert.equal(report.scenario.sha256, file(join(root, 'rehearse.mjs')));
  assert.equal(report.stages.length, 1);
  const [stage] = report.stages;
  assert.equal(stage.verified, true);
  assert.equal(stage.preflight.status, 'compiler-policy-match');
  const match = / SHA256 ([a-f0-9]{64}) head ([a-f0-9]{64}) implementation ([a-f0-9]{64}) dependencies ([a-f0-9]{64}) directory (.+)$/.exec(stage.check);
  assert.ok(match, 'report is missing archive commitments');
  const [, revision, head, implementation, dependencies, directory] = match;
  const trial = relative(realpathSync(join(root, 'target')), realpathSync(directory));
  assert.match(trial, /^trial-[a-zA-Z0-9]{6}$/);
  assert.equal(implementation, file(join(root, 'retention.mjs')));
  assert.equal(dependencies, digest(inputs));
  assert.equal(file(join(directory, 'batches.json')), revision);
  const records = json(join(directory, 'batches.json'));
  assert.equal(records.length, 1);
  const [{tasks}] = records;
  assert.deepEqual(tasks.map(t => [t.stage, t.failed, t.attempts]), [
    ['Skipped', false, 1], ['Done', false, 2], ['Installing', true, 1],
  ]);
  const [skipped, done, held] = tasks;
  const from = stage.preflight.baseline.wasm_sha256, to = stage.preflight.candidate.wasm_sha256;
  assert.deepEqual(tasks.map(t => t.plan.source.digest), [to, from, from]);
  for (const t of tasks) assert.equal(t.plan.destination.digest, to);
  const {operator, controllers} = skipped.plan;
  const factory = controllers.find(c => c !== operator);
  const archive = retention(directory, () => ({
    governance: operator, factory, actor: operator, active: true, admins: [], epoch: 1,
  }));
  const receipts = archive.audit();
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].id, head);
  for (const entry of receipts) assert.equal(entry.review.revision, revision);
  assert.deepEqual(receipts.map(r => r.review.method), ['clearPoolUpgradeTaskHis', 'clearUpgradeFailedPoolList']);
  assert.deepEqual(receipts[0].review.items.map(r => r.key), [skipped.plan.id, done.plan.id].sort());
  assert.equal(receipts[1].review.items.length, 1);
  assert.equal(receipts[1].review.items[0].task, done.plan.id);
  assert.equal(receipts[1].review.items[0].failedStage, 'Installing');
  assert.deepEqual(archive.getPoolUpgradeTaskHisList().map(r => r.key), [held.plan.id]);
  assert.deepEqual(archive.getUpgradeFailedPoolList().map(r => [r.task, r.clearable]), [[held.plan.id, false]]);
  assert.ok(held.backup && held.events.at(-1).kind === 'failed');
  assert.equal(file(join(directory, 'batches.json')), revision);
  rows.push({report: relative(root, path), sha256: file(path), trial, revision, head, implementation,
    dependencies, scenario: report.scenario.sha256, from, to, retainedTasks: tasks.length,
    held: held.plan.id, receipts: receipts.map(r => r.id)});
}
console.log(JSON.stringify({status: 'PASS', rows}, null, 2));
