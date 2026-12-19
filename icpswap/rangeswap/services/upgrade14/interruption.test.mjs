// Local transport only. The directory, management status and ledger readings
// are independent of the coordinator's durable account of what was sent.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {coordinator} from './coordinator.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const name = value => Principal.selfAuthenticating(Buffer.from(value)).toText();
const image = version => ({version, digest:sha('wasm'+version), manifest:sha('manifest'+version),
  constructorDigest:sha(Buffer.from([0]))});
const source = image(13), destination = image(14);
const registry = name('registry'), governance = name('governance'), creator = name('creator');
const [ledger0, ledger1] = [name('left'), name('right')].sort();
const batch = 'upgrade14', first = name('first'), second = name('second');
const task = pool => batch + '/' + pool;
const next = value => String(BigInt(value)+1n);

function fixture(t, count = 1, revision = 21) {
  const directory = mkdtempSync(join(tmpdir(), 'rangeswap-upgrade14-'));
  t.after(() => rmSync(directory, {recursive:true, force:true}));
  const targets = [first, second].slice(0, count).map((pool, i) =>
    ({pool, creation:String(10+i), version:13, digest:source.digest}));
  const pools = new Map(targets.map(({pool, creation}, i) => [pool, {
    member:{pool, creation, creator, ledger0, ledger1, tier:i ? 500 : 3000,
      spacing:i ? 10 : 60, hash:source.digest},
    status:{digest:source.digest, controllers:[registry, governance].sort(),
      state:'running', version:'80'},
    view:{mode:0, modes:1, epoch:'3', records:'20', paused:false,
      tip:sha(pool+'head'), parentTip:sha(pool+'prev'), lastTag:'receipt',
      business:{position:'1', available:'400', reserved:'100'},
      custody:[{balance:'3000'}, {balance:'3500'}]},
    snapshots:[], verified:[],
  }]));
  const f = {revision, approval:null, writes:[], pool:pool=>pools.get(pool)};
  const send = async (pool, op, effect, args = []) => {
    const state = f.pool(pool);
    const stage = f.open().status(batch).tasks.find(row => row.pool === pool).stage;
    f.writes.push({pool, op, stage, args});
    // Effects can occur before a lost reply, later, or never. The log counts
    // attempted sends even when the effect is deliberately withheld.
    const commit = () => {
      state.status.version = next(state.status.version);
      return effect(state);
    };
    if (f.interrupt) return f.interrupt(pool, op, commit);
    return commit();
  };
  const host = {
    actor:governance,
    package:() => ({registry, governance, path:'direct', source, destination,
      registryImage:'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf'}),
    async registry(pool, creation) {
      const {member} = f.pool(pool);
      assert.equal(creation, member.creation);
      return {revision:f.revision, approved:destination.digest, member:{...member}};
    },
    async profile(pool, creation) {
      const {member, status} = f.pool(pool);
      assert.equal(creation, member.creation);
      assert.equal(member.hash, status.digest, 'no profile while the pin disagrees');
      return {pool, creation, digest:member.hash, version:status.version};
    },
    status:async pool => structuredClone(f.pool(pool).status),
    custody:async pool=>structuredClone(f.pool(pool).view.custody),
    async observe(pool, successor) {
      const {member, status, view, verified} = f.pool(pool);
      assert.equal(status.state, 'running');
      if (successor) assert.equal(status.digest, destination.digest);
      if (member.hash === source.digest && status.digest === destination.digest &&
          view.mode === 2 && view.paused) verified.push(successor);
      const {mode, modes} = view;
      const canRestore = mode === 2 || modes < (mode === 0 ? 252 : 254);
      const can_exit = mode !== 2;
      const access = [
        {owner:creator, role:0, can_exit, can_deposit:can_exit && modes < 254 && (mode === 0 || modes === 0)},
        {owner:name('allowed'), role:2, can_exit, can_deposit:can_exit && modes < 254},
      ];
      return structuredClone({...view, canRestore, access});
    },
    work:async () => ({workflow:0, logical:0, physical:0, incoming:'0', outgoing:'0'}),
    wait:async () => {},
    mode:async pool => f.pool(pool).view.mode,
    dispatchPaused:async pool => f.pool(pool).view.paused,
    setMode:(pool, mode) => send(pool, mode === 2 ? 'fence' : 'restore', ({view}) => {
      assert.notEqual(mode, view.mode);
      Object.assign(view, {mode, modes:view.modes+1, records:next(view.records),
        epoch:next(view.epoch), parentTip:view.tip, tip:sha(view.tip+mode), lastTag:'mode'});
    }),
    pause:(pool, value) => send(pool, value ? 'pause' : 'unpause', ({view}) => {
      view.paused = value;
      return true;
    }),
    stop:pool => send(pool, 'stop', ({status}) => { status.state = 'stopped'; }),
    start:pool => send(pool, 'start', ({status}) => { status.state = 'running'; }),
    backup:pool => send(pool, 'backup', ({status, view, snapshots}) => {
      assert.deepEqual([status.state, view.mode, view.paused], ['stopped', 2, true]);
      const snapshot = {id:sha(pool+'snapshot'), taken:'123', size:'4096'};
      snapshots.push(snapshot);
      return {...snapshot};
    }),
    backups:async pool => structuredClone(f.pool(pool).snapshots),
    install:pool => send(pool, 'install', ({status, view, snapshots}) => {
      assert.equal(status.state, 'stopped');
      assert.equal(snapshots.length, 1);
      status.digest = destination.digest;
      view.paused = false;
    }),
    record:(pool, creation, expected) => send(pool, 'record', ({member, status, view}) => {
      assert.deepEqual([status.state, status.digest, view.mode, view.paused],
        ['running', destination.digest, 2, true]);
      assert.equal(member.creation, creation);
      if (f.revision !== expected || member.hash !== source.digest) return 1;
      member.hash = destination.digest;
      f.revision++;
      return 0;
    }, [creation, expected]),
    remove:(pool, saved) => send(pool, 'remove', ({snapshots}) => {
      const index = snapshots.findIndex(s => s.id === saved.id);
      assert.deepEqual(snapshots[index], saved);
      snapshots.splice(index, 1);
    }),
  };
  f.host = host;
  f.open = () => coordinator(directory, host, id => id === batch ? structuredClone(f.approval) : null);
  f.admit = async () => {
    f.approval = await f.open().review(batch, targets);
    await f.open().admit(batch);
  };
  f.run = () => f.open().run(batch);
  f.retry = (pool = first) => f.open().retry(batch, task(pool));
  f.ops = (pool = first) => f.writes.filter(w => w.pool === pool).map(w => w.op);
  f.records = () => f.writes.filter(w => w.op === 'record').map(w => [w.pool, ...w.args]);
  return f;
}

for (const successor of [false,true]) {
  test('physical callbacks block '+(successor?'registration':'stop')+' even with empty protocol work', async t=>{
    const f=fixture(t);
    await f.admit();
    const original=f.host.pause;
    let attempts=0;
    f.host.pause=async (pool,paused)=>{
      const idle=await original(pool,paused);
      if (paused && successor===(f.pool(pool).status.digest===destination.digest)) {
        attempts++;
        return successor ? undefined : false;
      }
      return idle;
    };
    const row=(await f.run()).tasks[0];
    assert.equal(row.stage,successor?'Verifying':'Pausing');
    assert.match(row.error,/SDK callbacks/);
    assert.equal(attempts,4);
    assert.equal(f.ops().includes('stop'),successor);
    assert.equal(f.ops().includes('record'),false);
    assert.equal(f.pool(first).view.paused,true);
    assert.equal(f.pool(first).snapshots.length,Number(successor));
    f.host.pause=original;
    assert.equal((await f.retry()).tasks[0].stage,'Done');
    assert.equal(f.records().length,1);
  });
}

test('a late registration at the edit limit blocks its sibling until exact readback', async t => {
  const f = fixture(t, 2, 4094);
  await f.admit();
  let delayed;
  f.interrupt = (pool, op, commit) => {
    if (pool !== first || op !== 'record') return commit();
    delayed = commit;
    throw Error('registration reply lost');
  };
  const checkWaiting = result => {
    assert.equal(result.waitingFor, task(first));
    assert.equal(result.confirmed, 0);
    assert.equal(result.tasks[0].action, 'observeRegistration');
    assert.equal(f.pool(first).view.mode, 2);
    assert.equal(f.pool(first).view.paused, true);
    assert.equal(f.pool(first).snapshots.length, 1);
    assert.deepEqual(f.ops(second), []);
    assert.deepEqual(f.records(), [[first, '10', 4094]]);
  };
  checkWaiting(await f.run());
  checkWaiting(await f.retry());
  assert.equal(f.pool(first).member.hash, source.digest);
  assert.equal(delayed(), 0);
  await f.retry();
  const result = await f.run();
  assert.deepEqual([result.waitingFor, result.confirmed, f.revision], [null, 2, 4096]);
  assert.deepEqual(result.tasks.map(row => [row.stage, row.revision]), [['Done',4095], ['Done',4096]]);
  assert.deepEqual(f.records(), [[first,'10',4094], [second,'11',4095]]);
  for (const pool of [first, second]) {
    assert.deepEqual(new Set(f.pool(pool).verified), new Set([false, true]));
    assert.equal(f.pool(pool).snapshots.length, 0);
  }
});

test('a failed drain permits the sibling to register first and only the failed task can retry', async t => {
  const f = fixture(t, 2);
  await f.admit();
  const work = f.host.work;
  f.host.work = async pool => ({...await work(), outgoing:pool === first ? '1' : '0'});
  const pending = await f.run();
  assert.equal(pending.waitingFor, null);
  assert.equal(pending.tasks[1].stage, 'Done');
  assert.equal(f.ops().includes('stop'), false);
  assert.deepEqual(f.records(), [[second,'11',21]]);
  const writes = f.writes.length;
  await assert.rejects(f.retry(second), /no such failed task/);
  await assert.rejects(f.open().retry(batch, 'another/'+first), /no such failed task/);
  assert.equal(f.writes.length, writes);
  f.host.work = work;
  const result = await f.retry();
  assert.deepEqual(f.records(), [[second,'11',21], [first,'10',22]]);
  assert.deepEqual(result.tasks.map(row => [row.stage, row.revision, row.attempts]),
    [['Done',23,2], ['Done',22,1]]);
});

test('retryAll on an idle queue recovers both failures and a repeat sends nothing', async t => {
  const f = fixture(t, 2);
  await f.admit();
  const work = f.host.work;
  f.host.work = async () => ({...await work(), physical:1});
  const stalled = await f.run();
  assert.deepEqual(stalled.tasks.map(row => row.error), ['drain incomplete', 'drain incomplete']);
  assert.deepEqual(f.records(), []);
  f.host.work = work;
  const result = await f.open().retryAll(batch);
  assert.deepEqual(result.tasks.map(row => [row.stage, row.attempts]), [['Done',2], ['Done',2]]);
  assert.deepEqual(f.records(), [[first,'10',21], [second,'11',22]]);
  const writes = f.writes.length;
  assert.deepEqual(await f.open().retryAll(batch), result);
  assert.equal(f.writes.length, writes);
});

test('retryAll cannot bypass an unconfirmed registration with a sibling still queued', async t => {
  const f = fixture(t, 2);
  await f.admit();
  f.interrupt = (_, op, commit) => {
    if (op === 'record') throw Error('registration outcome unknown');
    return commit();
  };
  const stalled = await f.run();
  assert.equal(stalled.waitingFor, task(first));
  assert.equal(stalled.tasks[1].attempts, 0);
  const writes = f.writes.length;
  await assert.rejects(f.open().retryAll(batch), /finish pending tasks first/);
  assert.deepEqual(await f.run(), stalled);
  assert.deepEqual(f.records(), [[first,'10',21]]);
  assert.equal(f.writes.length, writes);
  assert.deepEqual(f.ops(second), []);
});

test('a batch must fit before the first write even when one edit is still available', async t => {
  const f = fixture(t, 2, 4095);
  await assert.rejects(f.admit(), /insufficient registry revisions/);
  assert.deepEqual(f.open().read(), []);
  assert.deepEqual(f.writes, []);
});

test('review protects creator and allowlist entry even when numeric mode restoration is possible', async t => {
  for (const [mode, modes] of [[1,0], [1,252], [0,252]]) {
    const f = fixture(t);
    Object.assign(f.pool(first).view, {mode, modes});
    await assert.rejects(f.admit(), /cannot preserve mode and access/);
    assert.deepEqual(f.writes, []);
  }
});

test('the last safe round trip and an already fenced target preserve effective access', async t => {
  for (const [mode, modes] of [[0,251], [1,251], [2,255]]) {
    const f = fixture(t);
    Object.assign(f.pool(first).view, {mode, modes});
    const before = await f.host.observe(first, false);
    await f.admit();
    const result = await f.run();
    assert.equal(result.tasks[0].stage, 'Done', result.tasks[0].error ?? undefined);
    const after = await f.host.observe(first, true);
    assert.deepEqual([after.mode, after.modes, after.access],
      [mode, modes + (mode === 2 ? 0 : 2), before.access]);
  }
});

test('revocation while awaiting the live inventory prevents even the first fence', async t => {
  const f = fixture(t);
  await f.admit();
  const observe = f.host.observe;
  f.host.observe = async (...args) => {
    const result = await observe(...args);
    f.approval = null;
    return result;
  };
  await f.run();
  assert.equal(f.approval, null);
  assert.deepEqual(f.writes, []);
});

test('an unrelated edit before starting invalidates the unchanged destination approval', async t => {
  const f = fixture(t);
  await f.admit();
  f.revision++;
  await f.run();
  assert.deepEqual(f.writes, []);
});

test('revocation while reading the new Wire view leaves the installed pool fenced and unregistered', async t => {
  const f = fixture(t);
  await f.admit();
  const observe = f.host.observe;
  f.host.observe = async (pool, successor) => {
    const result = await observe(pool, successor);
    if (successor) f.approval = null;
    return result;
  };
  await f.run();
  assert.equal(f.approval, null);
  assert.equal(f.pool(first).status.digest, destination.digest);
  assert.equal(f.pool(first).view.mode, 2);
  assert.equal(f.pool(first).view.paused, true);
  assert.equal(f.pool(first).snapshots.length, 1);
  assert.deepEqual(f.records(), []);
});

// Neither evidence by itself suffices. A new V5 revision can refer to an
// unrelated edit, and the expected pin can survive a subsequent edit.
for (const drift of ['revision only', 'later edit', 'wrong profile', 'different creator']) {
  test('unresolved registration holds both pools on '+drift, async t => {
    const f = fixture(t, 2);
    await f.admit();
    f.interrupt = (pool, op, commit) => {
      if (op !== 'record') return commit();
      if (drift !== 'revision only') commit();
      throw Error('registration reply lost');
    };
    const start = await f.run();
    assert.equal(start.waitingFor, task(first));
    if (drift === 'revision only' || drift === 'later edit') f.revision++;
    if (drift === 'different creator') f.pool(first).member.creator = name('someone else');
    if (drift === 'wrong profile') {
      const read = f.host.profile;
      f.host.profile = async (...args) => ({...await read(...args), version:'1'});
    }
    const held = await f.retry();
    assert.deepEqual([held.confirmed, held.waitingFor], [0, task(first)]);
    assert.deepEqual(f.records(), [[first,'10',21]]);
    assert.deepEqual(f.ops(second), []);
    assert.equal(f.pool(first).view.mode, 2);
    assert.equal(f.pool(first).view.paused, true);
    assert.equal(f.pool(first).snapshots.length, 1);
  });
}

test('lost KEEP, registration, restore and delete replies recover once from durable intents', async t => {
  const f = fixture(t);
  await f.admit();
  const intents = {install:'Installing', record:'Confirming', restore:'Restoring', remove:'Removing'};
  f.interrupt = (_, op, commit) => {
    const result = commit();
    if (Object.hasOwn(intents, op)) throw Error('lost '+op+' reply');
    return result;
  };
  let state = await f.run();
  for (const [op, stage] of Object.entries(intents)) {
    assert.equal(state.tasks[0].stage, stage);
    assert.equal(f.writes.at(-1).op, op);
    assert.equal(f.writes.at(-1).stage, stage, 'intent must already exist at send time');
    state = await f.retry();
  }
  assert.equal(state.tasks[0].stage, 'Done');
  assert.equal(state.confirmed, 1);
  assert.equal(f.pool(first).snapshots.length, 0);
  assert.deepEqual(f.ops().filter(op => Object.hasOwn(intents, op)), Object.keys(intents));
});

test('a confirmed task can finish cleanup after a sibling consumed the next revision', async t => {
  const f = fixture(t, 2);
  await f.admit();
  f.interrupt = (pool, op, commit) => {
    const result = commit();
    if (pool === first && op === 'restore') throw Error('restore reply lost');
    return result;
  };
  const pending = await f.run();
  assert.deepEqual(pending.tasks.map(row => [row.stage, row.revision]),
    [['Restoring',22], ['Done',23]]);
  const result = await f.retry();
  assert.equal(result.tasks[0].stage, 'Done');
  assert.deepEqual(f.records(), [[first,'10',21], [second,'11',22]]);
  assert.equal(f.ops().filter(op => op === 'restore').length, 1);
  assert.equal(f.pool(first).snapshots.length, 0);
});

for (const [op, stage] of [['backup','TakingSnapshot'], ['install','Installing'], ['restore','Restoring']]) {
  test('missing '+op+' evidence retains the snapshot and cannot authorize a second send', async t => {
    const f = fixture(t);
    await f.admit();
    f.interrupt = (_, method, commit) => {
      if (method !== op) return commit();
      if (op === 'backup') commit(); // Unknown snapshot ID must never be adopted.
      throw Error('unknown outcome');
    };
    await f.run();
    const held = await f.retry();
    assert.equal(held.tasks[0].stage, stage);
    assert.equal(f.ops().filter(method => method === op).length, 1);
    assert.equal(f.ops().at(-1), op);
    assert.equal(f.pool(first).snapshots.length, 1);
    assert.equal(f.pool(first).view.mode, 2);
  });
}

for (const drift of ['custody', 'snapshot']) {
  test('a lost restore reply with changed '+drift+' reports possible reopening and preserves evidence', async t => {
    const f = fixture(t);
    await f.admit();
    f.interrupt = (_, op, commit) => {
      const result = commit();
      if (op === 'restore') throw Error('restore reply lost');
      return result;
    };
    const before = await f.run();
    assert.equal(before.tasks[0].possibleOpen, true);
    const {view, snapshots} = f.pool(first);
    assert.equal(view.mode, 0);
    if (drift === 'custody') view.custody[1].balance = '3499';
    else snapshots[0].taken = '124';
    const held = await f.retry();
    assert.equal(held.tasks[0].possibleOpen, true);
    assert.equal(held.tasks[0].action, 'verifyLiveState');
    assert.equal(f.ops().filter(op => op === 'restore').length, 1);
    assert.equal(f.ops().includes('remove'), false);
    assert.equal(snapshots.length, 1);
  });
}

for(const phase of ['Unpausing','Restoring']) {
  test('a version change during '+phase+' preserves the snapshot until a stable read',async t=>{
    const f=fixture(t);
    await f.admit();
    const read=f.host.observe;
    f.host.observe=async (pool,...args)=>{
      const result=await read(pool,...args);
      if(f.open().status(batch).tasks[0].stage===phase) {
        const {status}=f.pool(pool);
        status.version=next(status.version);
      }
      return result;
    };
    const [row]=(await f.run()).tasks;
    assert.equal(row.stage,phase);
    assert.match(row.error,/pool changed after/);
    assert.equal(row.possibleOpen,phase==='Restoring');
    assert.equal(f.pool(first).snapshots.length,1);
    assert.ok(!f.ops().includes('remove'));
    f.host.observe=read;
    assert.equal((await f.retry()).tasks[0].stage,'Done');
    for(const action of ['install','record','restore','remove']) {
      assert.equal(f.ops().filter(x=>x===action).length,1);
    }
  });
}
