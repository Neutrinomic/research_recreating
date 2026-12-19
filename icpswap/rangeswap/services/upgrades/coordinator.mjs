import assert from 'node:assert/strict';
import {closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import {sha} from './pocket.mjs';
import {classifyDrift} from './custody.mjs';

const encode = value => JSON.stringify(value, (_, x) =>
  typeof x === 'bigint' ? {nat: String(x)} :
    x instanceof Uint8Array ? {bytes: Buffer.from(x).toString('hex')} : x);
const clone = value => JSON.parse(encode(value));
const signature = value => sha(encode(value));
const drained = (counts, legacy) => counts.incoming === '0' && counts.outgoing === '0'
  && ((legacy && counts.legacy === true)
    || (counts.workflow === 0 && counts.logical === 0 && counts.physical === 0));
const standalone = {registry: Principal.anonymous().toText(), creation: '0', retired: false};
const terminal = task => ['Done', 'Skipped'].includes(task.stage);
const principal = text => {
  const who = Principal.fromText(text);
  assert.ok(!who.isAnonymous() && who.toUint8Array().length > 0 && who.toText() === text, 'invalid principal');
  return text;
};

// Single local journal with an exclusive writer. A crash leaves a lock for an
// operator to resolve. No subsequent side effect may follow failed durability.
function store(directory, data) {
  const tmp = join(directory, randomUUID() + '.tmp');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, encode(data) + '\n');
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(tmp, join(directory, 'batches.json'));
  const parent = openSync(directory, 'r');
  try { fsyncSync(parent); } finally { closeSync(parent); }
}

// A legacy local fixture supplies the counted setup writes only. A present
// operator_limits result always takes precedence over that fixture.
export async function preflightBudget(island, target, fixture = null) {
  const limits = await island.limits(target, false);
  if (limits === null) {
    assert.ok(Number.isInteger(fixture) && fixture >= 0 && fixture <= 1,
      'operator limits required outside fresh local fixture');
    return {modes: fixture, legacy: true};
  }
  assert.ok(limits.canRestore, 'insufficient mode restoration budget');
  return limits;
}

export function coordinator(directory, island, policy) {
  const path = join(directory, 'batches.json');
  const lock = join(directory, 'writer.lock');
  const read = () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
  const exclusive = async action => {
    mkdirSync(lock, {mode: 0o700});
    try { return await action(read()); } finally { rmdirSync(lock); }
  };
  const proposal = id => {
    const p = policy(id);
    assert.ok(p?.active, 'inactive package or missing proposal');
    assert.equal(p.operator, island.actor, 'operator revoked');
    assert.equal(principal(p.governance), p.operator, 'governance required');
    assert.notEqual(principal(p.factory), p.governance, 'distinct controllers required');
    assert.equal(p.batch, id, 'wrong batch');
    assert.ok(p.targets.length && p.targets.length <= 1000, 'batch must contain 1–1000 targets');
    assert.equal(new Set(p.targets).size, p.targets.length, 'duplicate target');
    const {from, to} = island.artifacts(p.from.version, p.to.version);
    assert.ok(from.version < to.version && from.digest !== to.digest, 'need distinct advancing releases');
    assert.deepEqual(p.from, from, 'unapproved source');
    assert.deepEqual(p.to, to, 'unapproved candidate');
    return p;
  };
  const authorized = (batch, task) => {
    const p = proposal(batch.id);
    const {plan} = task;
    assert.equal(batch.commitment, signature(batch.tasks.map(t => t.plan)), 'damaged plan');
    assert.deepEqual(p.targets, batch.tasks.map(t => t.plan.target), 'proposal targets changed');
    assert.equal(plan.id, batch.id + '/' + plan.target);
    assert.equal(plan.operator, p.operator);
    assert.equal(plan.assumeUnpaused, p.assumeUnpaused === true, 'maintenance precondition changed');
    assert.equal(plan.legacyModes, p.fixtureModeCounts?.get(plan.target) ?? null, 'legacy mode evidence changed');
    assert.equal(plan.donor, p.fixtureDonor ?? null, 'fixture donor changed');
    assert.deepEqual(plan.controllers, [p.factory, p.governance].sort(), 'controller policy changed');
    assert.deepEqual(plan.source, p.members.get(plan.target), 'source or membership changed');
    assert.deepEqual(plan.destination, p.to, 'candidate changed');
    if (plan.source.version < p.to.version) assert.deepEqual(plan.source, p.from, 'unsupported source');
    return plan;
  };
  const check = async (batch, task, expected, state) => {
    const plan = authorized(batch, task);
    const row = await island.status(plan.target);
    authorized(batch, task);
    assert.deepEqual(row.controllers, plan.controllers, 'controller drift');
    assert.equal(row.digest, expected.digest, 'installed digest changed or install outcome unresolved');
    if (state) assert.equal(row.state, state, 'unexpected management state');
    if (row.state === 'running' && plan.source.version < plan.destination.version) {
      // The registry holds an immutable module pin. There is deliberately no
      // operator flag for bypassing a missing governed pin transition.
      row.registration = await island.registration(plan.target, expected.digest === plan.destination.digest);
      authorized(batch, task);
      assert.deepEqual(row.registration, standalone, 'registry-managed or retired pool requires governed transition');
    }
    return row;
  };
  const pending = tasks => tasks.some(task => !terminal(task) && !task.failed);

  async function attempt(all, batch, task) {
    const {target, source, destination} = task.plan;
    let persistenceError = false;
    const event = (kind, detail = {}) => {
      task.events.push({number: task.events.length + 1, attempt: task.attempts, kind, stage: task.stage, ...detail});
      try { store(directory, all); } catch (error) { persistenceError = true; throw error; }
    };
    const advance = (stage, detail) => { task.stage = stage; event('advance', detail); };
    const requireBackup = async () => {
      assert.ok(task.backup);
      const backups = await island.backups(target);
      assert.deepEqual(backups.find(x => x.id === task.backup.id), task.backup, 'missing pinned backup');
    };
    const budget = async (successor, changes) => {
      const observed = !successor && changes === 0
        ? await preflightBudget(island, target, task.plan.legacyModes)
        : await island.limits(target, successor);
      if (observed === null) {
        assert.equal(task.initialLimits.legacy, true, 'operator limits disappeared');
        return;
      }
      assert.equal(observed.modes, task.initialLimits.modes + changes, 'mode counter drift');
    };
    const checkInventory = async (kind, expected, successor) => {
      const inventory = clone(await island.inspect(target, successor));
      const digest = signature(inventory);
      const mismatch = digest !== signature(expected);
      event(kind, {successor, digest, ...(mismatch ? {inventory,
        drift: classifyDrift(expected, inventory, target, task.plan.donor)} : {})});
      assert.ok(!mismatch, 'restored inventory mismatch');
    };
    const changes = () => task.mode === 2 ? 0 : 1;
    const verifyOpen = async () => {
      assert.equal(signature(task.expectedOpen), task.expectedOpenHash, 'damaged opening evidence');
      assert.equal(await island.mode(target), task.mode, 'restore outcome unresolved');
      const dispatch = await island.dispatchPaused(target, true);
      assert.ok(dispatch === false || (dispatch === null && task.dispatchAcknowledged),
        'dispatch outcome unresolved');
      await budget(true, 2 * changes());
      await checkInventory('observed-open', task.expectedOpen, true);
      return dispatch;
    };
    task.attempts++;
    task.failed = false;
    event('begin');
    try {
      if (task.stage === 'Admitted') {
        const observed = await check(batch, task, source, 'running');
        if (source.version >= destination.version) return advance('Skipped', {observed});
        const dispatch = await island.dispatchPaused(target, false);
        assert.ok(dispatch === false || (dispatch === null && task.plan.assumeUnpaused),
          'external dispatch hold or unavailable operator health');
        task.mode = await island.mode(target);
        assert.ok([0,1,2].includes(task.mode), 'unexpected mode');
        task.initialLimits = await preflightBudget(island, target, task.plan.legacyModes);
        // Keep the entire pre-fence view. Two mode changes are the only
        // permitted deltas after reopening. Do not mask changes to custody.
        task.expectedOpen = clone(await island.inspect(target, false));
        if (changes()) {
          for (const counter of [task.expectedOpen.metadata.records, task.expectedOpen.terms.epoch]) {
            counter.nat = String(BigInt(counter.nat) + 2n);
          }
        }
        task.expectedOpenHash = signature(task.expectedOpen);
        advance('Fence', {observed, limits: task.initialLimits, expected: task.expectedOpenHash, mode: task.mode, dispatch: dispatch === null ? 'assumed-unpaused' : 'unpaused'});
      }
      if (task.stage === 'Fence') {
        await check(batch, task, source, 'running');
        const live = await island.mode(target);
        assert.ok(live === task.mode || live === 2, 'business mode drift');
        await budget(false, live === 2 ? changes() : 0);
        authorized(batch, task);
        if (live !== 2) await island.setMode(target, 2);
        for (let poll = 0; ; ++poll) {
          await check(batch, task, source, 'running');
          const idle = await island.pause(target, true);
          const counts = await island.work(target, false);
          if (idle && drained(counts, task.plan.assumeUnpaused)) {
            event('drained', {counts});
            break;
          }
          assert.ok(poll < 3, 'callback or protocol drain timeout');
          event('wait', {seconds: 30, counts});
          await island.wait();
        }
        assert.equal(await island.mode(target), 2);
        assert.notEqual(await island.dispatchPaused(target, false), false, 'source dispatch fence missing');
        await budget(false, changes());
        task.frozen = clone(await island.inspect(target, false));
        assert.deepEqual(task.frozen.custody, task.expectedOpen.custody, 'custody changed while fencing');
        task.frozenHash = signature(task.frozen);
        advance('Stopping', {digest: task.frozenHash});
      }
      if (task.stage === 'Stopping') {
        const row = await check(batch, task, source);
        if (row.state !== 'stopped') {
          if (row.state === 'running') {
            assert.equal(await island.mode(target), 2, 'lost business fence');
            assert.equal(signature(await island.inspect(target, false)), task.frozenHash, 'inventory changed before stop');
          }
          await check(batch, task, source);
          await island.stop(target);
        }
        advance('Backup', {observed: await check(batch, task, source, 'stopped')});
      }
      if (task.stage === 'Backup') {
        await check(batch, task, source, 'stopped');
        assert.equal((await island.backups(target)).length, 0, 'unknown snapshot requires reconciliation');
        authorized(batch, task);
        task.backup = await island.backup(target);
        advance('Ready', {snapshot: task.backup});
      }
      if (task.stage === 'Ready') {
        await requireBackup();
        const observed = await check(batch, task, source, 'stopped');
        // Write ahead of sending KEEP. A failed or lost response NEVER
        // rewinds to Ready. Only a distinct installed target can resolve it.
        advance('Installing', {observed});
        await island.install(target);
        event('install-reply');
      }
      if (task.stage === 'Installing') {
        await requireBackup();
        const row = await check(batch, task, destination, 'stopped');
        advance('Verify', {observed: row});
      }
      if (task.stage === 'Verify') {
        await requireBackup();
        const row = await check(batch, task, destination);
        if (row.state === 'stopped') await island.start(target);
        await check(batch, task, destination, 'running');
        assert.equal(await island.pause(target, true), true, 'unexpected post-upgrade callbacks');
        assert.equal(await island.mode(target), 2, 'upgrade lost business fence');
        assert.ok(drained(await island.work(target, true), task.plan.assumeUnpaused), 'unexpected post-upgrade protocol work');
        assert.equal(signature(task.frozen), task.frozenHash, 'damaged frozen evidence');
        for (const successor of [false, true]) {
          await checkInventory('compare', task.frozen, successor);
        }
        advance('Opening', {verified: task.frozenHash});
      }
      if (task.stage === 'Opening') {
        await requireBackup();
        await check(batch, task, destination, 'running');
        assert.equal(await island.mode(target), 2, 'business fence missing');
        assert.notEqual(await island.dispatchPaused(target, true), false, 'successor dispatch fence missing');
        await budget(true, changes());
        assert.equal(signature(task.frozen), task.frozenHash, 'damaged frozen evidence');
        await checkInventory('before-dispatch', task.frozen, true);
        advance('Unpause');
      }
      if (task.stage === 'Unpause') {
        await requireBackup();
        await check(batch, task, destination, 'running');
        assert.equal(await island.mode(target), 2, 'business fence missing');
        assert.equal(signature(task.frozen), task.frozenHash, 'damaged frozen evidence');
        await checkInventory('before-restore', task.frozen, true);
        const paused = await island.dispatchPaused(target, true);
        if (paused !== false) {
          await check(batch, task, destination, 'running');
          await island.pause(target, false);
          task.dispatchAcknowledged = true;
          event('dispatch-reply');
        }
        const dispatch = await island.dispatchPaused(target, true);
        assert.ok(dispatch === false || (dispatch === null && task.dispatchAcknowledged),
          'dispatch outcome unresolved');
        await budget(true, changes());
        await checkInventory('dispatch-active', task.frozen, true);
        await check(batch, task, destination, 'running');
        // Write ahead of the only restore mutation. Once sent, the live
        // target, exact counters and custody must establish the outcome.
        advance('Restoring', {desired: task.mode});
        if (changes()) await island.setMode(target, task.mode);
        event('restore-reply');
      }
      if (task.stage === 'Restoring') {
        await requireBackup();
        await check(batch, task, destination, 'running');
        const dispatch = await verifyOpen();
        advance('Cleanup', {restored: task.mode, dispatch: dispatch === null ? 'acknowledged' : 'unpaused'});
      }
      if (task.stage === 'Cleanup') {
        const observed = await check(batch, task, destination, 'running');
        await verifyOpen();
        await check(batch, task, destination, 'running');
        const existing = (await island.backups(target)).find(row => row.id === task.backup.id);
        if (existing) {
          assert.deepEqual(existing, task.backup);
          authorized(batch, task);
          await island.remove(target, existing);
        }
        assert.ok(!(await island.backups(target)).some(row => row.id === task.backup.id));
        advance('Done', {observed});
      }
      assert.ok(terminal(task), 'unsupported journal stage');
    } catch (error) {
      if (persistenceError) throw error;
      task.failed = true;
      event('failed', {error: String(error.message).slice(0, 2048)});
    }
  }

  return {
    read,
    admit: id => exclusive(async all => {
      assert.match(id, /^[a-zA-Z0-9_-]{1,64}$/);
      assert.ok(!all.some(x => x.id === id), 'already admitted');
      const prior = all.flatMap(x => x.tasks);
      assert.ok(!pending(prior), 'queue is busy');
      const p = proposal(id);
      const tasks = p.targets.map(target => {
        principal(target);
        assert.ok(!prior.some(t => t.plan.target === target && !terminal(t)), 'unresolved target');
        const source = p.members.get(target);
        assert.ok(source, 'unknown pool');
        assert.ok(Number.isSafeInteger(source.version) && source.version > 0, 'bad installed version');
        if (source.version === p.to.version) assert.deepEqual(source, p.to, 'conflicting release');
        if (source.version > p.to.version) {
          assert.ok(![p.from.digest, p.to.digest].includes(source.digest), 'conflicting newer release');
        }
        const plan = clone({id: id + '/' + target, target, operator: p.operator, assumeUnpaused: p.assumeUnpaused === true,
          legacyModes: p.fixtureModeCounts?.get(target) ?? null, donor: p.fixtureDonor ?? null,
          controllers: [p.factory, p.governance].sort(), source, destination: p.to});
        return {plan, attempts: 0, failed: false, stage: 'Admitted', events: []};
      });
      const batch = {id, commitment: signature(tasks.map(t => t.plan)), tasks};
      for (const task of tasks) task.admission = await check(batch, task, task.plan.source, 'running');
      all.push(batch);
      store(directory, all);
      return clone(batch);
    }),
    run: () => exclusive(async all => {
      for (const batch of all) for (const task of batch.tasks) {
        if (!terminal(task) && !task.failed) await attempt(all, batch, task);
      }
    }),
    retry: (id, taskId) => exclusive(async all => {
      assert.ok(!pending(all.flatMap(b => b.tasks)), 'queue is busy');
      const batch = all.find(x => x.id === id);
      const task = batch?.tasks.find(t => t.plan.id === taskId);
      assert.ok(task?.failed && !terminal(task), 'not a failed task in this batch');
      authorized(batch, task);
      await attempt(all, batch, task);
    }),
  };
}
