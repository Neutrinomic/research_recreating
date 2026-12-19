// No external transport or credentials. Operate on fresh local PocketIC pools.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {alice, intent, setup, waitFor} from '../../test/rehearse.mjs';
import {continuity} from './continuity.mjs';
import {fixtureKey, fixtureVault} from './fixture.mjs';
export {args} from '../../test/chunked.mjs';

function localReader({baseline, pic, sender}, source) {
  return Object.freeze({
    source,
    async moduleHash() {
      const reply = await pic.updateCall({
        canisterId: Principal.managementCanister(), sender, method: 'canister_status',
        targetSubnetId: await pic.getCanisterSubnetId(source),
        arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: source}]),
      });
      const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
      return Buffer.from(status.module_hash[0]).toString('hex');
    },
    query(name, ...args) {
      const method = baseline.wire[name];
      assert.equal(method.mode, 'query');
      return pic.queryCall({canisterId: source, sender, method: method.methodName, arg: method.encodeRequest(args)});
    },
  });
}

function pages(peer, read) {
  return {...peer, query: (name, ...args) =>
    name === 'history_page' ? read(...args) : peer.query(name, ...args)};
}

function interrupt(store, suffix, after) {
  return {...store, async create(path, bytes) {
    if (!path.endsWith(suffix)) return store.create(path, bytes);
    if (after) await store.create(path, bytes);
    throw new Error(after ? 'lost write reply' : 'interrupted before write');
  }};
}

async function publish(pic) {
  await pic.advanceTime(1001);
  await pic.tick(6);
}

async function rehearse(ctx, directory) {
  const {baseline: image, pic} = ctx;
  const pool = await setup(ctx);
  const other = await setup(ctx, {fresh: true});
  const {desk, token0, token1, admin} = pool;
  const source = pool.canisterId;
  await token0.mint(alice, 10_000n);
  assert.equal(await token0.approve(alice, 4002n), 0n);
  await token1.fault(2);
  const swap = intent(2, 2, 4000, {expires: pool.expires, minimum: 2995n, partial: true});
  assert.equal(await desk('submit', swap), 0);
  await waitFor(pic, desk, swap.id, s => s.output.state === 3 && s.refund.state === 4);
  assert.equal((await admin('metadata')).records, 9n);
  for (let i = 0; i < 8; ++i) assert.equal(await other.admin('set_mode', (i + 1) % 2), true);
  assert.equal((await other.admin('metadata')).records, 9n);
  await publish(pic);

  const rootKey = new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(source)));
  const key = await fixtureKey();
  const open = () => fixtureVault(directory, key);
  const trust = {source, image, rootKey};
  const clock = async () => Math.floor(await pic.getTime());
  const online = vault => continuity({...trust, clock, vault});
  const offline = vault => continuity({...trust, vault});
  const a = localReader(ctx, source);
  const b = localReader(ctx, other.canisterId);
  const owner = localReader({...ctx, sender: alice}, source);
  await assert.rejects(owner.query('certified_tip'), /controller required/);
  await assert.rejects(owner.query('history_page', 1n, 8), /controller required/);

  const receipt = await online(open()).pin(a);
  assert.equal(receipt.revision, 9);
  await assert.rejects(offline(open()).verify(receipt), /unsealed/);
  await assert.rejects(online(open()).resume(receipt, b), /wrong peer/);
  await assert.rejects(online(open()).pin({...a, query: b.query}), /wrong witness/);
  await assert.rejects(online(open()).resume(receipt, {...a, moduleHash: async () => '0'.repeat(64)}),
    /module changed/);
  await assert.rejects(online(open()).resume(receipt, pages(a, (...args) => b.query('history_page', ...args))),
    /wrong pool domain/);
  await assert.rejects(online(open()).resume(receipt, pages(a, start => a.query('history_page', start, 1))),
    /incomplete page/);
  await assert.rejects(online(open()).resume(receipt, pages(a, (...args) => owner.query('history_page', ...args))),
    /controller required/);

  // The vault is reopened on each attempt. Lose the response after the
  // first complete page and again after the completion marker is durable.
  const starts = [];
  const observed = pages(a, (start, size) => {
    starts.push(start);
    return a.query('history_page', start, size);
  });
  const retained = JSON.parse(JSON.stringify(receipt));
  await assert.rejects(online(interrupt(open(), '/page/1', false)).resume(retained, observed),
    /interrupted before write/);
  await assert.rejects(online(interrupt(open(), '/page/1', true)).resume(retained, observed), /lost write reply/);
  await assert.rejects(offline(open()).verify(retained), /unsealed/);
  await assert.rejects(online(interrupt(open(), '/complete', true)).resume(retained, observed), /lost write reply/);
  assert.deepEqual(await online(open()).resume(retained, observed), {records: 9, pages: 2, fetched: 0});
  assert.deepEqual(starts, [1n, 1n, 0n]);
  assert.equal((await offline(open()).verify(retained)).records, 9);
  assert.equal((await desk('balances')).reserved1, 2995n);
  assert.equal((await token1.history()).log_length, 1n);

  const otherTrust = {source: other.canisterId, image, rootKey, vault: open(), clock};
  const unrelated = continuity(otherTrust);
  const otherPin = await unrelated.pin(b);
  await unrelated.resume(otherPin, b);
  assert.equal((await unrelated.verify(otherPin)).records, 9);
  await assert.rejects(offline(open()).verify(otherPin), /wrong receipt scope/);
  await assert.rejects(offline(open()).verify({...retained, revision: 10}), /wrong receipt scope/);
  await assert.rejects(offline(fixtureVault(directory, await fixtureKey())).verify(retained),
    /failed authentication/);

  // A second capture of the same revision has an independent receipt.
  // Change the book between its two page requests. The earlier completed
  // copy remains verifiable, and this one cannot mix the revisions.
  await publish(pic);
  const interrupted = await online(open()).pin(a);
  assert.notEqual(interrupted.id, retained.id);
  let pageReads = 0;
  const drifting = pages(a, async (...args) => {
    const raw = await a.query('history_page', ...args);
    if (++pageReads === 1) assert.equal(await admin('set_mode', 2), true);
    return raw;
  });
  await assert.rejects(online(open()).resume(interrupted, drifting), /wrong revision/);
  assert.equal(pageReads, 2);
  await assert.rejects(offline(open()).verify(interrupted), /unsealed/);
  assert.equal((await offline(open()).verify(retained)).records, 9);
  assert.equal(await desk('reconcile', swap.id, 1), true);
  const done = await waitFor(pic, desk, swap.id);
  assert.equal(done.output.block.some, 0n);
  await publish(pic);
  await assert.rejects(online(open()).resume(retained, a), /revision changed/);
  await assert.rejects(online(open()).resume(interrupted, a), /revision changed/);
  const newer = await online(open()).pin(a);
  assert.equal(newer.revision, 11);
  assert.deepEqual(await online(open()).resume(newer, a), {records: 11, pages: 2, fetched: 2});
  assert.equal((await offline(open()).verifyExtension(retained, newer)).records, 11);
  await assert.rejects(offline(open()).verifyExtension(newer, retained), /did not advance/);

  // The verifier receives no peer or live clock. Reject an absent object,
  // an older page, a different proof and changed bytes after decryption.
  const vault = open();
  const replace = (suffix, change) => ({...vault, async get(path) {
    const bytes = await vault.get(path);
    return path.endsWith(suffix) ? change(bytes, path) : bytes;
  }});
  await assert.rejects(offline(replace('/page/0', () => null)).verify(newer), /missing stored page/);
  await assert.rejects(offline(replace('/page/0', (_, path) => vault.get(path.replace(newer.id, retained.id))))
    .verify(newer), /wrong revision/);
  await assert.rejects(offline(replace('/proof', (_, path) => vault.get(path.replace(newer.id, otherPin.id))))
    .verify(newer), /changed proof/);
  const changed = replace('/page/3', bytes => {
    const raw = Buffer.from(bytes);
    const page = image.wire.history_page.decodeResponse(raw).ok;
    const payload = page.blocks.at(-1).block.disclosure.value.payload;
    const offset = raw.indexOf(Buffer.from(payload));
    assert.ok(offset >= 0);
    raw[offset] ^= 1;
    return raw;
  });
  await assert.rejects(offline(changed).verify(newer), /changed payload/);
  const staleProof = await a.query('certified_tip');
  await pic.advanceTime(600_001);
  const stalePeer = {...a, query: (name, ...args) =>
    name === 'certified_tip' ? staleProof : a.query(name, ...args)};
  await assert.rejects(online(open()).pin(stalePeer), /Certificate is signed more than 5 minutes in the past/);
  assert.equal((await offline(open()).verifyExtension(retained, newer)).records, 11);
  assert.equal((await token1.history()).log_length, 1n);
  assert.equal((await desk('balances')).reserved1, 0n);
  // Three complete two-page captures and one interrupted after page one.
  const files = await readdir(directory);
  assert.equal(files.length, 3 * 4 + 2);
  for (const name of files) {
    assert.ok(/^[a-f0-9]{64}$/.test(name));
    const file = await stat(join(directory, name));
    assert.ok(file.isFile() && (file.mode & 0o077) === 0);
  }
}

export async function seed(ctx) {
  const target = fileURLToPath(new URL('./target/', import.meta.url));
  await mkdir(target, {recursive: true});
  const directory = await mkdtemp(target + 'sealed-');
  try {
    await rehearse(ctx, directory);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
  return 'Two isolated pools and three encrypted copies. Reopened after two lost replies and verified a nine-to-eleven block extension offline.';
}
