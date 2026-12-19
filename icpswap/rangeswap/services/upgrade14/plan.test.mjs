import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {V5} from './images.mjs';
import {restorable, review} from './plan.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const name = value => Principal.selfAuthenticating(Buffer.from(value)).toText();
const registry = name('registry'), governance = name('governance'), creator = name('creator');
const image = version => ({version, digest:hash('module' + version),
  manifest:hash('manifest' + version), constructorDigest:hash(Buffer.of(0))});
const source = image(13), destination = image(14);
const selection = (n, version = () => 13) => Array.from({length:n}, (_, i) => {
  const {version:v, digest} = image(version(i));
  return {pool:name('pool' + i), creation:String(i+1), version:v, digest};
});

// Only the read methods used by review are available. Skipped pools must still
// agree with all three independent sources of identity and release information.
function fixture(items = selection(1), revision = 50) {
  const pkg = structuredClone({registry, governance, registryImage:V5, path:'direct', source, destination});
  const rows = new Map(items.map(({pool, creation, digest}, i) => {
    const [ledger0, ledger1] = [name('left' + i), name('right')].sort();
    const member = {pool, creation, creator, ledger0, ledger1, tier:3000, spacing:60, hash:digest};
    const version = String(90 + i);
    return [pool, {
      entry:{revision, member, approved:destination.digest},
      status:{version, digest, state:'running', controllers:[registry, governance].sort()},
      profile:{pool, creation, version, digest},
      view:{mode:0, modes:1, epoch:'3', records:'20', paused:false, canRestore:true,
        tip:hash('tip'), parentTip:hash('parent'), lastTag:'receipt',
        access:[{owner:creator, can_deposit:true, can_exit:true}],
        business:{available:'400', reserved:'100'}, custody:[{balance:'500'}]},
      backups:[],
    }];
  }));
  const observed = [], snapshots = [], profiles = new Set();
  const host = {
    actor:governance,
    package:() => pkg,
    registry:async pool => structuredClone(rows.get(pool).entry),
    status:async pool => structuredClone(rows.get(pool).status),
    async profile(pool) {
      profiles.add(pool);
      return structuredClone(rows.get(pool).profile);
    },
    async observe(pool, successor) {
      assert.equal(successor, false);
      observed.push(pool);
      return structuredClone(rows.get(pool).view);
    },
    async backups(pool) {
      snapshots.push(pool);
      return structuredClone(rows.get(pool).backups);
    },
  };
  return {host, pkg, items, rows, observed, snapshots, profiles, first:rows.get(items[0]?.pool)};
}

test('128 C13 creations fit exactly at revision 3968 and preserve the selected order', async () => {
  const f = fixture(selection(128).reverse(), 3968);
  const plan = await review(f.host, 'Last_128', f.items);
  assert.equal(plan.revision, 3968);
  assert.deepEqual(plan.package, f.pkg);
  assert.deepEqual(plan.targets.map(t => t.id), f.items.map(t => 'Last_128/' + t.pool));
  assert.deepEqual(f.observed, f.items.map(t => t.pool));
  assert.deepEqual(f.snapshots, f.observed);
  for (const [i, item] of f.items.entries()) {
    const target = plan.targets[i], row = f.rows.get(item.pool);
    assert.deepEqual(target.member, row.entry.member);
    assert.equal(target.management, row.status.version);
    assert.equal(target.initial.tip, row.view.tip);
    for (const key of ['access', 'business', 'custody']) {
      assert.equal(target.initial[key], hash(JSON.stringify(row.view[key])));
    }
  }
  const original = JSON.stringify(plan);
  f.pkg.path = 'chain';
  f.items[0].creation = '42';
  f.first.entry.member.tier = 500;
  assert.equal(JSON.stringify(plan), original, 'approval retained a reference to mutable input');
});

test('one additional planned registration or one additional target exceeds capacity', async () => {
  for (const [count, revision] of [[128,3969], [2,4095], [1,4096]]) {
    const f = fixture(selection(count), revision);
    await assert.rejects(review(f.host, 'overflow', f.items), /insufficient registry revisions/);
  }
  const f = fixture(selection(129, () => 14), 1);
  await assert.rejects(review(f.host, 'too_many', f.items), /batch size/);
  assert.equal(f.profiles.size, 0);
});

test('current and newer pools need verification but consume no registration revision', async () => {
  for (const edits of [0, 1, 64]) {
    const items = selection(128, i => i % 2 === 0 && i < edits*2 ? 13 : 14 + i%2);
    const f = fixture(items, 4096 - edits);
    const {targets, revision} = await review(f.host, 'mixed', items);
    const pending = items.filter(t => t.version === 13).map(t => t.pool);
    assert.equal(revision + pending.length, 4096);
    assert.equal(targets.length, 128);
    assert.deepEqual(f.profiles, new Set(items.map(t => t.pool)));
    assert.deepEqual(f.observed, pending);
    assert.deepEqual(f.snapshots, pending);
    for (const target of targets) assert.equal(Object.hasOwn(target, 'initial'), target.version === 13);
  }
  const f = fixture(selection(2, () => 15), 4096);
  f.first.profile.digest = destination.digest;
  await assert.rejects(review(f.host, 'skip', f.items), /active profile changed/);
});

test('reject malformed batch IDs, selections, conflicting release labels and duplicate identities', async () => {
  const f = fixture();
  for (const id of ['', '-batch', 'a/b', 'a.b', 'a'.repeat(65), 1, null]) {
    await assert.rejects(review(f.host, id, f.items));
  }
  for (const items of [[], null, {}, [null]]) await assert.rejects(review(f.host, 'batch', items));
  for (const patch of [
    {creation:'0'}, {creation:'01'}, {creation:1}, {creation:String(1n << 64n)},
    {pool:'aaaaa-aa'}, {pool:'2vxsx-fae'}, {pool:registry}, {pool:governance},
    {pool:name('pool').toUpperCase()}, {pool:'invalid'}, {extra:true},
    {version:12}, {version:'13'}, {version:13.5}, {version:2**53},
    {digest:destination.digest}, {version:14}, {version:15}, {version:15, digest:destination.digest},
    {version:15, digest:'F'.repeat(64)}, {version:15, digest:'0'.repeat(63)},
  ]) {
    const row = {...f.items[0], ...patch};
    const malformed = fixture([row]);
    await assert.rejects(review(malformed.host, 'batch', [row]), JSON.stringify(patch));
  }
  for (const key of ['pool','creation']) {
    const items = selection(2);
    items[1][key] = items[0][key];
    await assert.rejects(review(fixture(items).host, 'batch', items), /duplicate identity/);
  }
});

test('invalid authority, membership, management or inventory evidence prevents review', async () => {
  for (const revision of [0, -1, 1.5, '1', 4097]) {
    const f = fixture(selection(1, () => 14), revision);
    await assert.rejects(review(f.host, 'invalid', f.items), /insufficient registry revisions/);
  }
  for (const change of [
    f => f.host.actor = creator,
    f => f.pkg.registryImage = source.digest,
    f => f.pkg.source.manifest = '',
    f => f.pkg.destination.version = 15,
    f => f.pkg.path = 'unknown',
    f => f.first.entry.approved = source.digest,
    f => f.first.entry.member.creation = '2',
    f => f.first.entry.member.hash = destination.digest,
    f => f.first.entry.member.ledger1 = f.first.entry.member.ledger0,
    f => f.first.entry.member.tier = 0,
    f => f.first.entry.member.spacing = 0.1,
    f => f.first.status.version = '-1',
    f => f.first.status.controllers.push(creator),
    f => f.first.status.state = 'stopped',
    f => f.first.profile.version = '91',
    f => f.first.backups.push({id:'unowned'}),
    f => f.first.view.mode = 3,
    f => f.first.view.modes = 256,
    f => f.first.view.records = '01',
    f => f.first.view.parentTip = '',
    f => f.first.view.access = [],
    f => f.first.view.custody = null,
    f => f.first.view.paused = true,
    f => f.first.view.canRestore = false,
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(review(f.host, 'invalid', f.items), String(change));
  }
});

test('do not mix registry revisions or management versions across observations', async () => {
  const f = fixture(selection(2));
  f.rows.get(f.items[1].pool).entry.revision++;
  await assert.rejects(review(f.host, 'mixed', f.items), /registry evidence changed/);
  const g = fixture();
  g.host.backups = async () => {
    g.first.status.version = g.first.profile.version = '91';
    return [];
  };
  await assert.rejects(review(g.host, 'changed', g.items), /pool changed during review/);
});

// Independently apply the two Action::Mode guards in src/book/mod.rs and
// compare Data::permitted in src/book/policy.rs across all active user roles.
function transition(mode, used, next) {
  if (mode === next || used === 255) return null;
  if (used >= 253 && next === 0) return null;
  if (used === 253 && mode !== 2 && next !== 2) return null;
  if (used === 254 && next !== 1) return null;
  return used + 1;
}

function access(mode, used) {
  return ['trader','creator','allow','admin','deny'].map(role => {
    const exit = mode !== 2 && role !== 'deny';
    const privileged = role === 'allow' || role === 'admin' || (role === 'creator' && used === 0);
    return {role, can_exit:exit, can_deposit:exit && used < 254 && (mode === 0 || privileged)};
  });
}

test('all 768 mode and counter values preserve effective entry and exit rights or refuse review', async () => {
  const f = fixture(), accepted = [0,0,0];
  for (let mode = 0; mode <= 2; mode++) {
    for (let modes = 0; modes <= 255; modes++) {
      const current = access(mode, modes);
      const fenced = mode === 2 ? modes : transition(mode, modes, 2);
      const after = mode === 2 || fenced === null ? fenced : transition(2, fenced, mode);
      const expected = after !== null && JSON.stringify(current) === JSON.stringify(access(mode, after));
      // OperatorLimits reports only the numeric restoration budget.
      const canRestore = [modes < 252, modes < 254, true][mode];
      const view = {...f.first.view, mode, modes, canRestore, access:current};
      const label = 'mode ' + mode + ' with ' + modes + ' changes';
      assert.equal(restorable(view), expected, label);
      assert.equal(restorable({...view, paused:true}), false, label);
      assert.equal(restorable({...view, canRestore:false}), false, label);
      f.first.view = view;
      const result = review(f.host, 'permissions', f.items);
      if (expected) {
        const {targets:[{initial}]} = await result;
        assert.deepEqual([initial.mode,initial.modes], [mode,modes], label);
        accepted[mode]++;
      } else {
        await assert.rejects(result, /cannot preserve mode and access/, label);
      }
    }
  }
  assert.deepEqual(accepted, [252,251,256]);
});
