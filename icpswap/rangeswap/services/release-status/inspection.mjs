// Local, read-only view over the governed registry. No Wasm evaluation,
// mutation methods, role grants or management transfer capabilities.
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';

const CHUNK = 512 * 1024;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const millis = n => Number.isSafeInteger(n) && n > 0;
const nat = n => typeof n === 'bigint' && n >= 0n;
const positive = n => nat(n) && n > 0n;
const digest = n => typeof n === 'string' && /^[a-f0-9]{64}$/.test(n);
class Refusal extends Error {}
function check(ok, reason) {
  if (!ok) throw new Refusal(reason);
}
function text(p) {
  if (typeof p === 'string') return Principal.fromText(p).toText();
  return Principal.fromUint8Array(p instanceof Uint8Array ? p : p.toUint8Array()).toText();
}
function named(p) {
  const name = text(p);
  check(!['aaaaa-aa','2vxsx-fae'].includes(name),'identity');
  return name;
}
function roster(list) {
  const names = list.map(named).sort();
  check(new Set(names).size === names.length,'authority');
  return Object.freeze(names);
}
function hex(bytes) {
  check((bytes instanceof Uint8Array || Array.isArray(bytes)) && bytes.length === 32 &&
    Array.from(bytes).every(n => Number.isInteger(n) && n >= 0 && n < 256),'digest');
  return Buffer.from(bytes).toString('hex');
}

function checkRelease(approved, bytes, version, expected) {
  check(approved?.version === version && approved.size === bytes.length &&
    hex(approved.hash) === expected && sha(bytes) === expected,'digest');
  const hashes = approved.hashes;
  check(Array.isArray(hashes) && hashes.length === Math.ceil(bytes.length/CHUNK),'parts');
  const ordered = [];
  for (let i=0; i<hashes.length; i++) {
    const hash = hex(hashes[i]);
    check(hash === sha(bytes.subarray(i*CHUNK,(i+1)*CHUNK)),'parts');
    ordered.push(hash);
  }
  return Object.freeze({version, sha256:expected, size:bytes.length, hashes:Object.freeze(ordered)});
}

function progress(job, parts, target) {
  const {phase,next,before,after} = job;
  check(Number.isInteger(next) && next >= 0 && next <= parts && nat(before) && nat(after) &&
    positive(job.cycles) && (phase === 5 || after === 0n),'progress');
  if (phase === 1) {
    check(!target && next === 0 && before === 0n,'progress');
    return 'creationUncertain';
  }
  check(target,'target');
  if (phase === 2 || phase === 3) {
    check(target.wasm === null && before === 0n && (phase === 2 || next < parts),'progress');
    return phase === 3 ? 'uploadUncertain' : next === parts ? 'uploaded' : 'uploading';
  }
  check(next === parts && target.version >= before,'progress');
  if (phase === 4) {
    check(target.wasm === null || target.version > before,'progress');
    return 'installUncertain';
  }
  check(phase === 5 && target.wasm !== null && after > before && target.version >= after,'progress');
  return 'installed';
}

export async function inspectRelease(config, client, prepared, {includeBytes = false} = {}) {
  const {network, role, clock, maxAgeMs, registryWasm, poolWasm, release, jobId, creation = null} = config;
  const registry = named(config.registry), governance = named(config.governance);
  const target = config.target === null ? null : named(config.target);
  const caller = named(config.caller), controllers = roster(config.controllers);
  check(registry !== governance && ![registry,governance].includes(target) && controllers.length &&
    digest(network) && digest(registryWasm) && digest(poolWasm) && millis(maxAgeMs) &&
    ['installer','validator'].includes(role) && positive(release) && positive(jobId) &&
    (creation === null || positive(creation)) && typeof clock === 'function','configuration');
  const bound = () => client.network === network && text(client.principal) === caller &&
    text(client.canisterId) === registry && client.role === role;
  let previous = 0;
  const stamp = at => {
    check(millis(at) && at >= previous,'stale');
    previous = at;
    return at;
  };
  async function query(method,...args) {
    check(bound(),'identity');
    const reply = await client.query(method,...args);
    check(bound() && reply.id === registry && text(reply.caller) === caller,'identity');
    stamp(reply.at);
    return reply.value;
  }
  async function status(id, expected) {
    check(bound(),'identity');
    const s = await client.status(id);
    check(bound() && s.id === id && s.running === true && nat(s.cycles) &&
      nat(s.idleCyclesPerDay) && nat(s.version),'status');
    stamp(s.at);
    const members = roster(s.controllers);
    check(members.join() === expected.join(),'controllers');
    check(id === registry ? s.wasm === registryWasm : s.wasm === null || s.wasm === poolWasm,'module');
    return Object.freeze({id, controllers:members, wasm:s.wasm, version:s.version,
      cycles:s.cycles, idleCyclesPerDay:s.idleCyclesPerDay, incomingCycles:null, at:s.at});
  }

  try {
    check(bound(),'identity');
    check(prepared instanceof Uint8Array && prepared.length > 0 && prepared.length <= CHUNK*8,'digest');
    const bytes = Uint8Array.from(prepared);
    const start = stamp(await clock());
    const before = await query('service_info');
    const metadata = await query('metadata');
    check(text(before.registry) === registry && text(metadata.governance) === governance,'identity');
    const lists = await query('get_admins');
    const admins = roster(lists[0]), validators = roster(lists[1]);
    const governor = governance === caller || controllers.includes(caller);
    check(role === 'installer' ? governor : !governor && validators.includes(caller),'authority');
    // Unauthorized get_admins returns two empty lists. Require a second,
    // permission-checked advisory query even for an intentionally empty roster.
    check(await query('validate_admins',...lists) === 0,'authority');
    check(before.release === release && before.release_active === true && metadata.ready === true &&
      hex(metadata.hash) === poolWasm,'release');
    const approved = checkRelease((await query('release_status'))?.some, bytes, release, poolWasm);
    const job = (await query('provision_status',jobId))?.some;
    check(job?.id === jobId && job.version === release && hex(job.hash) === poolWasm,'job');
    check(target === null ? job.phase === 1 && ['aaaaa-aa','2vxsx-fae'].includes(text(job.target))
      : job.phase !== 1 && text(job.target) === target,'target');
    const pool = target === null ? null : await status(target,roster([registry,governance]));
    const phase = progress(job,approved.hashes.length,pool);
    let allocation = 'unobserved';
    if (creation !== null) {
      const row = (await query('pool_by_creation',creation))?.some;
      check(phase === 'installed' && row?.creation === creation && text(row.id) === target &&
        hex(row.hash) === poolWasm && [2,3,4,5].includes(row.phase),'creation');
      allocation = ['activating','active','retiring','retired'][row.phase-2];
    }
    const service = await status(registry,controllers);
    const after = await query('service_info');
    const end = stamp(await clock());
    check(bound() && end-start <= maxAgeMs,'stale');
    check(text(after.registry) === registry && before.ic_version === service.version &&
      after.ic_version === service.version && after.version === before.version &&
      typeof after.version === 'string' && after.version.length > 0 &&
      after.release === release && after.release_active === true && nat(before.cycles) &&
      nat(after.cycles) && before.cycles >= service.cycles && service.cycles >= after.cycles,'changed');
    const report = {state:'observed', role, observedFrom:start, observedUntil:end,
      registry:service, governance, batchAdmins:admins, validators, positionIndex:null,
      packageVersion:after.version, pool, approved, jobId, phase, confirmedParts:job.next,
      provisionCycles:job.cycles, creation, allocation};
    // Bytes are a detached local copy. Never serialize them into a status log.
    const expose = role === 'installer' && includeBytes === true &&
      (phase === 'uploaded' || phase === 'installed');
    Object.defineProperty(report,'verifiedBytes',{value:expose ? bytes : null});
    return Object.freeze(report);
  } catch (error) {
    return Object.freeze({state:'unknown', reason:error instanceof Refusal ? error.message : 'unavailable',
      verifiedBytes:null});
  }
}
