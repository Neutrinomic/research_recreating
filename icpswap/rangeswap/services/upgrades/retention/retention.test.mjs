import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {coordinator} from '../coordinator.mjs';
import {sha} from '../pocket.mjs';
import {retention} from './retention.mjs';

const key = name => Principal.selfAuthenticating(Buffer.from(name)).toText();
const governance = key('governance'), factory = key('factory'), target = key('pool');
const admin = key('admin'), stranger = key('stranger');
const upgrade = 'clearPoolUpgradeTaskHis', failures = 'clearUpgradeFailedPoolList';
const release = version => ({version, digest: sha('fixture ' + version), constructorDigest: sha('arg')});
const from = release(1), to = release(2);

async function fixture() {
  mkdirSync('target', {recursive: true});
  const directory = mkdtempSync('target/unit-');
  const status = {controllers: [governance, factory].sort(), digest: to.digest, state: 'running'};
  const approvals = {active: true, governance, factory, admins: [admin], actor: admin, epoch: 1};
  const host = {actor: governance, artifacts: () => ({from, to}), status: async () => ({...status}),
    install: () => assert.fail('an equal-version skip must never install')};
  const operations = coordinator(directory, host, batch => ({batch, active: true, governance, factory,
    operator: governance, from, to, targets: [target], members: new Map([[target, to]])}));
  await operations.admit('first');
  const service = () => retention(directory, () => approvals);
  const bytes = () => readFileSync(join(directory, 'batches.json'));
  const ready = async () => {
    status.state = 'stopped';
    await operations.run();
    status.state = 'running';
    await operations.retry('first', 'first/' + target);
  };
  const propose = (method, keys) => {
    const row = service().review(method, keys, 'Reviewed final controller and digest');
    approvals.approved = row.id;
    return row;
  };
  return {directory, service, operations, approvals, bytes, ready, propose, status};
}

test('clear both views independently and preserve every coordinator byte across restart', async () => {
  const f = await fixture();
  await f.ready();
  const original = f.bytes();
  const [task] = f.service().getPoolUpgradeTaskHis(target);
  const [error] = f.service().getUpgradeFailedPoolList();
  assert.equal(task.stage, 'Skipped');
  assert.equal(error.attempt, 1);
  assert.equal(error.failedStage, 'Admitted');
  const approved = f.propose(upgrade, [task.key]);
  assert.deepEqual(f.service()[upgrade](approved), approved);
  assert.deepEqual(f.service().getPoolUpgradeTaskHis(target), []);
  assert.deepEqual(f.service().getUpgradeFailedPoolList(), [error]);
  const next = f.propose(failures, [error.key]);
  f.service()[failures](next);
  assert.deepEqual(f.service().getUpgradeFailedPoolList(), []);
  assert.deepEqual(f.service().audit(), [approved, next]);
  assert.deepEqual(f.service()[upgrade](approved), approved);
  assert.equal(f.service().audit().length, 2);
  assert.deepEqual(f.bytes(), original);
  await assert.rejects(f.operations.retry('first', task.key), /not a failed task/);
});

test('active work and a controller failure with no terminal retry stay visible and locked', async () => {
  const f = await fixture();
  const [task] = f.service().getPoolUpgradeTaskHisList();
  assert.equal(task.clearable, false);
  assert.throws(() => f.propose(upgrade, [task.key]), /active or unresolved/);
  f.status.state = 'stopped';
  await f.operations.run();
  const [error] = f.service().getUpgradeFailedPoolList();
  assert.equal(error.clearable, false);
  assert.throws(() => f.propose(failures, [error.key]), /active or unresolved/);
  assert.throws(() => f.propose(upgrade, [task.key]), /active or unresolved/);
  await assert.rejects(f.operations.admit('overlap'), /unresolved target/);
  assert.deepEqual(f.service().audit(), []);
});

test('an authorization revocation, different factory or different reviewer blocks a pending commit', async () => {
  const f = await fixture();
  await f.ready();
  const card = f.propose(upgrade, ['first/' + target]);
  f.approvals.admins = [];
  assert.throws(() => f.service()[upgrade](card), /unauthorized/);
  assert.throws(() => f.service().getPoolUpgradeTaskHisList(), /unauthorized/);
  f.approvals.actor = governance;
  assert.throws(() => f.service()[upgrade](card), /changed authority/);
  f.approvals.factory = stranger;
  assert.throws(() => f.service().audit(), /wrong factory/);
  f.approvals.factory = factory;
  f.approvals.actor = admin;
  f.approvals.admins = [admin];
  f.approvals.epoch++;
  assert.throws(() => f.service()[upgrade](card), /changed authority/);
  assert.deepEqual(f.service().audit(), []);
});

test('an exact reviewed digest is required at publication, including the final authority read', async () => {
  const f = await fixture();
  await f.ready();
  const proposed = f.service().review(upgrade, ['first/' + target], 'approve me');
  assert.throws(() => f.service()[upgrade](proposed), /not approved/);
  f.approvals.approved = proposed.id;
  assert.throws(() => f.service()[failures](proposed), /wrong action/);
  const altered = structuredClone(proposed);
  altered.review.reason = 'other reason';
  assert.throws(() => f.service()[upgrade](altered), /changed review/);
  let reads = 0;
  const revoked = retention(f.directory, () => ({...f.approvals, active: ++reads === 1}));
  assert.throws(() => revoked[upgrade](proposed), /unauthorized/);
  assert.deepEqual(f.service().audit(), []);
});

test('new work invalidates a preview and a later batch on the same pool remains visible', async () => {
  const f = await fixture();
  await f.ready();
  const old = 'first/' + target;
  const previous = f.propose(upgrade, [old]);
  await f.operations.admit('second');
  assert.throws(() => f.service()[upgrade](previous), /stale review/);
  assert.throws(() => f.propose(upgrade, [old, 'second/' + target]), /active or unresolved/);
  assert.throws(() => f.propose(upgrade, [old, old]), /duplicate selection/);
  assert.throws(() => f.propose(upgrade, []), /select 1/);
  assert.throws(() => f.propose(upgrade, ['unknown']), /selection missing/);
  assert.deepEqual(f.service().audit(), []);
  f.service()[upgrade](f.propose(upgrade, [old]));
  await f.operations.run();
  assert.deepEqual(f.service().getPoolUpgradeTaskHis(target).map(row => row.batch), ['second']);
});

test('concurrent writer, stale second view, and tampered receipts cannot erase evidence', async () => {
  const f = await fixture();
  await f.ready();
  const [error] = f.service().getUpgradeFailedPoolList();
  const stale = f.propose(failures, [error.key]);
  const review = f.propose(upgrade, [error.task]);
  const original = f.bytes();
  const lock = join(f.directory, 'writer.lock');
  mkdirSync(lock);
  assert.throws(() => f.service()[upgrade](review), {code: 'EEXIST'});
  rmdirSync(lock);
  f.service()[upgrade](review);
  f.approvals.approved = stale.id;
  assert.throws(() => f.service()[failures](stale), /stale review/);
  const receipts = join(f.directory, 'retention');
  const [name] = readdirSync(receipts);
  writeFileSync(join(receipts, name), JSON.stringify({...review, id: '00'}));
  assert.throws(() => f.service().getUpgradeFailedPoolList(), /changed receipt/);
  assert.deepEqual(f.bytes(), original);
});

test('settled error visibility is independent and survives an unrelated later failure', async () => {
  const f = await fixture();
  await f.ready();
  const [error] = f.service().getUpgradeFailedPoolList();
  f.service()[failures](f.propose(failures, [error.key]));
  assert.equal(f.service().getPoolUpgradeTaskHisList().length, 1);
  await f.operations.admit('second');
  f.status.state = 'stopped';
  await f.operations.run();
  const [next] = f.service().getUpgradeFailedPoolList();
  assert.equal(next.batch, 'second');
  assert.equal(next.clearable, false);
  assert.equal(f.service().getPoolUpgradeTaskHisList().length, 2);
});

test('a later event cannot make a failed attempt look settled without retrying', async () => {
  const f = await fixture();
  await f.ready();
  const batches = JSON.parse(f.bytes());
  const task = batches[0].tasks[0];
  const second = task.events.findIndex(e => e.kind === 'begin' && e.attempt === 2);
  assert.ok(second > 0);
  task.events.splice(second, 1);
  task.attempts = 1;
  task.events.at(-1).attempt = 1;
  task.events.at(-1).number--;
  writeFileSync(join(f.directory, 'batches.json'), JSON.stringify(batches));
  assert.throws(() => f.service().getUpgradeFailedPoolList(), /missing retry/);
});

test('the exact archived task must remain present, including its earlier failure details', async () => {
  const f = await fixture();
  await f.ready();
  const [error] = f.service().getUpgradeFailedPoolList();
  f.service()[failures](f.propose(failures, [error.key]));
  const batches = JSON.parse(f.bytes());
  const path = join(f.directory, 'batches.json');
  batches[0].tasks[0].events.find(e => e.kind === 'failed').error = 'changed original';
  writeFileSync(path, JSON.stringify(batches));
  assert.throws(() => f.service().audit(), /changed archived task/);
  writeFileSync(path, '[]');
  assert.throws(() => f.service().audit(), /selection missing/);
});

test('only a distinct reviewed selection of at most 1,000 exact keys is accepted', async () => {
  const f = await fixture();
  await f.ready();
  const [error] = f.service().getUpgradeFailedPoolList();
  assert.throws(() => f.propose(failures, Array.from({length: 1001}, (_, i) => String(i))), /select 1/);
  assert.throws(() => f.propose(failures, [error.key, 'unknown']), /selection missing/);
  assert.throws(() => f.service().review(failures, [error.key], ' '), /reason/);
  assert.throws(() => f.service().review(failures, [error.key], '界'.repeat(171)), /reason/);
  const card = f.propose(failures, [error.key]);
  card.review.items[0].error = 'other';
  card.id = sha(JSON.stringify(card.review));
  f.approvals.approved = card.id;
  assert.throws(() => f.service()[failures](card), /review no longer matches journal/);
  assert.deepEqual(f.service().audit(), []);
});

test('the journal writer and its direct dependencies match the reviewed materialization format', () => {
  const inputs = JSON.parse(readFileSync(new URL('inputs.json', import.meta.url), 'utf8'));
  for (const file of ['../coordinator.mjs', '../pocket.mjs', '../custody.mjs', '../package.json', '../package-lock.json']) {
    assert.equal(sha(readFileSync(new URL(file, import.meta.url))), inputs[file], 'review changed input ' + file);
  }
});
