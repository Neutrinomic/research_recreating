// Operator-side verification of bounded release pages. A trusted generated
// client pins the expected service instance and query authority externally.
import {createHash} from 'node:crypto';

const PART=512*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const isBytes=b=>b instanceof Uint8Array;
const same=(a,b)=>a instanceof Uint8Array && b instanceof Uint8Array && a.length===b.length && a.every((v,i)=>v===b[i]);
const requireValue=(ok,problem)=>{if(!ok) throw new Error(problem)};
const plain=b=>Array.isArray(b)&&b.every(x=>Number.isInteger(x)&&x>=0&&x<=255)?Uint8Array.from(b):b;
const id=x=>typeof x==='bigint' && x>0n && x<=0xffffffffffffffffn;

export function describe(code) {
  if(!Number.isInteger(code)) return "Unknown result. Check retained state before retrying.";
  return [
    'Recorded. Read the current release state.',
    'Check the image length, part length and hash format.',
    'The release changed. Refresh the session and version before continuing.',
    'Check the configured uploader or approver identity.',
    'Wait for all parts and verify the combined image first.',
    'The image differs from the reviewed build. Stop and inspect the bytes.',
    'The retention limit is reached. Preserve approvals before migration.',
    'Dispatcher paused. Wait for the maintenance window to end.',
  ][code] ?? 'Unknown result. Check retained state before retrying.';
}

// Pins must come from an independent release review. Version applies to
// active or historical images. Staging is pinned by its unique session.
export async function readImage(call, pins) {
  const {kind,session,version,role,sha256,size}=pins;
  requireValue(isBytes(pins.registry) && pins.registry.length>0 && pins.registry.length<=29,'Invalid registry pin');
  const registry=Uint8Array.from(pins.registry);
  requireValue(role===1 || role===2,'Invalid role');
  requireValue(id(session) && (kind==='staging' || id(version)),'Invalid image identity');
  requireValue(Number.isInteger(size) && size>=8 && size<=8*PART,'Invalid size');
  requireValue(typeof sha256==='string' && /^[a-f0-9]{64}$/.test(sha256),'Invalid digest');
  const method=kind==='active'?'get_active_wasm':kind==='staging'?'get_staging_wasm':kind==='retained'?'get_release_wasm':null;
  requireValue(method,'Invalid image selection');
  const state=async()=>{
    const s=(await call('release_state'))?.some;
    requireValue(s && s.role===role && same(plain(s.registry),registry) && s.part_size===PART,'Registry or release role changed');
    if(kind==='active') requireValue(s.version===version,'Active version changed');
    const m=kind==='retained'?(await call('release_manifest',version))?.some:
      kind==='active'?s.active?.some:s.staged?.some;
    requireValue(m && m.session===session && m.sealed===true && m.size===size && m.received===size,'Image incomplete or replaced');
    const h=plain(m.hash);
    requireValue(isBytes(h) && h.length===32 && Buffer.from(h).toString('hex')===sha256,'Manifest does not match the reviewed release');
  };
  await state();
  const result=new Uint8Array(size);
  const parts=[];
  for(let offset=0;offset<size;offset+=PART){
    const part=(await call(method,kind==='staging'?session:version,parts.length))?.some;
    requireValue(isBytes(part)&&part.length===Math.min(PART,size-offset),'Missing, truncated or stale page');
    result.set(part,offset);
    parts.push(hash(result.subarray(offset,offset+part.length)));
  }
  await state();
  requireValue(hash(result)===sha256,'Bytes do not match the reviewed release');
  const receipt={kind,role,session,version:kind==='staging'?undefined:version,sha256,size,parts};
  Object.defineProperty(receipt,'bytes',{value:result,enumerable:false});
  return receipt;
}

// The operator supplies a separately authorized signer. Every mutating
// request uses the exact values that the operator inspected. A transport
// exception leaves the result unknown and never causes an automatic retry.
function bind(pins) {
  requireValue(isBytes(pins.registry),'Invalid registry pin');
  return {...pins,registry:Uint8Array.from(pins.registry)};
}
async function submit(call, request) {
  try {
    const code=await call(...request);
    if(code===0) return {state:'recorded'};
    if(Number.isInteger(code)&&code>=1&&code<=7) return {state:'refused',code,next:describe(code)};
  } catch {
    // The effect may have committed even if the signer reports a failure.
  }
  return {state:'uncertain',next:'Read the session and retained version. Do not retry from an old review.'};
}

export async function activateReviewed(call,pins) {
  const snapshot=bind(pins);
  const {session,role,registry,version,sha256}=snapshot;
  requireValue(id(version),'Invalid release version');
  await readImage(call,{...snapshot,kind:'staging'});
  return submit(call,['activate_wasm',session,Buffer.from(sha256,'hex'),registry,role,version]);
}

export async function clearReviewed(call,pins) {
  const {session,role,registry,sha256,size,received,sealed}=bind(pins);
  const state=(await call('release_state'))?.some;
  requireValue(state && state.role===role && same(plain(state.registry),registry),'Registry or release role changed');
  const current=state.staged?.some;
  requireValue(id(session) && current && current.session===session && current.size===size &&
    current.received===received && current.sealed===sealed &&
    Buffer.from(current.hash).toString('hex')===sha256,'Staging changed. Review it again.');
  return submit(call,['clear_chunks',session,received,sealed]);
}
