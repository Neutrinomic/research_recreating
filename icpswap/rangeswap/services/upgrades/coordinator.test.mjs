import assert from 'node:assert/strict';
import test from 'node:test';
import {copyFileSync, mkdirSync, mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {coordinator} from './coordinator.mjs';
import {pocket, sha} from './pocket.mjs';

const key = name => Principal.selfAuthenticating(Buffer.from(name)).toText();
const governance = key('test governance'), factory = key('test factory'), target = key('test target');
const release = version => ({version, digest: sha('fixture ' + version), constructorDigest: sha('arg')});
const from = release(1), to = release(2);

function fixture(source = from) {
  const parent = fileURLToPath(new URL('target/', import.meta.url));
  mkdirSync(parent, {recursive: true});
  const directory = mkdtempSync(parent + 'unit-');
  const grant = {from, to, targets: [target], governance, factory, operator: governance,
    active: true, members: new Map([[target, source]])};
  const calls = [];
  let mode = 1;
  const island = {
    actor: governance,
    artifacts: () => ({from, to}),
    status: async () => ({state: 'running', controllers: [governance, factory].sort(), digest: source.digest}),
    registration: async () => ({registry: Principal.anonymous().toText(), creation: '0', retired: false}),
    limits: async () => ({modes: mode === 2 ? 2 : 1, canRestore: true}),
    inspect: async () => ({metadata: {records: 1n}, terms: {epoch: 1n}}),
    dispatchPaused: async () => false,
    mode: async () => mode,
    setMode: async (_, value) => { calls.push('mode'); mode = value; },
    pause: async () => { calls.push('pause'); return true; },
    work: async () => ({workflow: 1, logical: 0, physical: 0, incoming: '0', outgoing: '0'}),
    wait: async () => { calls.push('wait'); },
    install: async () => assert.fail('unexpected install'),
  };
  const open = (path = directory) => coordinator(path, island, batch => ({batch, ...grant}));
  const read = () => open().read()[0].tasks[0];
  return {island, grant, calls, open, read, directory};
}

test('adapter excludes remote PocketIC', () => {
  const client = {serverClient: {baseUrl: 'http://example.test:1234'}, instancePath: '/instances/1'};
  assert.throws(() => pocket({pic: {client}}), /loopback/);
});

test('a known newer approved image is skipped without writing to it', async () => {
  const f = fixture(release(3));
  await f.open().admit('newer');
  await f.open().run();
  assert.equal(f.read().stage, 'Skipped');
  assert.deepEqual(f.calls, []);
  const relabel = fixture({...from, version: 3});
  await assert.rejects(relabel.open().admit('bad'), /conflicting newer release/);
});

test('no legacy health assumption and pre-existing holds both fail before changing mode', async () => {
  for (const observed of [null, true]) {
    const f = fixture();
    f.island.dispatchPaused = async () => observed;
    await f.open().admit('paused');
    await f.open().run();
    assert.match(f.read().events.at(-1).error, /external dispatch hold/);
    assert.deepEqual(f.calls, []);
  }
});

test('Takt and Reactor work can never pass the physical callback gate alone', async () => {
  for (const field of ['workflow', 'logical', 'physical', 'incoming', 'outgoing']) {
    const f = fixture();
    f.island.work = async () => ({workflow: 0, logical: 0, physical: 0, incoming: '0', outgoing: '0', [field]: ['incoming', 'outgoing'].includes(field) ? '1' : 1});
    await f.open().admit('pending');
    await f.open().run();
    assert.match(f.read().events.at(-1).error, /protocol drain timeout/);
    assert.equal(f.read().stage, 'Fence');
    assert.equal(await f.island.mode(), 2);
    assert.deepEqual(f.calls, ['mode', 'pause', 'wait', 'pause', 'wait', 'pause', 'wait', 'pause']);
  }
});

test('a concurrent writer cannot race a live management observation', async () => {
  const f = fixture();
  const status = f.island.status;
  const barrier = Promise.withResolvers();
  f.island.status = async () => { await barrier.promise; return status(); };
  const admission = f.open().admit('first');
  try {
    await assert.rejects(f.open().admit('second'), {code: 'EEXIST'});
  } finally { barrier.resolve(); }
  await admission;
  assert.equal(f.open().read().length, 1);
});

test('authorization revocation during management status is checked before admission', async () => {
  const f = fixture();
  const status = f.island.status;
  f.island.status = async () => { f.grant.active = false; return status(); };
  await assert.rejects(f.open().admit('revoked'), /inactive/);
  assert.deepEqual(f.open().read(), []);
});

test('a changed image after admission never reaches the business fence', async () => {
  const f = fixture();
  await f.open().admit('drift');
  const status = f.island.status;
  f.island.status = async () => ({...await status(), digest: release(9).digest});
  await f.open().run();
  assert.match(f.read().events.at(-1).error, /installed digest changed/);
  assert.deepEqual(f.calls, []);
});

test('mode budget must be observed before the first write or bound to a fresh local fixture', async () => {
  for (const limit of [null, {modes: 253, canRestore: false}, {modes: 255, canRestore: false}]) {
    const f = fixture();
    f.island.limits = async () => limit;
    await f.open().admit('exhausted');
    await f.open().run();
    assert.match(f.read().events.at(-1).error, /limits required|insufficient mode/);
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  f.grant.fixtureModeCounts = new Map([[target, 127]]);
  f.island.limits = async () => null;
  await f.open().admit('stale-legacy');
  await f.open().run();
  assert.match(f.read().events.at(-1).error, /limits required/);
  assert.deepEqual(f.calls, []);
});

test('registration after admission blocks a changed release before any write', async () => {
  const f = fixture();
  await f.open().admit('registered');
  f.island.registration = async () => ({registry: factory, creation: '7', retired: false});
  await f.open().run();
  assert.match(f.read().events.at(-1).error, /requires governed transition/);
  assert.deepEqual(f.calls, []);
});

function releasable() {
  const f = fixture();
  let stopped = false, paused = false, mode = 1, count = 0, backup, digest = from.digest;
  const custody = {amount: 100n};
  Object.assign(f.island, {
    status: async () => ({state: stopped ? 'stopped' : 'running', controllers: [governance, factory].sort(), digest}),
    mode: async () => mode,
    setMode: async (_, value) => { f.calls.push('mode ' + value); mode = value; count++; },
    limits: async () => ({modes: count, canRestore: true}),
    inspect: async () => ({metadata: {mode, records: BigInt(10 + count)}, terms: {epoch: BigInt(3 + count)}, custody}),
    dispatchPaused: async () => paused,
    pause: async (_, value) => { f.calls.push('pause ' + value); paused = value; return true; },
    work: async () => ({workflow: 0, logical: 0, physical: 0, incoming: '0', outgoing: '0'}),
    stop: async () => { stopped = true; },
    start: async () => { stopped = false; },
    backup: async () => (backup = {id: 'abc'}),
    backups: async () => backup ? [backup] : [],
    remove: async () => { f.calls.push('delete'); backup = null; },
    install: async () => { f.calls.push('install'); digest = to.digest; },
  });
  return {...f, custody};
}

test('a process restart after mode commit resolves without a second restore or install', async () => {
  const f = releasable();
  const crash = mkdtempSync(f.directory + '-restart-');
  const mode = f.island.setMode;
  f.island.setMode = async (target, value) => {
    await mode(target, value);
    if (value === 1) {
      // The exact last durable image before the reply or any error event.
      copyFileSync(f.directory + '/batches.json', crash + '/batches.json');
      throw Error('writer gone');
    }
  };
  await f.open().admit('restart');
  await f.open().run();
  assert.equal(f.open(crash).read()[0].tasks[0].failed, false);
  assert.equal(f.open(crash).read()[0].tasks[0].stage, 'Restoring');
  await f.open(crash).run();
  assert.equal(f.open(crash).read()[0].tasks[0].stage, 'Done');
  for (const command of ['install', 'mode 1', 'delete']) assert.equal(f.calls.filter(c => c === command).length, 1);
});

test('uncertain mode send stays held when the original mode is not observed', async () => {
  const f = releasable();
  const mode = f.island.setMode;
  f.island.setMode = async (target, value) => {
    if (value === 1) { f.calls.push('uncertain'); throw Error('delivery uncertain'); }
    await mode(target, value);
  };
  await f.open().admit('unsent');
  await f.open().run();
  await f.open().retry('unsent', f.read().plan.id);
  assert.equal(f.read().stage, 'Restoring');
  assert.match(f.read().events.at(-1).error, /restore outcome unresolved/);
  assert.equal(f.calls.filter(c => c === 'uncertain').length, 1);
  assert.equal((await f.island.backups()).length, 1);
});

test('custody drift after the mode reply is lost prevents backup deletion', async () => {
  const f = releasable();
  const mode = f.island.setMode;
  f.island.setMode = async (target, value) => {
    await mode(target, value);
    if (value === 1) throw Error('reply lost');
  };
  await f.open().admit('late-drift');
  await f.open().run();
  f.custody.amount++;
  await f.open().retry('late-drift', f.read().plan.id);
  assert.equal(f.read().stage, 'Restoring');
  assert.match(f.read().events.at(-1).error, /inventory mismatch/);
  assert.equal((await f.island.backups()).length, 1);
  assert.equal(f.calls.filter(c => c === 'mode 1').length, 1);
});
