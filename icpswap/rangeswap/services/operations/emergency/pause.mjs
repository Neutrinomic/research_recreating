// One operator session can issue only the fixed pool update set_mode(2).
// The caller supplies one authenticated transport and both generated clients.
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';

export const CANDIDATE9 = 'b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b';
const target = IDL.Record({canister_id: IDL.Principal});
const status = IDL.Record({
  version: IDL.Nat64, module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)),
  settings: IDL.Record({controllers: IDL.Vec(IDL.Principal)}),
});
const text = raw => {
  check(raw?.length > 0 && raw.length <= 29 &&
    Array.from(raw).every(x => Number.isInteger(x) && x >= 0 && x < 256), 'identity');
  return Principal.fromUint8Array(Uint8Array.from(raw)).toText();
};
const hex = raw => {
  check(raw?.length === 32 && Array.from(raw).every(x => Number.isInteger(x) && x >= 0 && x < 256), 'digest');
  return Array.from(raw, b => b.toString(16).padStart(2, '0')).join('');
};
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function principal(name) {
  const id = Principal.fromText(name);
  check(id.toText() === name && !id.isAnonymous() && name !== 'aaaaa-aa', 'identity');
  return id;
}

export function emergencyPause({enrollment, poolWire, registryWire, io,
  now = () => performance.now(), approvalMs = 30_000}) {
  const {pool, registry, controller, creation, wasm} = enrollment;
  const poolId = principal(pool), registryId = principal(registry);
  principal(controller);
  check(new Set([pool, registry, controller]).size === 3, 'identity');
  check(wasm === CANDIDATE9, 'unsupported release');
  check(typeof creation === 'bigint' && creation > 0n && creation < 1n << 64n, 'creation');
  check(Number.isSafeInteger(approvalMs) && approvalMs > 0, 'approval window');
  const signer = () => check(io.identity().toText() === controller, 'caller changed');
  const pause = poolWire.set_mode;
  check(pause.mode === 'update' && pause.methodName === 'set_mode', 'pool interface');
  const query = async (id, name, ...args) => {
    const m = (id === poolId ? poolWire : registryWire)[name];
    check(m.mode === 'query' && m.methodName === name, 'query interface');
    signer();
    const reply = await io.query({canisterId:id, method:name, arg:m.encodeRequest(args)});
    return m.decodeResponse(reply);
  };
  const registryQuery = (name, ...args) => query(registryId, name, ...args);
  async function authenticatedStatus() {
    signer();
    const response = await io.update({
      canisterId:Principal.managementCanister(), effectiveCanisterId:poolId,
      method:'canister_status', arg:IDL.encode([target], [{canister_id:poolId}]),
    });
    const [s] = IDL.decode([status], response);
    const controllers = s.settings.controllers.map(x => x.toText());
    check(controllers.length === 2 && controllers.includes(registry) &&
      controllers.includes(controller), 'controller set changed');
    check(hex(s.module_hash[0]) === wasm, 'installed digest changed');
    return s.version;
  }

  async function inspect() {
    const config = await registryQuery('metadata');
    check(text(config.governance) === controller && Number.isInteger(config.changes) &&
      config.changes > 0, 'registry authority');
    const entry = (await registryQuery('pool_by_creation', creation))?.some;
    check(entry?.creation === creation && entry.phase === 3 && text(entry.id) === pool &&
      hex(entry.hash) === wasm, 'inactive or mismatched registration');
    // Batches are sequential, never recycled, and limited to 16 on the
    // supported registry. A waiting or unresolved send fences this target.
    for (let id = 1n; id <= 16n; id++) {
      const row = await registryQuery('batch_status', id);
      if (row === null) break;
      const batch = row?.some;
      check(batch?.id === id && batch.targets.length > 0 && batch.targets.length <= 8 &&
        batch.targets.length === batch.states.length &&
        new Set(batch.targets).size === batch.targets.length &&
        batch.targets.every(x => typeof x === 'bigint' && x > 0n) &&
        batch.states.every(x => [1,2,3,4,5].includes(x)), 'batch evidence');
      const i = batch.targets.indexOf(creation);
      if (i !== -1) check([3,4,5].includes(batch.states[i]), 'registry batch unresolved');
    }
    const terms = await query(poolId, 'pool_terms');
    check(text(terms.registry) === registry && terms.creation === creation &&
      terms.retired === false, 'activation changed');
    const limits = await query(poolId, 'operator_limits');
    const latest = await registryQuery('metadata');
    check(text(latest.governance) === controller && latest.changes === config.changes,
      'registry policy changed');
    const version = await authenticatedStatus();
    const h = await query(poolId, 'operator_health');
    signer();
    check(h.retired === false && h.epoch > 0n && terms.epoch === h.epoch &&
      [0,1,2].includes(h.mode) && h.mode === limits.mode &&
      Number.isInteger(limits.modes) && limits.modes >= 0 && limits.modes <= 255 &&
      limits.max_modes === 255 && typeof limits.version === 'bigint' &&
      typeof h.version === 'bigint' && h.version >= version && version >= limits.version,
      'inconsistent observation');
    return Object.freeze({pool, registry, controller, creation, wasm,
      revision: config.changes, epoch:h.epoch, mode:h.mode, version:h.version,
      dispatchPaused:h.dispatch_paused, pending:h.pending_operations,
      modes:limits.modes, canRestore:limits.can_restore_mode});
  }

  let state = 'new', review, started;
  function fresh() {
    const age = now() - started;
    check(Number.isFinite(age) && age >= 0 && age < approvalMs, 'approval expired');
  }
  async function prepare() {
    check(state === 'new', 'session consumed');
    state = 'reading';
    started = now();
    const before = await inspect();
    check(before.mode !== 2, 'already paused');
    check(before.dispatchPaused === false && before.modes < 254, 'pause unavailable');
    fresh();
    review = Object.freeze({...before, action:'set_mode', value:2, approvalMs});
    state = 'review';
    return review;
  }

  async function execute(proposal, approve) {
    check(state === 'review' && proposal === review, 'invalid or consumed review');
    state = 'consumed'; // Before any callback or await, including concurrent clicks.
    fresh();
    check(typeof approve === 'function' && await approve(review) === true, 'not approved');
    fresh();
    const current = await inspect();
    check(current.revision === review.revision && current.epoch === review.epoch &&
      current.mode === review.mode && current.modes === review.modes &&
      current.version >= review.version && current.dispatchPaused === false, 'stale review');
    const arg = pause.encodeRequest([2]);
    fresh();
    signer();
    let reply = 'unknown';
    try {
      const response = await io.update({canisterId:poolId, method:'set_mode', arg});
      const ok = pause.decodeResponse(response);
      if (ok === true) reply = 'accepted';
      if (ok === false) reply = 'refused';
    } catch {
      // A transport failure can conceal a committed update. Do not retry.
    }
    let observed;
    try {
      observed = await inspect();
    } catch {
      return Object.freeze({state:'unconfirmed', reply});
    }
    const paused = observed.mode === 2 && observed.dispatchPaused === false &&
      observed.version > current.version &&
      observed.epoch === current.epoch + 1n && observed.modes === current.modes + 1 &&
      observed.revision === current.revision;
    return Object.freeze({state:paused ? 'paused-observed' : 'unconfirmed', reply, observed});
  }
  return Object.freeze({prepare, execute, inspect});
}
