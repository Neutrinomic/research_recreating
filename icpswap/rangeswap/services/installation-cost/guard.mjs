// No transport or management capability. The expected values are the
// reviewed local scenario, including the exact controllers and IC versions.
import {isDeepStrictEqual as equal} from 'node:util';
import selected from './fixture.json' with {type:'json'};

export const pins = Object.freeze({...selected, approved:Object.freeze([...selected.approved])});
export const modes = Object.freeze(['retain','release','extra','stale','allocated',
  'poolPaused','registryPaused','changed','unknown','overlap','dropped','missing']);
export const deadlineMs = 5000;

export function localOrigin(url) {
  return typeof url === 'string' && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(url) &&
    Number(url.slice(url.lastIndexOf(':')+1)) < 65536;
}

export function expected(cleared = false) {
  const {registry,target,governance,controller,poolWasm,registryWasm,approved} = pins;
  return {
    registry, target, governance, poolWasm, registryWasm,
    controllers:[registry,governance].sort(), registryControllers:[controller],
    registryVersion:BigInt(pins.registryVersion), poolVersion:BigInt(pins.poolVersion),
    registryRunning:true, poolRunning:true, revision:11, ready:true, enabled:true,
    candidates:1, candidate:{target,approved:true,hash:poolWasm,weight:8,slot:0},
    release:{active:true,version:1n,size:pins.bytes,hash:poolWasm,ordered:[...approved]},
    job:{id:1n,version:1n,requester:governance,target,before:2n,after:7n,phase:5,
      next:8,weight:7,hash:poolWasm,cycles:4_500_000_000_000n},
    pool:{registry,target,creation:0n,epoch:0n,retired:false,records:1n,
      mode:0,inventory:[0n,0n],paused:false,completed:0},
    available:1, hash:poolWasm,
    parts:cleared ? [] : [...approved].sort(),
    storeBytes:cleared ? 0n : 8n * 1024n * 1024n,
  };
}

export function review(observed, cleared=false) {
  const wanted = expected(cleared);
  if (!observed || typeof observed !== 'object') return 'unknown';
  if (observed.pool?.paused === true) return 'paused';
  if (observed.pool?.creation > 0n) return 'allocated';
  for (const k of Object.keys(wanted)) {
    if (!equal(observed[k],wanted[k])) return k;
  }
  return equal(observed,wanted) ? null : 'unexpected';
}

export function inWindow(elapsed, localElapsed) {
  return [elapsed,localElapsed].every(n => Number.isFinite(n) && n >= 0 && n < deadlineMs);
}

// Synchronous claim, before any read or dispatch. A rejected or ambiguous
// outcome also consumes the only attempt in this disposable installation.
export function singleAttempt(run) {
  let claimed = false;
  return async () => {
    if (claimed) return {state:'refused',reason:'consumed'};
    claimed = true;
    return run();
  };
}
