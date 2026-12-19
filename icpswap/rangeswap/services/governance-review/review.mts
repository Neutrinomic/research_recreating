// Read-only J21 checks against the registry and its managed pools. The
// operator host supplies authenticated readers and deployment pins separately
// from the proposal. No mutating method or executable approval is returned.
import {Principal} from '@icp-sdk/core/principal';
import {isDeepStrictEqual as same} from 'node:util';
import type * as Registry from '../../target/registry/guarded9-main/build/registry.wire.ts';
import type * as Pool from '../../target/candidate10/rangeswap.wire.ts';

export const REGISTRY = '37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e';
export const POOL = '562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1';
export const MAX_TARGETS = 8, MAX_AGE_MS = 30_000;
const SLOTS = 32;

export type RegistryRead = Pick<typeof Registry, 'service_info'|'metadata'|'pool_by_creation'|'candidates'|'pools'|'token_fee'>;
export type PoolRead = Pick<typeof Pool, 'metadata'|'pool_terms'>;
type Observation<T> = {source:string; network:string; at:number; value:T};
type Query<C> = <K extends keyof C>(source:string, method:K, ...args:
  C[K] extends {mode:'query', decodeRequest:(bytes:Uint8Array)=>infer A extends readonly unknown[]} ? A : never
) => Promise<Observation<C[K] extends {mode:'query', decodeResponse:(bytes:Uint8Array)=>infer R} ? R : never>>;
export type Status = {version:bigint; running:boolean; controllers:string[]; wasm:string};
export type Anchor = {network:string; registry:string; governance:string; registryControllers:string[]};
export type Readers = {
  anchor:Anchor;
  clock():Promise<number>;
  // The host binds the query identities to this authenticated session.
  // Management reads may use a different authorized observer.
  caller():Promise<string>;
  registry:Query<RegistryRead>;
  pool:Query<PoolRead>;
  status(source:string):Promise<Observation<Status>>;
};

type Pins = {registry:string; network:string; registryVersion:bigint; revision:number; issuedMs:number; expiresMs:number};
type Target = {id:string; version:bigint};
type Market = Target & {creation:bigint; phase:3|5};
type Candidate = Target & {weight:number};
export type Proposal = Pins & (
  | {method:'batchAddPoolControllersValidate'|'batchRemovePoolControllersValidate'; targets:Market[]; controllers:string[]}
  | {method:'batchAddInstallerControllersValidate'; targets:Candidate[]; controllers:string[]}
  | {method:'batchSetInstallerAdminsValidate'; targets:Candidate[]; admins:string[]}
  | {method:'addPoolInstallersValidate'|'removePoolInstallerValidate'; targets:Candidate[]}
);

const advice = {
  'invalid-plan':'Check the method, target list, principal spelling and review limits.',
  'authority':'Reconnect with the required governance identity. The two queue reviews also allow registry controllers.',
  'wrong-source':'Reconnect to the pinned network and canister with the verified clients.',
  'registry-changed':'Recheck the governance principal, registry controllers, release and revision.',
  'expired':'Fetch a fresh proposal and check the clock.',
  'target-changed':'Fetch the original canister and its current version. Never substitute a replacement pair.',
  'controllers':'Stop. The target needs exactly the registry and governance as controllers.',
  'module':'Check the approved module digest and installed release.',
  'not-active':'Removal requires a currently active creation. A retired pool remains a custody endpoint.',
  'unknown-creation':'Look up the original creation ID in this registry.',
  'inventory':'Refresh the full idle queue, including each weight and version. Split reviews cannot cover a fleet-wide action.',
  'not-idle':'Review a queued idle pool. Active, retiring and retired pools cannot be removed from the queue.',
  'already-listed':'Choose a new, empty pool that is absent from both the queue and the market directory.',
  'no-capacity':'Inspect registry capacity and pending provisioning jobs.',
  'missing-evidence':'Reconnect the authorized readers and repeat all checks.',
  'matches':'The requested controller membership already holds. No action is needed.',
  'keep-registry':'The registry is a mandatory controller. Keep it on every managed pool.',
  'keep-governance':'Governance is a mandatory controller. Keep it on every managed pool.',
  'extra-controller':'A third controller would break managed custody. Review limited pool permissions instead.',
  'installer-roles':'The registry provisions pools directly. Separate installer controller and admin roles are unavailable.',
  'candidate-only':'The evidence covers an idle pool candidate only. There is no external installer operation. Queue changes require an independent registry decision.',
} as const;
type Reason = keyof typeof advice;
type Row = Market|Candidate;
export type Report =
  | {state:'denied'; reason:Reason; hint:string; atIndex:number|null; executable:false; rows:[]}
  | {state:'already-satisfied'|'blocked'; reason:Reason; hint:string; executable:false;
      proposal:Proposal; caller:string; governance:string; observedMs:number; rows:Row[]};

class Refused extends Error {
  reason:Reason;
  constructor(reason:Reason) {super(reason); this.reason=reason;}
}
function check(test:unknown, reason:Reason='invalid-plan'):asserts test {
  if (!test) throw new Refused(reason);
}
function person(s:string) {
  try {
    return typeof s==='string' && s.length<=63 && s!=='aaaaa-aa' && s!=='2vxsx-fae' && Principal.fromText(s).toText()===s;
  } catch {return false;}
}
const idOf = (b:Uint8Array) => Principal.fromUint8Array(b).toText();
const hashOf = (v:readonly number[]) => v.length===32 && v.every(b=>Number.isInteger(b) && b>=0 && b<=255)
  ? Buffer.from(v).toString('hex') : '';
const positive = (n:bigint) => typeof n==='bigint' && n>0n && n<1n<<64n;
const uint = (n:number,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n>=0 && n<=max;
const distinct = (items:unknown[]) => new Set(items).size===items.length;
function list<T>(values:T[], max=MAX_TARGETS) {
  return Array.isArray(values) && values.length>0 && values.length<=max && Object.keys(values).length===values.length;
}
function members(items:string[],max=MAX_TARGETS) {
  return list(items,max) && distinct(items) && Array.from(items).every(person);
}
function exact(v:object, fields:string[]) {
  return v!=null && Object.getPrototypeOf(v)===Object.prototype && same(Object.keys(v).sort(),fields.sort());
}
function validate(p:Proposal, a:Anchor) {
  check(person(a.governance) && person(a.registry) && a.registry!==a.governance && members(a.registryControllers,10)
    && typeof a.network==='string' && /^[a-f0-9]{64}$/.test(a.network) &&
    p.network===a.network && p.registry===a.registry,'wrong-source');
  const fields=['method','targets','registry','network','registryVersion','revision','issuedMs','expiresMs'];
  switch (p.method) {
    case 'batchAddPoolControllersValidate':
    case 'batchRemovePoolControllersValidate':
    case 'batchAddInstallerControllersValidate':
      fields.push('controllers');
      check(members(p.controllers));
      break;
    case 'batchSetInstallerAdminsValidate':
      fields.push('admins');
      check(members(p.admins) && !p.admins.some(id=>[a.governance,a.registry,...a.registryControllers].includes(id)));
      break;
    case 'removePoolInstallerValidate':
      check(p.targets.length===1);
      break;
    case 'addPoolInstallersValidate':
      break;
    default:
      throw new Refused('invalid-plan');
  }
  check(exact(p,fields) && positive(p.registryVersion) && uint(p.revision,65535) && p.revision>0 &&
    uint(p.issuedMs) && uint(p.expiresMs) && p.expiresMs>p.issuedMs && p.expiresMs-p.issuedMs<=MAX_AGE_MS);
  check(list<Row>(p.targets) && distinct(p.targets.map(t=>t.id)));
  for (const target of p.targets) {
    check(person(target.id) && target.id!==a.registry && target.id!==a.governance && positive(target.version));
  }
  if (p.method==='batchAddPoolControllersValidate' || p.method==='batchRemovePoolControllersValidate') {
    check(distinct(p.targets.map(t=>t.creation)));
    for (const t of p.targets) {
      check(exact(t,['id','version','creation','phase']) && positive(t.creation) && [3,5].includes(t.phase));
      check(t.phase===3 || p.method==='batchAddPoolControllersValidate','not-active');
    }
  } else {
    for (const t of p.targets) check(exact(t,['id','version','weight']) && 'weight' in t && uint(t.weight,0xffffffff));
  }
}

function recommendation(p:Proposal,a:Anchor):Reason {
  switch (p.method) {
    case 'batchAddPoolControllersValidate':
      return p.controllers.every(id=>id===a.registry || id===a.governance)?'matches':'extra-controller';
    case 'batchRemovePoolControllersValidate':
      if (p.controllers.includes(a.registry)) return 'keep-registry';
      if (p.controllers.includes(a.governance)) return 'keep-governance';
      return 'matches';
    case 'batchSetInstallerAdminsValidate':
    case 'batchAddInstallerControllersValidate':
      return 'installer-roles';
    case 'addPoolInstallersValidate':
    case 'removePoolInstallerValidate':
      return 'candidate-only';
  }
}
export async function review(input:Proposal,read:Readers):Promise<Report> {
  let index:number|null=null;
  try {
    // Capture before the first await. Reconnecting to a different account
    // or network while a batch is open invalidates the entire observation.
    const p=structuredClone(input), a=structuredClone(read.anchor);
    validate(p,a);
    let at = p.issuedMs;
    const advance=(time:number)=>{
      check(uint(time) && time>=at && time<p.expiresMs,'expired');
      at=time;
    };
    const start=await read.clock();
    advance(start);
    const caller=await read.caller();
    const factory=p.method==='addPoolInstallersValidate' || p.method==='removePoolInstallerValidate';
    check(person(caller) && (caller===a.governance || (factory && a.registryControllers.includes(caller))),'authority');
    const registry=a.registry;
    const mandatory=[registry,a.governance].sort();
    async function scope<T>(source:string, request:Promise<Observation<T>>):Promise<T> {
      const o=await request;
      check(o.source===source && o.network===a.network,'wrong-source');
      const value=structuredClone(o.value);
      advance(o.at);
      advance(await read.clock());
      return value;
    }
    async function access() {
      check(await read.caller()===caller,'authority');
      check(same(a,read.anchor),'wrong-source');
      advance(await read.clock());
    }
    async function status(source:string,version:bigint) {
      const s=await scope(source,read.status(source));
      const root=source===registry;
      check(s.version===version && s.running===true,root?'registry-changed':'target-changed');
      check(s.wasm===(root?REGISTRY:POOL),'module');
      const expected=root?[...a.registryControllers].sort():mandatory;
      check(members(s.controllers,10) && same(s.controllers.sort(),expected),root?'registry-changed':'controllers');
    }
    async function registryState() {
      await access();
      await status(registry,p.registryVersion);
      const m=await scope(registry,read.registry(registry,'metadata'));
      const s=await scope(registry,read.registry(registry,'service_info'));
      check(idOf(m.governance)===a.governance && idOf(s.registry)===registry && m.changes===p.revision &&
        s.ic_version===p.registryVersion && uint(m.available,SLOTS),'registry-changed');
      return {ledger:idOf(m.ledger),hash:hashOf(m.hash),available:m.available};
    }

    async function market(t:Market) {
      const row=(await scope(registry,read.registry(registry,'pool_by_creation',t.creation)))?.some;
      check(row && row.creation===t.creation && idOf(row.id)===t.id,'unknown-creation');
      check(row.phase===t.phase,'target-changed');
      check(hashOf(row.hash)===POOL,'module');
      await status(t.id,t.version);
      const terms=await scope(t.id,read.pool(t.id,'pool_terms'));
      const m=await scope(t.id,read.pool(t.id,'metadata'));
      const assets=[idOf(m.ledger0),idOf(m.ledger1)];
      check(terms.creation===t.creation && idOf(terms.registry)===registry && terms.retired===(t.phase===5) &&
        idOf(terms.creator)===idOf(row.creator) && person(idOf(terms.creator)) &&
        terms.fee_ppm===row.tier && terms.spacing===row.spacing && assets[0]<assets[1] && assets.every(person) &&
        same(assets,[idOf(row.ledger0),idOf(row.ledger1)]),'target-changed');
      return row;
    }
    async function queue(snapshot:Awaited<ReturnType<typeof registryState>>) {
      const q=await scope(registry,read.registry(registry,'candidates'));
      check(snapshot.hash===POOL,'module');
      check(q.length<=SLOTS && q.length===snapshot.available && distinct(q.map(e=>idOf(e.id))) &&
        distinct(q.map(e=>e.slot)) && q.every(e=>person(idOf(e.id)) && uint(e.slot,SLOTS-1) &&
          uint(e.weight,0xffffffff) && e.approved===true && hashOf(e.hash)===POOL),'inventory');
      if (p.method==='batchAddInstallerControllersValidate' || p.method==='batchSetInstallerAdminsValidate') {
        check(q.length===p.targets.length,'inventory');
      }
      // Queue entries are single-use pools. They cannot also be created,
      // held in activation, retiring or historical pools on this registry.
      const existing:string[]=[];
      for (const phase of [2,3,4,5]) {
        const part=await scope(registry,read.registry(registry,'pools',phase,0n,SLOTS));
        check(part.length<=SLOTS && part.every(r=>r.phase===phase && positive(r.creation)),'inventory');
        existing.push(...part.map(r=>idOf(r.id)));
      }
      check(existing.length+q.length<=SLOTS && distinct(existing) && !q.some(e=>existing.includes(idOf(e.id))),'inventory');
      if (p.method==='addPoolInstallersValidate') {
        check(existing.length+q.length+p.targets.length<=SLOTS,'no-capacity');
      }
      return {q,existing};
    }
    async function scan(snapshot:Awaited<ReturnType<typeof registryState>>) {
      index=null;
      if (p.method==='batchAddPoolControllersValidate' || p.method==='batchRemovePoolControllersValidate') {
        const values=[];
        for (const [i,t] of p.targets.entries()) {
          index=i;
          await access();
          values.push(await market(t));
        }
        index=null;
        return values;
      }
      const inventory=await queue(snapshot);
      for (const [i,t] of p.targets.entries()) {
        index=i;
        await access();
        const listed=inventory.q.find(e=>idOf(e.id)===t.id);
        if (p.method==='addPoolInstallersValidate') {
          check(!listed && !inventory.existing.includes(t.id) && t.id!==snapshot.ledger,'already-listed');
          const asset=await scope(registry,read.registry(registry,'token_fee',Principal.fromText(t.id).toUint8Array()));
          check(asset===null,'already-listed');
        } else {
          check(listed,'not-idle');
          check('weight' in t && listed.weight===t.weight,'inventory');
        }
        await status(t.id,t.version);
        const terms=await scope(t.id,read.pool(t.id,'pool_terms'));
        check(idOf(terms.registry)===registry && terms.creation===0n && terms.epoch===0n && terms.retired===false,'not-idle');
      }
      index=null;
      return inventory;
    }

    const initial=await registryState();
    const first=await scan(initial);
    const second=await scan(initial);
    check(same(first,second),'target-changed');
    check(same(initial,await registryState()),'registry-changed');
    await access();
    const reason=recommendation(p,a);
    return {state:reason==='matches'?'already-satisfied':'blocked', reason, hint:advice[reason], executable:false,
      caller, governance:a.governance, proposal:p, observedMs:at, rows:p.targets};
  } catch (e) {
    const reason=e instanceof Refused?e.reason:'missing-evidence';
    return {state:'denied', reason, hint:advice[reason], atIndex:index, executable:false, rows:[]};
  }
}
