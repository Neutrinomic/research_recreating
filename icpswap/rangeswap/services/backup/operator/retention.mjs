// Disposable PocketIC fixture only. All enrolled copies stay immutable.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, named, setup} from '../../../test/rehearse.mjs';
import {continuity} from '../continuity.mjs';
import {fixtureKey, fixtureVault} from '../fixture.mjs';
import {manifest} from './manifest.mjs';
import {sha} from '../verify.mjs';
export {args} from '../../../test/chunked.mjs';

function peer({pic, sender, baseline}, source) {
  return {
    source,
    async moduleHash() {
      const arg = IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: source}]);
      const reply = await pic.updateCall({canisterId: Principal.managementCanister(), sender,
        targetSubnetId: await pic.getCanisterSubnetId(source), method: 'canister_status', arg});
      const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
      return Buffer.from(status.module_hash[0]).toString('hex');
    },
    query(name, ...args) {
      const method = baseline.wire[name];
      assert.equal(method.mode, 'query');
      return pic.queryCall({canisterId: source, sender, method: method.methodName, arg: method.encodeRequest(args)});
    },
  };
}

async function inventory(directory) {
  const values = new Map();
  for (const name of await readdir(directory)) {
    assert.match(name, /^[a-f0-9]{64}$/);
    values.set(name, sha(await readFile(join(directory, name))));
  }
  return values;
}

async function exercise(ctx, directory) {
  const {pic, baseline: image, sender} = ctx;
  const first = await setup(ctx);
  const second = await setup(ctx, {fresh: true});
  const a = first.canisterId.toText();
  const b = second.canisterId.toText();
  const sites = new Map([[a, first], [b, second]]);
  const key = await fixtureKey();
  const storage = () => fixtureVault(directory, key);
  const config = async ({canisterId: source}) => ({
    source, image, vault: storage(), clock: async () => Math.floor(await pic.getTime()),
    rootKey: new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(source))),
  });
  const pools = [await config(first), await config(second)];
  const firstReader = continuity(pools[0]);
  const secondReader = continuity(pools[1]);
  const firstPeer = peer(ctx, first.canisterId);
  const secondPeer = peer(ctx, second.canisterId);
  const publish = async () => { await pic.advanceTime(1001); await pic.tick(6); };

  // Trusted head is intentionally external to the encrypted object store.
  let current = null;
  const head = {
    read: () => current,
    compareAndSwap(expected, next) {
      if (current !== expected) return false;
      current = next;
      return true;
    },
  };
  // Exercise the real caller guard on every pool, including at publication.
  const permission = principal => async (_action, sources) => {
    for (const {pool} of sources) await sites.get(pool).as(principal)('certified_tip');
    return principal;
  };
  const open = (overrides = {}) => manifest({
    pools, vault: storage(), head, authorize: permission(sender), ...overrides,
  });
  const local = (overrides = {}) => open({allowLocalRetirement: true, ...overrides});
  const confirm = p => 'RETIRE ' + p.pool + ' ' + p.revision + ' ' + p.token;
  const admin = local();

  await publish();
  const a1 = await firstReader.pin(firstPeer);
  const b1 = await secondReader.pin(secondPeer);
  await secondReader.resume(b1, secondPeer);
  assert.equal((await admin.list()).count, 0);
  assert.equal(current, null);
  await assert.rejects(admin.enroll(a, a1), /unsealed/);
  await assert.rejects(admin.enroll(a, b1), /wrong receipt scope/);
  await firstReader.resume(a1, firstPeer);
  for (const principal of [Principal.anonymous(), alice]) {
    const outsider = local({authorize: permission(principal)});
    await assert.rejects(outsider.version(), /controller required/);
    await assert.rejects(outsider.list(), /controller required/);
    await assert.rejects(outsider.enroll(a, a1), /controller required/);
    await assert.rejects(outsider.inspect(a, 1), /controller required/);
    await assert.rejects(outsider.planRetention(a, 1), /controller required/);
  }
  assert.equal(current, null);
  const firstEntry = await admin.enroll(a, a1);
  assert.equal(firstEntry.revision, 1);
  const initial = current;
  assert.deepEqual(await open().enroll(a, a1), firstEntry);
  await assert.rejects(admin.enroll(a, a1, {hold: true}), /revision conflict/);
  assert.equal(current, initial);

  for (const mode of [1, 2]) {
    assert.equal(await first.admin('set_mode', mode), true);
    await publish();
    const receipt = await firstReader.pin(firstPeer);
    await firstReader.resume(receipt, firstPeer);
    const entry = await admin.enroll(a, receipt, {hold: mode === 1});
    assert.equal(entry.revision, mode + 1);
  }
  const old = await admin.planRetention(a, 1);
  const page = await admin.list({limit: 2});
  assert.equal(page.count, 3);
  assert.deepEqual(page.items.map(v => v.revision), [1, 2]);
  assert.equal((await admin.list({limit: 2, cursor: page.next})).items[0].revision, 3);
  await assert.rejects(admin.list({cursor: page.next, pool: a}), /stale cursor/);
  await admin.enroll(b, b1);
  await assert.rejects(admin.list({cursor: page.next}), /stale cursor/);
  await assert.rejects(admin.retire(old, confirm(old)), /stale retention plan/);
  const version = await admin.version();
  assert.equal(version.generation, 4);
  assert.deepEqual([version.schema, version.continuity, version.rechain], [1, 1, 3]);
  assert.ok(version.sources.length === 2 && version.sources.every(v => v.wasm === image.wasmSha256));
  await assert.rejects(local({pools: [pools[0]]}).list(), /manifest unavailable/);
  const before = await inventory(directory);
  const prior = current;
  assert.equal((await admin.list({pool: b})).count, 1);
  assert.equal((await admin.inspect(a, 1)).verified, true);
  await assert.rejects(admin.list({limit: 0}), /invalid list options/);
  await assert.rejects(admin.list({limit: 33}), /invalid list options/);
  await assert.rejects(admin.planRetention(a), /exact revision required/);
  await assert.rejects(admin.planRetention(b, 3), /revision not enrolled/);
  for (const [pool, revision, reason] of [[a, 2, 'held'], [a, 3, 'latest'], [b, 1, 'latest']]) {
    const plan = await admin.planRetention(pool, revision);
    assert.equal(plan.reason, reason);
    assert.equal(plan.eligible, false);
    await assert.rejects(admin.retire(plan, confirm(plan)), /protected revision/);
  }
  const plan = await admin.planRetention(a, 1);
  assert.equal(plan.eligible, true);
  assert.equal(plan.retainedRevision, 3);
  await assert.rejects(open().retire(plan, confirm(plan)), /retirement disabled/);
  await assert.rejects(admin.retire(plan, 'yes'), /explicit confirmation/);
  await assert.rejects(admin.retire({...plan, copy: b1.id}, confirm(plan)), /stale retention plan/);
  await assert.rejects(admin.retire({...plan, pool: b}, confirm(plan)), /protected revision/);
  assert.equal(current, prior);
  assert.deepEqual(await inventory(directory), before);

  const vault = storage();
  const unseen = {...vault, get: async name => name.includes(a1.id + '/page/') ? null : vault.get(name)};
  const missing = local({pools: [{...pools[0], vault: unseen}, pools[1]]});
  await assert.rejects(missing.inspect(a, 1), /missing stored page/);
  await assert.rejects(missing.retire(plan, confirm(plan)), /missing stored page/);
  await assert.rejects(local({vault: {...vault, get: async () => null}}).list(), /manifest unavailable/);
  const tampered = {...vault, async get(path) {
    const bytes = await vault.get(path);
    bytes[0] ^= 1;
    return bytes;
  }};
  await assert.rejects(local({vault: tampered}).list(), /manifest unavailable/);

  const temporary = named('temporary-backup-operator');
  const set = (site, controllers) => pic.updateCanisterSettings({
    canisterId: site.canisterId, sender, controllers,
  });
  await set(first, [sender, temporary]);
  const permit = permission(temporary);
  await assert.rejects(local({authorize: permit}).list(), /controller required/);
  await set(second, [sender, temporary]);
  try {
    const delegated = local({authorize: permit});
    await assert.rejects(delegated.retire(plan, confirm(plan)), /stale retention plan/);
    const elected = await delegated.planRetention(a, 1);
    // Revoke between the immutable write and the independent head update.
    const revoking = {...vault, async create(name, value) {
      await vault.create(name, value);
      await set(second, [sender]);
    }};
    await assert.rejects(local({authorize: permit, vault: revoking}).retire(elected, confirm(elected)),
      /controller required/);
  } finally {
    await set(first, [sender]);
    await set(second, [sender]);
  }
  assert.equal(current, prior);
  const race = local({head: {...head, compareAndSwap: () => false}});
  await assert.rejects(race.retire(plan, confirm(plan)), /stale manifest/);
  assert.equal(current, prior);
  assert.equal((await admin.retire(plan, confirm(plan))).retired, true);
  await assert.rejects(admin.retire(plan, confirm(plan)), /protected revision/);

  const reopened = open();
  assert.equal((await reopened.list()).count, 3);
  assert.equal((await reopened.list({includeRetired: true})).count, 4);
  assert.equal((await reopened.inspect(a, 1)).retired, true);
  assert.equal((await reopened.inspect(b, 1)).retired, false);
  assert.equal((await reopened.inspect(a, 2)).held, true);
  assert.equal((await reopened.version()).generation, 5);
  assert.equal((await firstReader.verify(a1)).records, 1);
  const after = await inventory(directory);
  for (const [name, digest] of before) assert.equal(after.get(name), digest);
}

export async function seed(ctx) {
  const target = fileURLToPath(new URL('../target/', import.meta.url));
  await mkdir(target, {recursive: true});
  const directory = await mkdtemp(join(target, 'disposable-manifest-'));
  try {
    await exercise(ctx, directory);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
  return 'Verified opt-in listing, protected revisions, revocation and one logical retirement. All prior encrypted objects were unchanged.';
}
