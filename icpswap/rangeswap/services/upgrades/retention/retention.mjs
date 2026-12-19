// Local operator projection over the coordinator's journal. This module has
// no install adapter and never writes batches.json or retries a task.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync,
  readdirSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';

const history = 'clearPoolUpgradeTaskHis';
const failures = 'clearUpgradeFailedPoolList';
const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value));
const principal = text => {
  const who = Principal.fromText(text);
  assert.ok(!who.isAnonymous() && who.toUint8Array().length > 0 && who.toText() === text, 'invalid principal');
  return text;
};

function access(authority) {
  // Identity and approval must come from the trusted host on every request.
  const grant = authority();
  const governance = principal(grant.governance), factory = principal(grant.factory);
  const actor = principal(grant.actor), admins = grant.admins.map(principal).sort();
  assert.ok(grant.active === true && governance !== factory && (actor === governance || admins.includes(actor)),
    'operator unauthorized');
  assert.ok(Number.isSafeInteger(grant.epoch) && grant.epoch > 0, 'invalid policy revision');
  return {scope: {governance, factory, actor, admins, epoch: grant.epoch}, approved: grant.approved};
}

const path = ['Admitted', 'Fence', 'Stopping', 'Backup', 'Ready', 'Installing', 'Verify',
  'Opening', 'Unpause', 'Restoring', 'Cleanup', 'Done'];

// Replay only the transitions the coordinator can actually emit. A new
// coordinator stage or a damaged journal requires review, never a clear.
function terminalStatus(task) {
  const {plan, stage, attempts, events} = task;
  for (const image of [plan.source, plan.destination]) {
    assert.ok(Number.isSafeInteger(image.version) && image.version > 0, 'bad version');
    assert.match(image.digest, /^[0-9a-f]{64}$/);
    assert.match(image.constructorDigest, /^[0-9a-f]{64}$/);
  }
  const skip = plan.source.version >= plan.destination.version;
  if (plan.source.version === plan.destination.version) assert.deepEqual(plan.source, plan.destination);
  else assert.notEqual(plan.source.digest, plan.destination.digest, 'ambiguous module');
  const sequence = skip ? ['Admitted', 'Skipped'] : path;
  const running = (status, image) => {
    assert.equal(status.state, 'running');
    assert.deepEqual(status.controllers, plan.controllers);
    assert.equal(status.digest, image.digest);
  };
  running(task.admission, plan.source);
  let attempt = 0, step = 0, needsBegin = true;
  for (const [i, event] of events.entries()) {
    assert.ok(step < sequence.length - 1, 'event after terminal status');
    assert.equal(event.number, i + 1, 'non-sequential journal');
    if (needsBegin) assert.equal(event.kind, 'begin', 'missing retry');
    if (event.kind === 'begin') ++attempt;
    if (event.kind === 'advance') ++step;
    assert.equal(event.stage, sequence[step], 'invalid transition');
    assert.equal(event.attempt, attempt);
    needsBegin = event.kind === 'failed';
    if (needsBegin) assert.equal(typeof event.error, 'string', 'missing failure');
  }
  assert.equal(attempts, attempt);
  assert.equal(stage, sequence[step]);
  assert.equal(task.failed, events.at(-1)?.kind === 'failed');
  if (step < sequence.length - 1) return false;
  running(events.at(-1).observed, skip ? plan.source : plan.destination);
  if (!skip) {
    const advance = name => events.find(e => e.kind === 'advance' && e.stage === name);
    assert.equal(advance('Opening').verified, task.frozenHash);
    assert.equal(digest(task.frozen), task.frozenHash, 'changed frozen evidence');
    assert.equal(digest(task.expectedOpen), task.expectedOpenHash, 'changed opening evidence');
    assert.equal(advance('Cleanup').restored, task.mode);
    for (const name of ['Restoring', 'Cleanup']) {
      const observed = events.filter(e => e.stage === name && e.kind === 'observed-open').at(-1);
      assert.equal(observed?.digest, task.expectedOpenHash, 'missing restore proof');
    }
  }
  return true;
}

function index(journal, scope) {
  const tasks = new Map(), errors = new Map(), batches = new Set();
  for (const batch of JSON.parse(journal)) {
    assert.match(batch.id, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.ok(!batches.has(batch.id), 'duplicate batch');
    batches.add(batch.id);
    assert.equal(batch.commitment, digest(batch.tasks.map(t => t.plan)), 'damaged plan');
    for (const task of batch.tasks) {
      const {plan, stage, attempts, events} = task;
      assert.equal(plan.operator, scope.governance, 'wrong governance');
      assert.deepEqual(plan.controllers, [scope.governance, scope.factory].sort(), 'wrong factory');
      assert.equal(plan.id, batch.id + '/' + principal(plan.target));
      assert.ok(!tasks.has(plan.id), 'duplicate task');
      const terminal = terminalStatus(task);
      const last = events.at(-1);
      const row = {key: plan.id, batch: batch.id, target: plan.target, stage, attempts,
        clearable: terminal, taskHash: digest(task), commitment: batch.commitment,
        source: plan.source, destination: plan.destination};
      tasks.set(row.key, row);
      for (const e of events) if (e.kind === 'failed') {
        const key = plan.id + '#' + e.number;
        errors.set(key, {...row, key, task: plan.id, event: e.number, attempt: e.attempt,
          failedStage: e.stage, error: e.error, clearable: terminal && e.attempt < last.attempt});
      }
    }
  }
  return {[history]: tasks, [failures]: errors};
}

const filename = sequence => String(sequence).padStart(12, '0') + '.json';
const receiptRows = (state, method, keys) => {
  assert.ok(method === history || method === failures, 'unknown action');
  assert.ok(Array.isArray(keys) && keys.length >= 1 && keys.length <= 1000, 'select 1–1,000 items');
  assert.equal(new Set(keys).size, keys.length, 'duplicate selection');
  return [...keys].sort().map(key => {
    const row = state.rows[method].get(key);
    assert.ok(row && !state.hidden[method].has(key), 'selection missing or already cleared');
    assert.ok(row.clearable, 'active or unresolved item');
    return row;
  });
};

function load(directory, scope) {
  const source = join(directory, 'batches.json');
  const journal = existsSync(source) ? readFileSync(source, 'utf8') : '[]';
  const state = {revision: hash(journal), rows: index(journal, scope),
    hidden: {[history]: new Set(), [failures]: new Set()}, receipts: [], head: null};
  const archive = join(directory, 'retention');
  if (!existsSync(archive)) return state;
  for (const name of readdirSync(archive).sort()) {
    if (/^[0-9a-f-]{36}\.tmp$/.test(name)) continue;
    const sequence = state.receipts.length + 1;
    assert.equal(name, filename(sequence), 'broken receipt sequence');
    const receipt = JSON.parse(readFileSync(join(archive, name), 'utf8'));
    const {review, id} = receipt;
    assert.equal(id, digest(review), 'changed receipt');
    assert.equal(review.sequence, sequence);
    assert.equal(review.previous, state.head, 'broken receipt chain');
    assert.equal(review.scope.factory, scope.factory);
    assert.equal(review.scope.governance, scope.governance);
    const keys = review.items.map(row => row.key);
    // Rebind each old receipt to its exact, terminal task and original
    // failed event. Newly admitted batches can never inherit a clear.
    assert.deepEqual(receiptRows(state, review.method, keys), review.items, 'changed archived task');
    for (const key of keys) state.hidden[review.method].add(key);
    state.receipts.push(receipt);
    state.head = id;
  }
  return state;
}

function syncDirectory(directory) {
  const fd = openSync(directory, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function append(directory, receipt) {
  const archive = join(directory, 'retention');
  if (!existsSync(archive)) {
    mkdirSync(archive, {mode: 0o700});
    syncDirectory(directory);
  }
  const temp = join(archive, randomUUID() + '.tmp');
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(receipt) + '\n');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    // A hard link publishes one complete receipt and refuses replacement.
    linkSync(temp, join(archive, filename(receipt.review.sequence)));
    syncDirectory(archive);
  } finally { unlinkSync(temp); }
}

function proposal(state, scope, method, keys, reason) {
  assert.ok(typeof reason === 'string' && reason === reason.trim() && reason.length > 0
    && Buffer.byteLength(reason) <= 512, 'a brief review reason is required');
  const review = {format: 1, method, scope, revision: state.revision, previous: state.head,
    sequence: state.receipts.length + 1, items: receiptRows(state, method, keys), reason};
  return {review, id: digest(review)};
}

export function retention(directory, authority) {
  const lock = join(directory, 'writer.lock');
  const exclusive = action => {
    const {scope} = access(authority);
    mkdirSync(lock, {mode: 0o700});
    try { return action(load(directory, scope), scope); } finally { rmdirSync(lock); }
  };
  const list = (method, target) => exclusive(state => [...state.rows[method].values()]
    .filter(row => !state.hidden[method].has(row.key) && (!target || row.target === target)));
  const commit = (method, approved) => exclusive((state, scope) => {
    // Normalize to plain data before comparison. Never trust a submitted
    // terminal flag, reason, method, principal, task digest or policy epoch.
    const {review, id} = JSON.parse(JSON.stringify(approved));
    assert.equal(review.method, method, 'wrong action');
    assert.equal(id, digest(review), 'changed review');
    assert.deepEqual(review.scope, scope, 'changed authority');
    const committed = state.receipts.find(row => row.id === id);
    if (committed) return committed;
    assert.ok(review.revision === state.revision && review.previous === state.head, 'stale review');
    const expected = proposal(state, scope, method, review.items.map(item => item.key), review.reason);
    assert.deepEqual({review, id}, expected, 'review no longer matches journal');
    const live = access(authority);
    assert.deepEqual(live.scope, scope, 'changed authority');
    assert.equal(live.approved, id, 'selection not approved');
    append(directory, expected);
    return expected;
  });
  return {
    getPoolUpgradeTaskHisList: () => list(history),
    getPoolUpgradeTaskHis: target => list(history, principal(target)),
    getUpgradeFailedPoolList: () => list(failures),
    review: (method, keys, reason) => exclusive((state, scope) => proposal(state, scope, method, keys, reason)),
    clearPoolUpgradeTaskHis: approved => commit(history, approved),
    clearUpgradeFailedPoolList: approved => commit(failures, approved),
    audit: () => exclusive(state => state.receipts),
  };
}
