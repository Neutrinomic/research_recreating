// Optional private index for controller-selected continuity receipts. No
// listing of vault keys and no path that removes a stored object.
import {continuity} from '../continuity.mjs';
import {requireThat, sha} from '../verify.mjs';

const schema = 1;
const digest = value => sha(JSON.stringify(value));
const capture = ({scope, revision, tip, at, certificate, id}) =>
  Object.freeze({scope, revision, tip, at, certificate, id});
const record = row => Object.freeze({
  pool: row.pool, revision: row.receipt.revision, copy: row.receipt.id,
  capturedAt: row.receipt.at, pages: row.pages, held: row.held, retired: row.retired,
});
const find = (rows, pool, revision) => {
  requireThat(typeof pool === 'string' && Number.isSafeInteger(revision) && revision > 0, 'exact revision required');
  const row = rows.find(r => r.pool === pool && r.receipt.revision === revision);
  requireThat(row, 'revision not enrolled');
  return row;
};

// authorize must derive its result from a trusted session for every named
// pool. The independent operator store exposes synchronous read() and an
// atomic compareAndSwap(oldDigest, newDigest). The empty head is null.
export function manifest({pools, vault, head, authorize, allowLocalRetirement = false}) {
  requireThat(Array.isArray(pools) && pools.length > 0 && pools.length <= 64 &&
    typeof authorize === 'function', 'authenticated scope required');
  const readers = new Map();
  const sources = pools.map(config => {
    const pool = config.source.toText();
    requireThat(!readers.has(pool), 'duplicate pool');
    readers.set(pool, continuity(config));
    return Object.freeze({pool, wasm: config.image.wasmSha256, network: sha(config.rootKey)});
  }).sort((a, b) => a.pool < b.pool ? -1 : 1);
  Object.freeze(sources);
  const domain = digest(['rangeswap/archive-manifest', schema, sources]);
  const path = id => 'rangeswap/archive-manifest/v1/' + domain + '/' + id;

  async function identity(permission) {
    const caller = await authorize(permission, sources);
    requireThat(caller && typeof caller.isAnonymous === 'function' && !caller.isAnonymous(), 'operator required');
    return caller.toText();
  }

  async function snapshot(permission) {
    const actor = await identity(permission);
    const id = head.read();
    let data = {domain, schema, generation: 0, rows: []};
    if (id !== null) {
      requireThat(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id), 'invalid head');
      const bytes = await vault.get(path(id));
      requireThat(bytes instanceof Uint8Array && bytes.length <= 2_097_152 && sha(bytes) === id,
        'manifest unavailable or changed');
      data = JSON.parse(Buffer.from(bytes).toString('utf8'));
      requireThat(data.domain === domain && data.schema === schema && Array.isArray(data.rows) &&
        Number.isSafeInteger(data.generation), 'wrong manifest domain');
    }
    return {...data, actor, permission, id};
  }

  async function check(state) {
    requireThat(await identity(state.permission) === state.actor, 'operator changed');
    requireThat(head.read() === state.id, 'stale manifest');
  }

  async function publish(state, rows) {
    const bytes = Buffer.from(JSON.stringify({
      domain, schema, generation: state.generation + 1, parent: state.id, by: state.actor, rows,
    }));
    requireThat(bytes.length <= 2_097_152, 'manifest capacity');
    const next = sha(bytes);
    await check(state);
    await vault.create(path(next), bytes);
    const saved = await vault.get(path(next));
    requireThat(saved instanceof Uint8Array && sha(saved) === next, 'manifest write mismatch');
    await check(state);
    requireThat(head.compareAndSwap(state.id, next) === true, 'stale manifest');
  }

  async function version() {
    const state = await snapshot('read');
    await check(state);
    return {schema, continuity: 1, rechain: 3, generation: state.generation, sources};
  }

  async function enroll(pool, trustedReceipt, {hold = false} = {}) {
    const receipt = capture(trustedReceipt);
    const state = await snapshot('enroll');
    requireThat(readers.has(pool) && typeof hold === 'boolean', 'invalid enrollment');
    const reader = readers.get(pool);
    const prior = state.rows.findLast(r => r.pool === pool);
    const existing = state.rows.find(r => r.pool === pool && r.receipt.revision === receipt.revision);
    if (existing) {
      requireThat(existing.held === hold && digest(existing.receipt) === digest(receipt), 'revision conflict');
      await reader.verify(receipt);
      await check(state);
      return record(existing);
    }
    const verified = prior ? await reader.verifyExtension(prior.receipt, receipt) : await reader.verify(receipt);
    const row = {pool, receipt, pages: verified.pages, held: hold, retired: false};
    await publish(state, [...state.rows, row]);
    return record(row);
  }

  async function list({pool = null, limit = 16, cursor = null, includeRetired = false} = {}) {
    const state = await snapshot('read');
    requireThat((pool === null || readers.has(pool)) && Number.isInteger(limit) &&
      limit >= 1 && limit <= 32 && typeof includeRetired === 'boolean', 'invalid list options');
    const rows = state.rows.filter(r => (pool === null || r.pool === pool) && (includeRetired || !r.retired));
    const query = digest([state.id, pool, includeRetired]);
    const offset = cursor === null ? 0 : cursor.offset;
    requireThat(cursor === null || (cursor.query === query && Number.isSafeInteger(offset) &&
      offset > 0 && offset < rows.length), 'stale cursor');
    const end = offset + limit;
    await check(state);
    return {
      generation: state.generation, count: rows.length, items: rows.slice(offset, end).map(record),
      next: end < rows.length ? {query, offset: end} : null,
    };
  }

  async function inspect(pool, revision) {
    const state = await snapshot('read');
    const row = find(state.rows, pool, revision);
    const result = await readers.get(pool).verify(row.receipt);
    await check(state);
    return {...record(row), verified: true, records: result.records, generation: state.generation};
  }

  async function assess(state, pool, revision) {
    const row = find(state.rows, pool, revision);
    const latest = state.rows.findLast(r => r.pool === pool && !r.retired);
    const reason = row.retired ? 'already retired' : row.held ? 'held' :
      !latest || latest === row ? 'latest' : 'superseded';
    const eligible = reason === 'superseded';
    if (eligible) await readers.get(pool).verifyExtension(row.receipt, latest.receipt);
    const token = digest(['retire', domain, state.id, state.actor, pool, revision, row.receipt.id, latest?.receipt.id]);
    return {pool, revision, copy: row.receipt.id, generation: state.generation, reason, eligible,
      retainedRevision: latest?.receipt.revision, token};
  }

  async function planRetention(pool, revision) {
    const state = await snapshot('read');
    const plan = await assess(state, pool, revision);
    await check(state);
    return Object.freeze(plan);
  }

  // This changes default list visibility only. Both the original encrypted
  // objects and every earlier manifest remain available for inspection.
  async function retire(plan, confirmation) {
    const reviewed = {...plan};
    const {pool, revision, token} = reviewed;
    requireThat(allowLocalRetirement === true, 'retirement disabled');
    const state = await snapshot('retire');
    const fresh = await assess(state, pool, revision);
    requireThat(fresh.eligible, 'protected revision');
    requireThat(Object.keys(fresh).every(key => reviewed[key] === fresh[key]), 'stale retention plan');
    requireThat(confirmation === 'RETIRE ' + pool + ' ' + revision + ' ' + token, 'explicit confirmation required');
    const row = find(state.rows, pool, revision);
    const retired = {...row, retired: true};
    await publish(state, state.rows.map(r => r === row ? retired : r));
    return record(retired);
  }

  return Object.freeze({version, enroll, list, inspect, planRetention, retire});
}
