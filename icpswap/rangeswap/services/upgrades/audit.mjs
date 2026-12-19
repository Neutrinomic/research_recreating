// Offline consistency check for the five-pool PocketIC scenario.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, realpathSync} from 'node:fs';
import {classifyDrift} from './custody.mjs';
import {fileURLToPath} from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => sha(JSON.stringify(value));
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(report.status, 'PASS');
const archived = report.scenario.sha256 === '8e9bc84d6f6874a5374a21c88c43e1f32c91b949017ba48b23cf535ca3fb2dd2';
const sourcePath = archived ? './target/original-audit/batch.mjs' : './batch.mjs';
assert.equal(report.scenario.sha256, sha(readFileSync(new URL(sourcePath, import.meta.url))));
assert.equal(report.stages.length, 1);
const [stage] = report.stages;
assert.equal(stage.verified, true);
const match = / Journal (.+\/run-[a-zA-Z0-9]+\/batches\.json)$/.exec(stage.check);
assert.ok(match, 'report does not identify a batch journal');
const path = realpathSync(match[1]);
assert.ok(path.startsWith(realpathSync(fileURLToPath(new URL('target/', import.meta.url))) + '/run-'));
const records = JSON.parse(readFileSync(path, 'utf8'));
assert.equal(records.length, 1);
const [{id, tasks, commitment}] = records;
assert.equal(digest(tasks.map(t => t.plan)), commitment);
assert.equal(new Set(tasks.map(t => t.plan.target)).size, 5);
assert.deepEqual(tasks.map(t => [t.stage, t.failed]), [
  ['Done', false], ['Skipped', false], ['Done', false], ['Verify', true], ['Installing', true],
]);
for (const task of tasks) {
  const {plan, admission, events, stage: phase} = task;
  const {source, destination, controllers} = plan;
  assert.equal(plan.id, id + '/' + plan.target);
  assert.equal(destination.digest, stage.preflight.candidate.wasm_sha256);
  assert.equal(source.digest, phase === 'Skipped' ? destination.digest : stage.preflight.baseline.wasm_sha256);
  assert.equal(admission.digest, source.digest);
  assert.deepEqual(admission.controllers, controllers);
  assert.equal(new Set(controllers).size, 2);
  assert.ok(controllers.includes(plan.operator));
  let attempts = 0;
  events.forEach((event, index) => {
    if (event.kind === 'begin') ++attempts;
    assert.equal(event.number, index + 1);
    assert.equal(event.attempt, attempts);
    if (event.observed) assert.deepEqual(event.observed.controllers, controllers);
  });
  assert.equal(task.attempts, attempts);
  assert.equal(phase, events.at(-1).stage);
  const changes = events.filter(e => e.kind === 'advance');
  const stages = changes.map(e => e.stage);
  if (phase === 'Skipped') {
    assert.ok(source.version >= destination.version);
    assert.deepEqual(stages, ['Skipped']);
  } else {
    assert.ok(source.version < destination.version);
    const order = ['Fence','Stopping','Backup','Ready','Installing','Verify','Opening','Cleanup','Done'];
    if (!archived) {
      order.splice(7, 0, 'Unpause', 'Restoring');
      assert.deepEqual(admission.registration, {registry: '2vxsx-fae', creation: '0', retired: false});
      assert.equal(changes[0].expected, digest(task.expectedOpen));
      assert.equal(changes[0].expected, task.expectedOpenHash);
      assert.deepEqual(changes[0].limits, task.initialLimits);
      if (task.initialLimits.legacy) {
        assert.equal(task.initialLimits.modes, plan.legacyModes);
        assert.ok([0, 1].includes(plan.legacyModes));
      } else assert.equal(task.initialLimits.canRestore, true);
    }
    assert.deepEqual(stages, order.slice(0, order.indexOf(phase) + 1));
    const drain = events.find(e => e.kind === 'drained');
    assert.ok(drain && changes[0].number < drain.number && drain.number < changes[1].number);
    assert.deepEqual([drain.counts.incoming, drain.counts.outgoing], ['0', '0']);
    if (plan.assumeUnpaused) {
      assert.equal(changes[0].dispatch, 'assumed-unpaused');
      assert.equal(drain.counts.legacy, true);
    } else {
      assert.equal(changes[0].dispatch, 'unpaused');
      assert.deepEqual([drain.counts.workflow, drain.counts.logical, drain.counts.physical], [0, 0, 0]);
    }
    assert.deepEqual(changes[3].snapshot, task.backup);
    assert.equal(task.frozenHash, digest(task.frozen));
    assert.equal(changes[1].digest, task.frozenHash);
    assert.equal(changes[4].observed.digest, source.digest);
    assert.equal(changes[4].observed.state, 'stopped');
    if (phase !== 'Installing') assert.equal(changes[5].observed.digest, destination.digest);
    const comparisons = events.filter(e => e.kind === 'compare');
    if (phase === 'Done') {
      assert.deepEqual(comparisons.map(e => e.successor), [false, true]);
      assert.ok(comparisons.every(e => e.digest === task.frozenHash && e.number < changes[6].number));
      assert.equal(changes[6].verified, task.frozenHash);
      const cleanup = changes.find(e => e.stage === 'Cleanup');
      assert.equal(cleanup.restored, task.mode);
      if (!plan.assumeUnpaused) assert.equal(cleanup.dispatch, 'unpaused');
      if (!archived) {
        const receipt = changes.find(e => e.stage === 'Restoring');
        assert.equal(receipt.desired, task.mode);
        const checks = events.filter(e => e.kind === 'observed-open');
        assert.ok(checks.length >= 2 && checks[0].number < cleanup.number && checks.at(-1).number > cleanup.number);
        assert.ok(checks.every(e => e.digest === task.expectedOpenHash && e.number > receipt.number));
        assert.ok(events.some(e => e.kind === 'failed' && /lost (dispatch|mode) reply/.test(e.error)));
      }
      assert.equal(changes.at(-1).observed.digest, destination.digest);
      assert.equal(changes.at(-1).observed.state, 'running');
    } else {
      assert.equal(events.at(-1).kind, 'failed');
      if (phase === 'Verify') {
        assert.ok(comparisons.length >= 2);
        if (!archived) assert.deepEqual(comparisons.map(e => e.drift.kind), ['direct-inbound', 'unexplained']);
        for (const e of comparisons) {
          if (!archived) assert.deepEqual(e.drift, classifyDrift(task.frozen, e.inventory, plan.target, plan.donor));
          assert.equal(e.digest, digest(e.inventory));
          assert.notEqual(e.digest, task.frozenHash);
        }
      } else assert.deepEqual(comparisons, []);
    }
  }
  console.log(plan.id, phase, task.failed ? 'HELD' : 'OK', attempts, 'attempts');
}
console.log('Journal SHA256', sha(readFileSync(path)));
