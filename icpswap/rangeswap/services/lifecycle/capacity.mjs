// Read-only local controller view. Both roles draw on the original pool.
// Never return raw inventory, history, proof material or transport errors.
import {budget} from '../operations/budget.mjs';
import {check, inspectPool, pin, text} from '../refunds/inventory.mjs';
import {continuity} from '../backup/continuity.mjs';
import {certifiedTip, decoder, sha} from '../backup/verify.mjs';

const millis = n => Number.isSafeInteger(n) && n > 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const unavailable = () => ({state:'unavailable'});

async function backup(selected, client, expected, records, clock) {
  if (!selected) return {state:'missing'};
  const {image, vault, rootKey, receipt} = selected;
  check(image.wasmSha256 === expected.wasm && sha(rootKey) === expected.network, 'scope');
  const source = client.canisterId;
  // A selected receipt comes from private operator custody. Verify the seal
  // and all pages, then independently compare to the live certified hash.
  const verified = await continuity({source, image, rootKey, vault}).verify(receipt);
  const bytes = await client.rawTip();
  const live = await certifiedTip({source, rootKey, decode:decoder(image)}, bytes, await clock());
  check(BigInt(live.revision) === records && verified.records === receipt.revision &&
    receipt.revision <= live.revision && millis(receipt.at), 'revision');
  if (receipt.revision === live.revision) check(receipt.tip === live.tip, 'tip');
  return {state:receipt.revision === live.revision ? 'current' : 'olderRevision',
    revision:BigInt(receipt.revision), capturedAt:receipt.at};
}

async function refunds(identity, query, records) {
  // No staging probes. Only the installed inventory query is allowed.
  const inventory = await inspectPool(identity, (method, ...args) => {
    check(method === 'retirement_inventory', 'unexpected method');
    return query(method, ...args);
  });
  check(inventory.revision === records && inventory.canClear === false, 'revision');
  const [accounts, operations, positions] = inventory.counts;
  return {state:'current', revision:records, accounts, operations, positions,
    canClear:false, staging:'unobserved'};
}

export async function getCycleInfo(config, client, selected = null) {
  const {identity, role, operator, network, wasm, clock, maxAgeMs, maxBackupAgeMs} = config;
  const target = pin(identity), {pool} = target;
  const caller = text(operator);
  check(!['aaaaa-aa','2vxsx-fae'].includes(caller) && ['backup','refunds'].includes(role) &&
    digest(network) && digest(wasm) && millis(maxAgeMs) && typeof clock === 'function' &&
    (role !== 'backup' || millis(maxBackupAgeMs)), 'invalid monitoring policy');
  const policy = {...structuredClone(config.policy), requireLimits:true};
  const base = {role, pool, creation:target.creation, network, wasm, incomingCycles:null};
  const unknown = reason => Object.freeze({...base, state:'unknown', reason,
    balance:null, liquid:null, reserve:null, reserveGap:null, detail:null});
  const bound = () => client.role === role && text(client.principal) === caller &&
    text(client.canisterId) === pool && client.network === network;
  let lastAt;
  const advance = at => {
    if (!millis(at) || at < lastAt) return false;
    lastAt = at;
    return true;
  };
  const query = async (name,...args) => {
    check(bound(), 'scope');
    const snapshot = await client.query(name,...args);
    check(bound() && snapshot.pool === pool && advance(snapshot.at), 'scope');
    return snapshot.value;
  };
  try {
    if (!bound()) return unknown('scope');
    const copy = role === 'backup' && selected ? {...selected, receipt:{...selected.receipt}} : null;
    const start = await clock();
    if (!advance(start)) return unknown('stale');
    const before = {...await query('operator_health'), pool};
    const terms = await query('pool_terms');
    const meta = await query('metadata');
    if (text(terms.registry) !== target.registry || terms.creation !== target.creation ||
        text(meta.ledger0) !== target.ledgers[0] || text(meta.ledger1) !== target.ledgers[1] ||
        terms.retired !== before.retired || terms.epoch !== before.epoch ||
        meta.records !== before.records || meta.mode !== before.mode) return unknown('identity');
    if (role === 'refunds' && !before.retired) return unknown('activePool');
    const limits = {...await query('operator_limits'), pool};
    const status = await client.status();
    if (status.pool !== pool || status.wasm !== wasm || status.running !== true ||
        !status.controllers.map(text).includes(caller) || !bound()) return unknown('status');
    if (!advance(status.at)) return unknown('stale');
    let detail;
    try {
      detail = role === 'backup' ? await backup(copy, client, base, before.records, clock)
        : await refunds(target, query, before.records);
    } catch {
      detail = unavailable();
    }
    const after = {...await query('operator_health'), pool};
    const end = await clock();
    if (!bound()) return unknown('scope');
    if (!advance(end) || end - start > maxAgeMs) return unknown('stale');
    const result = budget({pool, wasm, before, status, after, limits},policy);
    if (result.state === 'unknown') return unknown(result.reason);
    if (detail.capturedAt > end) detail = unavailable();
    if (role === 'backup' && detail.state === 'current' && end - detail.capturedAt > maxBackupAgeMs)
      detail.state = 'expired';
    const {liquid, reserve, pending, records, version} = result;
    const balance = (after.cycles[1] << 64n) + after.cycles[0];
    const state = liquid === 0n ? 'depleted' : liquid < reserve ? 'shortfall' : 'met';
    return Object.freeze({...base, state, observedFrom:start, observedUntil:end, retired:after.retired,
      records, version, balance, liquid, pending, reserve, reserveGap:liquid < reserve ? reserve-liquid : 0n,
      ordinaryWork:result.state, warnings:result.warnings, detail:Object.freeze(detail)});
  } catch {
    return unknown('unavailable');
  }
}
