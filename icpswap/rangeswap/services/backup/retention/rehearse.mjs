// Disposable PocketIC fixture only. The load call below targets only the two
// just-installed fixture pools. The bulk operator has no such capability.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, setup, intent, waitFor} from '../../../test/rehearse.mjs';
import {pocket} from '../../upgrades/pocket.mjs';
import {continuity} from '../continuity.mjs';
import {fixtureKey, fixtureVault} from '../fixture.mjs';
import {manifest} from '../operator/manifest.mjs';
import {sha} from '../verify.mjs';
import {fixtureHead} from './fixture-head.mjs';
import {bulk} from './bulk.mjs';
export {args} from '../../../test/chunked.mjs';

const id = site => site.canisterId.toText();
const signature = value => sha(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v));
async function contents(directory) {
  const values = new Map();
  for (const name of await readdir(directory)) values.set(name, sha(await readFile(join(directory, name))));
  return values;
}

async function exercise(ctx, directory) {
  const {pic, baseline: image, sender} = ctx;
  const island = pocket(ctx);
  // Pin the reviewed, locally seeded fixture build before installing peers.
  assert.equal(image.wasmSha256, '82d5a4e2a4c4c0a52671d9b275dae0f362224c60397fb95b05d7f29981e78276');
  const first = await setup(ctx), second = await setup(ctx, {fresh: true});
  const sites = new Map([[id(first), first], [id(second), second]]);
  const key = await fixtureKey();
  const objects = join(directory, 'objects'), pins = join(directory, 'trusted');
  await mkdir(objects);
  await mkdir(pins);
  const storage = () => fixtureVault(objects, key);
  const grant = {epoch: 1, active: true, approved: null};
  const trusted = () => fixtureHead(pins, () => grant);
  const clock = async () => Math.floor(await pic.getTime());
  let observedAt = await clock();
  const tick = async () => {
    await pic.advanceTime(1001);
    await pic.tick(6);
    observedAt = await clock();
  };
  const recoveries = new Map();
  const permission = who => async (_action, sources) => {
    for (const {pool} of sources) await sites.get(pool).as(who)('certified_tip');
    assert.equal(grant.active, true, 'revoked host');
    return who;
  };
  // The fixture has one possible customer and two known external ledgers.
  async function inventory(f) {
    const meta = await f.admin('metadata'), balances = await f.desk('balances');
    const ledgers = [];
    for (const [asset, token] of [f.token0, f.token1].entries()) {
      const blocks = await token.history();
      assert.equal(blocks.log_length, BigInt(blocks.blocks.length));
      const vault = await token.balance(f.canisterId);
      assert.equal(vault, meta['inventory' + asset] + balances['available' + asset] + balances['reserved' + asset]);
      ledgers.push({ledger: token.id.toText(), vault, wallet: await token.balance(alice), blocks: blocks.blocks});
    }
    return signature({pool: id(f), meta, balances, terms: await f.desk('pool_terms'),
      operation: await f.desk('operation', 1n), ledgers});
  }
  async function config(f) {
    const source = f.canisterId, pool = id(f);
    const rootKey = new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(source)));
    const peer = {
      source,
      moduleHash: async () => (await island.status(pool)).digest,
      status: async () => ({pool, ...await island.status(pool)}),
      snapshots: () => island.backups(pool),
      inventory: () => inventory(f),
      query(name, ...args) {
        const method = image.wire[name];
        assert.equal(method.mode, 'query');
        return pic.queryCall({canisterId: source, sender, method: method.methodName, arg: method.encodeRequest(args)});
      },
    };
    return {image, rootKey, source, vault: storage(), clock, peer, recovery: () => recoveries.get(pool)};
  }
  const pools = [await config(first), await config(second)];
  const current = () => manifest({pools, vault: storage(), head: trusted().enrollment, authorize: permission(sender)});
  const open = (overrides = {}) => bulk({pools, vault: storage(), head: trusted(), clock: () => observedAt,
    maxAgeMs: 120_000, allowLocalRetirement: true, authorize: permission(sender), ...overrides});
  const capture = async (conf, hold = false) => {
    await tick();
    const reader = continuity(conf);
    const receipt = await reader.pin(conf.peer);
    await reader.resume(receipt, conf.peer);
    await current().enroll(conf.source.toText(), receipt, {hold});
    return receipt;
  };
  const earlier = [await capture(pools[0]), await capture(pools[1])];
  // An ICRC-2 debit committed but the reply could not be decoded.
  await first.token0.mint(alice, 704n);
  await first.token0.approve(alice, 702n);
  await first.token0.fault(2);
  assert.equal(await first.desk('submit', intent(1, 4, 700, {expires: first.expires})), 0);
  await waitFor(pic, first.desk, 1n, op => op.funding.state === 3);
  assert.equal((await first.admin('operator_health')).pending_operations, 1);
  const protectedCopy = await capture(pools[0], true);
  // Isolate this source for the live pending-work check so iteration order
  // cannot cause a different source's absent recovery to mask the refusal.
  const reason = 'Reviewed redundant revisions and tested both original snapshots';
  const singleHead = {manifest: null};
  const single = manifest({pools: [pools[0]], vault: storage(), authorize: permission(sender),
    head: {read: () => singleHead.manifest, compareAndSwap(old, next) {
      if (old !== singleHead.manifest) return false;
      singleHead.manifest = next; return true;
    }}});
  await single.enroll(id(first), earlier[0]);
  await single.enroll(id(first), protectedCopy, {hold: true});
  assert.equal((await single.planRetention(id(first), earlier[0].revision)).eligible, true);
  const pending = open({pools: [pools[0]], head: {read: () => ({...singleHead, audit: null, epoch: 1})}});
  await assert.rejects(pending.preview(reason), /pending liability/);
  assert.equal(await first.desk('reconcile', 1n, 0), true);
  assert.equal((await waitFor(pic, first.desk, 1n)).funding.block.some, 1n);
  assert.equal((await first.desk('balances')).available0, 700n);
  const latest = [];
  for (const [i, f] of [first, second].entries()) {
    const conf = pools[i], pool = id(f);
    assert.equal(await f.admin('set_mode', 2), true);
    assert.equal((await f.admin('set_dispatch_paused', true)).paused, true);
    const receipt = await capture(conf);
    latest.push(receipt);
    const before = await conf.peer.inventory();
    assert.equal((await f.admin('operator_health')).pending_operations, 0);
    await island.stop(pool);
    const snapshot = await island.backup(pool);
    assert.deepEqual(await island.backups(pool), [snapshot]);
    // Only the fresh disposable source is ever restored. Never transfer an
    // image to another canister, resume an unfenced pool or delete a snapshot.
    assert.equal(sites.get(pool), f);
    const canister_id = f.canisterId;
    const type = IDL.Record({canister_id: IDL.Principal, snapshot_id: IDL.Vec(IDL.Nat8),
      sender_canister_version: IDL.Opt(IDL.Nat64)});
    await pic.updateCall({canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canister_id), method: 'load_canister_snapshot',
      arg: IDL.encode([type], [{canister_id, snapshot_id: Buffer.from(snapshot.id, 'hex'), sender_canister_version: []}])});
    assert.equal((await island.status(pool)).state, 'stopped');
    await island.start(pool);
    await tick();
    const restored = await conf.peer.inventory();
    assert.equal(restored, before);
    const {version, controllers} = await island.status(pool);
    recoveries.set(pool, {pool, wasm: image.wasmSha256, network: sha(conf.rootKey), receipt,
      snapshot, controllers, inventory: before, restored, version, testedAt: observedAt});
  }
  const initial = trusted().read();
  const preview = await open().preview(reason);
  assert.equal(preview.review.selected.length, 2);
  assert.equal(preview.review.keep.length, 3);
  assert.equal(preview.review.keep.filter(r => r.held).length, 1);
  const confirm = card => 'RETIRE REDUNDANT ' + card.token;
  const approved = card => open().clearAllBackupData(card, confirm(card));
  const before = await contents(objects);
  assert.equal((await current().list()).count, 5);
  assert.deepEqual(await open().audit(), []);
  await assert.rejects(open({authorize: permission(alice)}).preview(reason), /controller required/);
  await assert.rejects(open({authorize: async action => action === 'read' ? sender : alice}).preview(reason),
    /operator changed/);
  await assert.rejects(open({allowLocalRetirement: false}).clearAllBackupData(preview, confirm(preview)), /disabled/);
  await assert.rejects(open().clearAllBackupData(preview, 'yes'), /confirmation/);
  const edited = structuredClone(preview);
  edited.review.selected.pop();
  await assert.rejects(approved(edited), /edited/);
  const recovery = recoveries.get(id(second));
  for (const [change, why] of [[null, /missing or unrelated/], [{...recovery, receipt: latest[0]}, /authoritative/],
    [{...recovery, restored: '0'.repeat(64)}, /mismatched/], [{...recovery, version: '0'}, /changed source/],
    [{...recovery, snapshot: {...recovery.snapshot, id: '00'}}, /snapshot unavailable/]]) {
    recoveries.set(id(second), change);
    await assert.rejects(approved(preview), why);
  }
  recoveries.set(id(second), recovery);
  const stale = open({clock: () => observedAt + 120_001});
  await assert.rejects(stale.clearAllBackupData(preview, confirm(preview)), /expired/);
  const bad = storage();
  const corrupt = {...pools[0], vault: {...bad, get: async path =>
    path.includes(latest[0].id + '/page/') ? null : bad.get(path)}};
  await assert.rejects(open({pools: [corrupt, pools[1]]}).preview(reason), /missing stored page/);
  const missingHold = {...pools[0], vault: {...bad, get: async path =>
    path.includes(protectedCopy.id + '/page/') ? null : bad.get(path)}};
  await assert.rejects(open({pools: [missingHold, pools[1]]}).preview(reason), /missing stored page/);
  assert.deepEqual(trusted().read(), initial);
  assert.deepEqual(await contents(objects), before);
  // An interruption before the second staged update leaves the whole old
  // set visible, including the first candidate. Reopen using the durable head.
  const store = storage();
  let writes = 0;
  const broken = open({vault: {...store, async create(name, bytes) {
    await store.create(name, bytes);
    if (++writes === 1) throw Error('interrupted after staging one');
  }}});
  await assert.rejects(broken.clearAllBackupData(preview, confirm(preview)), /interrupted/);
  assert.equal((await current().list()).count, 5);
  assert.deepEqual(trusted().read(), initial);
  assert.deepEqual(await open().audit(), []);
  for (const [i, conf] of pools.entries()) {
    assert.equal((await current().inspect(conf.source.toText(), latest[i].revision)).verified, true);
    assert.deepEqual(await conf.peer.snapshots(), [recoveries.get(conf.source.toText()).snapshot]);
  }
  const failing = open({vault: {...store, async create(name, bytes) {
    await store.create(name, bytes);
    if (name.includes('backup-bulk/')) grant.active = false;
  }}});
  await assert.rejects(failing.clearAllBackupData(preview, confirm(preview)), /revoked/);
  grant.active = true;
  await assert.rejects(approved(preview), /publication refused/);
  assert.deepEqual(trusted().read(), initial);
  const lostSnapshot = open({vault: {...store, async create(name, bytes) {
    await store.create(name, bytes);
    if (name.includes('backup-bulk/')) recoveries.delete(id(second));
  }}});
  grant.approved = preview.token;
  await assert.rejects(lostSnapshot.clearAllBackupData(preview, confirm(preview)), /missing or unrelated/);
  recoveries.set(id(second), recovery);
  assert.deepEqual(trusted().read(), initial);
  grant.epoch = 2;
  await assert.rejects(approved(preview), /stale manifest or policy/);
  const reviewed = await open().preview(reason);
  grant.approved = reviewed.token;
  const base = trusted();
  const lost = open({head: {...base, publish(...args) {
    assert.equal(base.publish(...args), true);
    throw Error('lost publication reply');
  }}});
  await assert.rejects(lost.clearAllBackupData(reviewed, confirm(reviewed)), /lost publication reply/);
  const records = await open().audit();
  assert.equal(records.length, 1);
  assert.equal(records[0].token, reviewed.token);
  assert.equal(records[0].id, trusted().read().audit);
  assert.equal(records[0].next, trusted().read().manifest);
  const noAudit = open({vault: {...store, get: async path =>
    path.includes('backup-bulk/') ? null : store.get(path)}});
  await assert.rejects(noAudit.audit(), /audit unavailable/);
  await assert.rejects(open({authorize: permission(alice)}).audit(), /controller required/);
  assert.deepEqual(await open().audit(), records);
  await assert.rejects(approved(reviewed), /stale manifest/);
  assert.equal((await current().list()).count, 3);
  assert.equal((await current().list({includeRetired: true})).count, 5);
  assert.equal((await current().inspect(id(first), protectedCopy.revision)).held, true);
  for (const [i, conf] of pools.entries()) {
    const pool = conf.source.toText();
    assert.equal((await current().inspect(pool, earlier[i].revision)).retired, true);
    assert.equal((await current().inspect(pool, latest[i].revision)).retired, false);
    assert.equal(await conf.peer.inventory(), recoveries.get(pool).inventory);
    assert.deepEqual(await conf.peer.snapshots(), [recoveries.get(pool).snapshot]);
    assert.equal((await conf.peer.status()).version, recoveries.get(pool).version);
  }
  await assert.rejects(open().preview(reason), /redundant copies/);
  const after = await contents(objects);
  for (const [name, hash] of before) assert.equal(after.get(name), hash);
  // Keep only public fixture counts and commitments after discarding the
  // ephemeral key and test directory. No owner data or backup payloads.
  const evidence = {image: image.wasmSha256, actorAuthorized: true, snapshotLoads: 2,
    ledgerPairs: 2, pendingFundingRefused: true, reconciled: true, previouslyVisible: 5,
    visible: 3, retained: 5, protectedHolds: 1, hidden: reviewed.review.selected.length,
    unchangedEncryptedObjects: before.size, manifestBefore: initial.manifest, manifestAfter: records[0].next,
    reviewedSelection: reviewed.token, auditHead: records[0].id};
  const file = join(directory, '..', 'evidence-' + records[0].id + '.json');
  const encoded = JSON.stringify(evidence, null, 2) + '\n';
  try { await writeFile(file, encoded, {flag: 'wx', mode: 0o600}); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(await readFile(file, 'utf8'), encoded);
  }
  console.log('Verified disposable snapshot and retention evidence', sha(encoded), records[0].id);
  return 'Two original snapshot loads verified. One lost ICRC-2 reply blocked retirement before reconciliation. '
    + 'Five encrypted copies remain verifiable, two redundant hidden, two latest and one hold visible. '
    + 'Interruption, revocation and lost publication reply verified. Audit head ' + records[0].id;
}

export async function seed(ctx) {
  const root = fileURLToPath(new URL('target/', import.meta.url));
  await mkdir(root, {recursive: true});
  const directory = await mkdtemp(join(root, 'disposable-'));
  try { return await exercise(ctx, directory); }
  finally { await rm(directory, {recursive: true, force: true}); }
}
