import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {digest, journal} from './journal.mjs';
import {operator} from './operator.mjs';

const stages = ['Admitted','Fencing','Pausing','Stopping','TakingSnapshot','Ready',
  'Installing','Starting','Verifying','Confirming','Opening','Unpausing','Restoring',
  'Cleanup','Removing','Done'];

// Generate local receipts without importing the coordinator or a management client.
function batch(id, rows) {
  const targets = rows.map((_,i) => ({id:id+'/pool'+i, pool:'pool'+i, creation:String(i+1)}));
  const plan = {id, targets, revision:21};
  let revision = plan.revision;
  const tasks = rows.map(({stage, error, attempts = stage === 'Admitted' ? 0 : 1}, i) => {
    const history = stage === 'Skipped' ? ['Admitted','Skipped'] : stages.slice(0,stages.indexOf(stage)+1);
    const events = history.map((stage,j) => ({stage, number:j+1, attempt:j ? attempts : 0}));
    if (error) events.push({stage, error, number:events.length+1, attempt:attempts});
    const task = {id:targets[i].id, stage, attempts, failed:!!error, events};
    if (history.includes('Ready')) task.backup = {id:'abcd', taken:'4', size:'512'};
    if (history.includes('Confirming')) task.sentAt = revision;
    if (history.includes('Opening')) task.confirmed = ++revision;
    return task;
  });
  return {plan, commitment:digest(plan), tasks};
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'rangeswap-operator-'));
  t.after(() => rmSync(directory, {recursive:true, force:true}));
  const save = (...batches) => journal(directory).exclusive((all, write) => {
    all.push(...batches);
    write();
  });
  return {view:operator(directory), save, directory};
}

test('lookups stay read-only, scoped by batch and fresh after each durable update', async t => {
  const {view, save, directory} = fixture(t);
  assert.deepEqual(Object.keys(view).sort(), ['batch','list','task']);
  assert.deepEqual(view.list(), []);
  assert.equal(view.batch('missing'), null);
  assert.deepEqual(readdirSync(directory), []);
  await save(batch('older', [{stage:'Done'}, {stage:'Skipped'}]));
  await save(batch('newer', [{stage:'Admitted'}]));
  const file = join(directory, 'batches.json');
  const before = readFileSync(file);
  const list = view.list();
  assert.deepEqual(list.map(row => row.batch), ['older','newer']);
  assert.deepEqual(list[0].counts, {pending:0, activeOrInterrupted:0, failed:0, completed:1, skipped:1});
  assert.equal(list[0].retryAllEligible, false);
  assert.equal(list[0].confirmed, 1);
  assert.equal(view.task('newer','older/pool0'), null);
  assert.equal(view.task('missing','older/pool0'), null);
  const done = view.task('older','older/pool0');
  assert.equal(done.recordedSnapshotId, 'abcd');
  assert.equal(Object.hasOwn(done,'snapshot'), false);
  assert.equal(done.events.at(-1).stage, 'Done');
  done.events.length = 0;
  assert.equal(view.task('older','older/pool0').events.length, stages.length);
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(directory), ['batches.json']);
});

test('the next owner sees why maintenance waits for the previous registration', async t => {
  const {view, save} = fixture(t);
  await save(batch('upgrade', [{stage:'Done'}, {stage:'Confirming', error:'operator log'}, {stage:'Admitted'}]));
  const run = view.batch('upgrade');
  assert.equal(run.unresolvedRevision, 23);
  assert.equal(run.waitingFor, 'upgrade/pool1');
  assert.equal(run.retryAllEligible, false);
  const [done, waiting, queued] = run.tasks;
  assert.equal(done.blockedBy, null);
  assert.equal(waiting.retryEligible, true);
  assert.match(waiting.guidance, /Do not resend registration/);
  assert.match(waiting.warnings.join(' '), /23.*unconfirmed/);
  assert.equal(queued.status, 'pending');
  assert.equal(queued.action, 'waitForRegistration');
  assert.equal(queued.blockedBy, waiting.id);
  assert.equal(queued.retryEligible, false);
  assert.match(queued.ownerMessage, /wait for another pool’s registration.*23/);
  assert.doesNotMatch(queued.ownerMessage, /operator log|upgrade\/pool1/);
});

test('a failed restore warns the owner that trading may have resumed and retains operator evidence', async t => {
  const {view, save} = fixture(t);
  await save(batch('restore', [{stage:'Restoring', error:'operator log'}]));
  const [run] = view.list();
  assert.deepEqual(run.possibleOpen, ['restore/pool0']);
  assert.equal(run.unresolvedRevision, null);
  assert.equal(run.retryAllEligible, true);
  const row = view.task('restore','restore/pool0');
  assert.equal(row.status, 'failed');
  assert.equal(row.possibleOpen, true);
  assert.equal(row.action, 'verifyLiveState');
  assert.equal(row.error, 'operator log');
  assert.equal(row.events.at(-1).error, row.error);
  assert.match(row.guidance, /Do not repeat the restore/);
  assert.match(row.ownerMessage, /may already be open.*last receipt/);
  assert.doesNotMatch(row.ownerMessage, /operator log|abcd/);
});

test('idle retries must respect the unconfirmed task and an outstanding writer lock', async t => {
  const {view, save, directory} = fixture(t);
  await save(batch('retry', [{stage:'Cleanup', error:'ledger drift'}, {stage:'Confirming', error:'lost'}]));
  const run = view.batch('retry');
  assert.equal(run.retryAllEligible, true);
  assert.deepEqual(run.tasks.map(row => row.retryEligible), [false,true]);
  assert.equal(run.tasks[0].blockedBy, run.waitingFor);
  assert.match(run.tasks[0].ownerMessage, /may already be open.*wait for another pool/);
  const lock = join(directory, 'writer.lock');
  mkdirSync(lock, {mode:0o700});
  const held = view.batch('retry');
  assert.equal(held.writerLockPresent, true);
  assert.equal(held.retryAllEligible, false);
  assert.equal(held.tasks.some(row => row.retryEligible), false);
  assert.match(held.tasks[1].warnings.join(' '), /journal is locked/);
  rmdirSync(lock);
  assert.equal(view.batch('retry').retryAllEligible, true);
});

test('unfinished attempts remain active or interrupted even with no writer lock', async t => {
  const {view, save} = fixture(t);
  await save(batch('mixed', [{stage:'Installing', error:'lost'}, {stage:'Admitted', attempts:1}]));
  const run = view.batch('mixed');
  assert.equal(run.writerLockPresent, false);
  assert.equal(run.counts.failed, 1);
  assert.equal(run.counts.activeOrInterrupted, 1);
  assert.equal(run.counts.pending, 0);
  assert.equal(run.retryAllEligible, false);
  assert.equal(run.tasks[1].status, 'activeOrInterrupted');
});

test('guidance covers all durable stages and flags every possible reopening', async t => {
  const {view, save} = fixture(t);
  const all = [...stages, 'Skipped'];
  await save(...all.map(stage => batch(stage, [{stage}])));
  const rows = all.map(stage => view.task(stage,stage+'/pool0'));
  assert.equal(new Set(rows.map(row => row.guidance)).size, all.length);
  assert.deepEqual(rows.filter(row => row.possibleOpen).map(row => row.stage),
    ['Restoring','Cleanup','Removing']);
  assert.match(rows.find(row => row.stage === 'Installing').guidance, /Do not resend KEEP/);
  assert.match(rows.find(row => row.stage === 'TakingSnapshot').guidance, /cannot reconstruct/);
  assert.match(rows.find(row => row.stage === 'Removing').guidance, /Do not repeat deletion/);
});

test('a stopped pool warns the owner about duplicate funding without exposing an operator error',async t=>{
  const {view,save}=fixture(t);
  await save(...['Stopping','Ready'].map(stage=>batch(stage,[{stage,error:'private ledger change'}])));
  for(const stage of ['Stopping','Ready']) {
    const row=view.task(stage,stage+'/pool0');
    assert.match(row.guidance,/foreign ledger/);
    assert.match(row.warnings.join(' '),/Keep the pool stopped/);
    assert.match(row.ownerMessage,/original request number/);
    assert.match(row.ownerMessage,/Do not send funds a second time/);
    assert.doesNotMatch(row.ownerMessage,/ledger|snapshot|private|pool0/);
  }
});
