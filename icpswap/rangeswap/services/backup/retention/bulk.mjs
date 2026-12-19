// Private operator adapter. Stage the existing manifest's standard logical
// retirements against an isolated head. Publish the entire set in one CAS.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {manifest} from '../operator/manifest.mjs';
import {continuity} from '../continuity.mjs';
import {certifiedTip, decoder, sha} from '../verify.mjs';

const tag = 'rangeswap/backup-bulk/v1';
const digest = value => sha(JSON.stringify(value));
const isHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const positive = n => Number.isSafeInteger(n) && n > 0;
const principal = id => {
  const who = Principal.fromText(id);
  assert.ok(who.toText() === id && !who.isAnonymous() && who.toUint8Array().length, 'invalid principal');
  return id;
};
const now = clock => {
  const at = clock();
  assert.ok(positive(at), 'trusted clock required');
  return at;
};
const path = id => tag + '/' + id;
const sorted = ids => ids.map(principal).sort();

// The external trusted store pins the tested recovery, the controller set,
// the copy receipt and the post-drill version. History alone is insufficient.
async function verifySource(config, latest, actor, observedAt, maxAgeMs) {
  const {source, image, rootKey, peer, recovery} = config;
  const pool = source.toText(), network = sha(rootKey), wasm = image.wasmSha256;
  assert.equal(peer.source.toText(), pool, 'wrong peer');
  const decode = decoder(image);
  const read = async (name, ...args) => {
    assert.equal(image.wire[name]?.mode, 'query', 'query required');
    return decode(name, await peer.query(name, ...args));
  };
  const health = await read('operator_health');
  assert.equal(health.pending_operations, 0, 'pending liability');
  assert.deepEqual(health.totals, [], 'pending transfer');
  assert.deepEqual(await read('open_obligations', 0, 1), [], 'open request');
  assert.ok(health.mode === 2 && health.dispatch_paused && health.retired === false, 'maintenance fence required');
  assert.ok(health.physical_calls === 0 && health.logical_calls === 0 && health.workflow_pending === 0 &&
    health.reactor_outgoing === 0n && health.unconfirmed_fills === 0n, 'unsettled protocol work');
  const limits = await read('operator_limits'), activity = await read('activity_status');
  assert.ok(limits.version === health.version && limits.mode === health.mode, 'changed version');
  assert.ok(limits.foreign_used === 0 && limits.staged0_used === 0 && limits.staged1_used === 0,
    'return journal requires separate reconciliation');
  assert.ok(activity.incoming === 0n && activity.outgoing === 0n && limits.forwarding_backlog === 0n,
    'activity backlog');
  const tested = structuredClone(await recovery());
  assert.ok(tested && tested.pool === pool && tested.network === network && tested.wasm === wasm,
    'missing or unrelated restore evidence');
  const {receipt, snapshot, version, controllers, inventory, restored, testedAt} = tested;
  assert.ok(positive(testedAt) && testedAt <= observedAt && observedAt - testedAt <= maxAgeMs,
    'expired restore evidence');
  assert.ok(receipt?.id === latest.copy && receipt.revision === latest.revision &&
    receipt.at <= observedAt && observedAt - receipt.at <= maxAgeMs, 'wrong or stale authoritative copy');
  assert.ok(isHash(inventory) && restored === inventory, 'untested or mismatched restore');
  assert.ok(typeof snapshot?.id === 'string' && /^([a-f0-9]{2})+$/.test(snapshot.id) &&
    /^[1-9][0-9]*$/.test(snapshot.size) && /^[1-9][0-9]*$/.test(snapshot.taken), 'invalid snapshot');
  assert.ok(controllers.length && controllers.includes(actor) && new Set(controllers).size === controllers.length,
    'operator outside recovery scope');
  const checkStatus = async () => {
    const status = await peer.status();
    assert.ok(status.pool === pool && status.digest === wasm && status.state === 'running' &&
      status.version === version && version === String(health.version), 'changed source or version');
    assert.deepEqual(sorted(status.controllers), sorted(controllers), 'controllers changed');
  };
  await checkStatus();
  await continuity(config).verify(receipt);
  const tip = await certifiedTip({source, rootKey, decode}, await peer.query('certified_tip'), observedAt);
  assert.ok(tip.revision === latest.revision && tip.tip === receipt.tip &&
    health.records === BigInt(tip.revision), 'replacement behind certified tip');
  const saved = (await peer.snapshots()).find(row => row.id === snapshot.id);
  assert.deepEqual(saved, snapshot, 'tested snapshot unavailable');
  assert.equal(await peer.inventory(), inventory, 'live inventory drift');
  await checkStatus();
  return {pool, network, wasm, version, controllers: sorted(controllers), testedAt,
    snapshot, inventory, copy: latest.copy, revision: latest.revision, tip: receipt.tip, at: receipt.at};
}

async function entries(index) {
  const rows = [];
  let cursor = null;
  do {
    const page = await index.list({limit: 32, cursor, includeRetired: true});
    rows.push(...page.items);
    cursor = page.next;
    if (!cursor) assert.equal(rows.length, page.count, 'incomplete manifest');
  } while (cursor);
  return rows;
}

export function bulk({pools, vault, head, authorize, clock, maxAgeMs, allowLocalRetirement = false}) {
  assert.ok(positive(maxAgeMs), 'positive review window required');
  const configs = new Map(pools.map(p => [p.source.toText(), p]));
  const read = () => {
    const value = structuredClone(head.read());
    assert.ok(isHash(value.manifest) && (value.audit === null || isHash(value.audit)) &&
      positive(value.epoch), 'trusted head required');
    return value;
  };
  const open = (pin, writable = false, bound = null) => {
    let candidate = pin;
    let operator = bound;
    const authorizeBound = async (permission, sources) => {
      const current = await authorize(permission, sources);
      operator ??= principal(current.toText());
      assert.equal(current.toText(), operator, 'operator changed');
      return current;
    };
    const index = manifest({pools, vault, authorize: authorizeBound, allowLocalRetirement: writable,
      head: {read: () => candidate, compareAndSwap(old, next) {
        if (!writable || old !== candidate) return false;
        candidate = next;
        return true;
      }}});
    return {index, current: () => candidate, operator: () => operator};
  };
  const identity = async sources => principal((await authorize('retire', sources)).toText());
  const check = async (review, sources) => {
    assert.equal(await identity(sources), review.actor, 'operator changed');
    assert.deepEqual(read(), review.pin, 'stale manifest or policy');
    const at = now(clock);
    assert.ok(at >= review.started && at - review.started <= maxAgeMs &&
      review.sources.every(s => at - s.testedAt <= maxAgeMs && at - s.at <= maxAgeMs), 'expired review');
  };
  async function preview(reason, started = now(clock)) {
    assert.ok(typeof reason === 'string' && reason === reason.trim() && reason.length > 0 &&
      Buffer.byteLength(reason) <= 512, 'review reason required');
    const pin = read(), {index, operator} = open(pin.manifest);
    const {sources, generation} = await index.version();
    const actor = await identity(sources), rows = await entries(index);
    assert.equal(actor, operator(), 'operator changed');
    const replacements = [], selected = [], keep = [];
    assert.ok(rows.filter(r => !r.retired && !r.held).length <= 1000 + sources.length,
      'expected 1–1,000 redundant copies');
    for (const {pool} of sources) {
      const current = rows.filter(r => r.pool === pool && !r.retired);
      const latest = current.at(-1);
      assert.ok(latest, 'no active recovery copy for source');
      const evidence = await verifySource(configs.get(pool), latest, actor, now(clock), maxAgeMs);
      replacements.push(evidence);
      for (const row of current) {
        const {revision, copy} = row;
        if (row.held || row === latest) {
          if (row !== latest) await index.inspect(pool, revision);
          keep.push({pool, revision, copy, held: row.held});
          continue;
        }
        const plan = await index.planRetention(pool, revision);
        assert.ok(plan.eligible && plan.retainedRevision === latest.revision &&
          plan.copy === copy && plan.generation === generation, 'unverified extension');
        selected.push({pool, revision, copy, replacement: latest.copy});
      }
    }
    assert.ok(selected.length > 0 && selected.length <= 1000, 'expected 1–1,000 redundant copies');
    const review = {format: tag, pin, generation, actor, started, maxAgeMs, reason, sources: replacements, selected, keep};
    await check(review, sources);
    return {review, token: digest(review)};
  }

  async function audit() {
    const pin = read(), {index, operator} = open(pin.manifest);
    const {sources} = await index.version();
    const actor = principal((await authorize('read', sources)).toText());
    assert.equal(actor, operator(), 'operator changed');
    const results = [];
    let id = pin.audit;
    while (id !== null) {
      const bytes = await vault.get(path(id));
      assert.ok(bytes instanceof Uint8Array && sha(bytes) === id, 'audit unavailable or changed');
      const record = JSON.parse(Buffer.from(bytes).toString('utf8'));
      assert.ok(record.review.format === tag && record.token === digest(record.review) &&
        isHash(record.next), 'invalid audit link');
      assert.deepEqual(record.review.sources.map(({pool, wasm, network}) => ({pool, wasm, network})), sources,
        'audit scope changed');
      results.push({id, ...record});
      id = record.review.pin.audit;
      assert.ok(id === null || isHash(id), 'broken audit chain');
    }
    assert.equal((await authorize('read', sources)).toText(), actor, 'operator changed');
    assert.deepEqual(read(), pin, 'stale manifest or policy');
    return results;
  }

  async function clearAllBackupData(card, confirmation) {
    assert.equal(allowLocalRetirement, true, 'bulk retirement disabled');
    const submitted = structuredClone(card);
    const {review, token} = submitted;
    assert.equal(token, digest(review), 'edited review');
    assert.equal(confirmation, 'RETIRE REDUNDANT ' + token, 'explicit confirmation required');
    assert.deepEqual(read(), review.pin, 'stale manifest or policy');
    await audit();
    const fresh = await preview(review.reason, review.started);
    assert.deepEqual(submitted, fresh, 'stale review');
    // No intermediate head is exposed to any other reader.
    const stage = open(review.pin.manifest, true, review.actor);
    for (const {pool, revision, copy} of review.selected) {
      const plan = await stage.index.planRetention(pool, revision);
      assert.ok(plan.eligible && plan.copy === copy, 'protected source');
      const saved = await stage.index.retire(plan, 'RETIRE ' + pool + ' ' + revision + ' ' + plan.token);
      assert.ok(saved.retired && saved.copy === copy, 'retirement write mismatch');
    }
    const before = await entries(open(review.pin.manifest, false, review.actor).index);
    const selected = new Set(review.selected.map(row => row.copy));
    const expected = before.map(row => selected.has(row.copy) ? {...row, retired: true} : row);
    assert.deepEqual(await entries(stage.index), expected, 'unexpected retention change');
    const next = stage.current();
    const bytes = Buffer.from(JSON.stringify({review, token, next}));
    const id = sha(bytes);
    await vault.create(path(id), bytes);
    const saved = await vault.get(path(id));
    assert.ok(saved instanceof Uint8Array && sha(saved) === id, 'audit write mismatch');
    // Reverify original copies, recovery pins, current work and caller after
    // all asynchronous writes, then use an approval-aware atomic host commit.
    assert.deepEqual(await preview(review.reason, review.started), fresh, 'stale review');
    const updated = {manifest: next, audit: id, epoch: review.pin.epoch};
    assert.equal(head.publish(review.pin, updated, token), true, 'publication refused');
    assert.deepEqual(read(), updated, 'publication outcome uncertain');
    return {id, next, token, retired: selected.size};
  }

  return Object.freeze({preview, clearAllBackupData, audit});
}
