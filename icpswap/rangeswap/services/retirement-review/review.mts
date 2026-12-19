// Local governance reader. The query vocabulary is derived from these exact
// verified Wire clients. Neither client type exposes a pool or registry update.
import type * as Pool from '../../target/candidate9/rangeswap.wire.ts';
import type * as Registry from '../../target/registry/guarded9-main/build/registry.wire.ts';
import type {Principal} from '@icp-sdk/core/principal';
import {isDeepStrictEqual as same} from 'node:util';
import {text, inspectPool} from '../refunds/inventory.mjs';
import {getCycleInfo} from '../lifecycle/capacity.mjs';

export const REGISTRY = '37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e';
export const POOL = 'b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b';
export const MAX_TARGETS = 8, MAX_PAGES = 512;
export type Target = {
  pool: string; creation: bigint; creator: string; ledgers: [string, string];
  tier: number; spacing: number; version: bigint; records: bigint;
};
export type Plan = {
  registry: string; governance: string; network: string;
  registryVersion: bigint; revision: number; batchId?: bigint;
  targets: Target[]; maxAgeMs: number; maxBackupAgeMs: number; maxPages: number;
  reserve: {days: bigint; exitReserve: bigint; perPending: bigint; trades: bigint; perTrade: bigint};
};

type PoolReads = Pick<typeof Pool, 'operator_health' | 'operator_limits' | 'metadata' | 'pool_terms' |
  'retirement_inventory' | 'recovery_obligations' | 'open_obligations'>;
type RegistryReads = Pick<typeof Registry, 'service_info' | 'metadata' | 'pool_by_creation' | 'batch_status'>;
type Args<T> = T extends {mode:'query', decodeRequest:(bytes:Uint8Array)=>infer A extends readonly unknown[]} ? A : never;
type Reply<T> = T extends {mode:'query', decodeResponse:(bytes:Uint8Array)=>infer R} ? R : never;
type Source<M> = {
  canisterId: Principal; principal: Principal; network: string; wasm: string;
  query<K extends keyof M>(method: K, ...args: Args<M[K]>): Promise<{pool: string; at: number; value: Reply<M[K]>}>;
};
type Status = {
  pool: string; at: number; running: boolean; controllers: Principal[];
  wasm: string; version: bigint; cycles: bigint; idleCyclesPerDay: bigint;
};
type Copy = {
  receipt: {id:string; scope:string; revision:number; tip:string; at:number; certificate:string};
  image: {wasm:Uint8Array; wasmSha256:string; descriptor:unknown; createPayloadCodec:Function; wire:typeof Pool};
  rootKey: Uint8Array; vault: {get(path:string):Promise<Uint8Array|null>};
};
export type PoolClient = Source<PoolReads> & {status(): Promise<Status>; rawTip(): Promise<Uint8Array>};
export type Clients = {
  registry: Source<RegistryReads>; pools: ReadonlyMap<string,PoolClient>; clock():Promise<number>;
  copies?: ReadonlyMap<string, Copy>;
};
type Lookup = <K extends keyof RegistryReads>(method:K,...args:Args<RegistryReads[K]>)=>Promise<Reply<RegistryReads[K]>>;
type Read = <K extends keyof PoolReads>(method:K,...args:Args<PoolReads[K]>)=>Promise<Reply<PoolReads[K]>>;
type Health = Reply<PoolReads['operator_health']>;
type Limits = Reply<PoolReads['operator_limits']>;
type Pair = [bigint,bigint];
type Owner = {available:Pair; reserved:Pair; dust:Pair; canExit:boolean; orders:unknown[]; pending:{id:bigint;state:number}[]};
const positive = (n:bigint) => typeof n === 'bigint' && n > 0n && n < 1n << 64n;
const integer = (n:number,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n > 0 && n <= max;
const person = (p:string) => typeof p === 'string' && p.length <= 63 && p !== '2vxsx-fae' && p !== 'aaaaa-aa' && text(p) === p;

export type Denial = 'invalid-plan'|'governance'|'registry-changed'|'batch-mismatch'|'unknown-creation'|
  'not-retired'|'wrong-creation'|'wrong-client'|'pool-changed'|'expired'|'controllers'|'unavailable';
class Refusal extends Error {
  code: Denial;
  constructor(code:Denial) {super(code); this.code = code;}
}
function requireThat(value:unknown, code:Denial): asserts value {
  if (!value) throw new Refusal(code);
}

function validate(p:Plan) {
  // The result retains this reviewed plan. Reject unexpected extra fields
  // so transport credentials or private copy handles cannot hitch a ride.
  const only = (item:object,keys:string[])=>Object.keys(item).every(k=>keys.includes(k));
  requireThat(only(p,['registry','governance','network','registryVersion','revision','batchId','targets',
    'maxAgeMs','maxBackupAgeMs','maxPages','reserve']) &&
    only(p.reserve,['days','exitReserve','perPending','trades','perTrade']),'invalid-plan');
  requireThat(Array.isArray(p.targets) && integer(p.targets.length,MAX_TARGETS) &&
    person(p.registry) && person(p.governance) && p.registry !== p.governance &&
    typeof p.network === 'string' && /^[a-f0-9]{64}$/.test(p.network) &&
    positive(p.registryVersion) && integer(p.revision,65535) &&
    (p.batchId === undefined || positive(p.batchId)) &&
    integer(p.maxPages,MAX_PAGES) && integer(p.maxAgeMs) && integer(p.maxBackupAgeMs), 'invalid-plan');
  for (const n of [p.reserve.days,p.reserve.exitReserve,p.reserve.perPending,p.reserve.trades,p.reserve.perTrade])
    requireThat(typeof n === 'bigint' && n > 0n && n < 1n<<128n, 'invalid-plan');
  const ids = new Set(), creations = new Set();
  for (const t of p.targets) {
    requireThat(only(t,['pool','creation','creator','ledgers','tier','spacing','version','records']) &&
      Array.isArray(t.ledgers) && t.ledgers.length === 2 && person(t.ledgers[0]) && person(t.ledgers[1]) &&
      person(t.pool) && person(t.creator) && new Set([t.pool,p.registry,...t.ledgers]).size === 4 &&
      !ids.has(t.pool) && !creations.has(t.creation) && positive(t.creation) && positive(t.version) &&
      positive(t.records) && integer(t.tier,0xffffffff) && integer(t.spacing,0x7fffffff), 'invalid-plan');
    ids.add(t.pool);
    creations.add(t.creation);
  }
}

// Check every supplied canister by its retained creation. A later market with
// the same token pair and fee must never answer for the retired market.
async function members(p:Plan, query:Lookup, mark:(i:number|null)=>void) {
  const meta = await query('metadata');
  requireThat(text(meta.governance) === p.governance,'governance');
  const service = await query('service_info');
  requireThat(text(service.registry) === p.registry && service.ic_version === p.registryVersion &&
    meta.changes === p.revision,'registry-changed');
  if (p.batchId !== undefined) {
    const b = (await query('batch_status',p.batchId))?.some;
    requireThat(b && b.id === p.batchId && b.kind === 4 && b.value === 0 && text(b.subject) === '2vxsx-fae' &&
      text(b.owner) === p.governance && b.revision <= p.revision && b.versions.length === p.targets.length &&
      same(b.targets,p.targets.map(t=>t.creation)) && same([...b.states],p.targets.map(()=>3)) &&
      p.targets.every((t,i)=>positive(b.versions[i]) && b.versions[i] < t.version),'batch-mismatch');
  }
  for (const [i,t] of p.targets.entries()) {
    mark(i);
    const e = (await query('pool_by_creation', t.creation))?.some;
    requireThat(e, 'unknown-creation');
    requireThat(e.phase === 5, 'not-retired');
    requireThat(e.creation === t.creation && text(e.id) === t.pool && text(e.creator) === t.creator &&
      text(e.ledger0) === t.ledgers[0] && text(e.ledger1) === t.ledgers[1] &&
      e.tier === t.tier && e.spacing === t.spacing && Buffer.from(e.hash).toString('hex') === POOL,'wrong-creation');
  }
  mark(null);
  requireThat((await query('service_info')).ic_version === p.registryVersion,'registry-changed');
}

async function current(t:Target, read:Read) {
  const health = await read('operator_health');
  requireThat(health.retired === true && [1,2].includes(health.mode) &&
    health.version === t.version && health.records === t.records, 'pool-changed');
  return health;
}

// Missing or truncated recovery pages cannot mean zero. Foreign slots come
// first, followed by one physical staged slot per retained pair owner key.
async function returns(t:Target, read:Read, limits:Limits, maxPages:number) {
  const slots = limits.foreign_limit + limits.staged0_used + limits.staged1_used;
  requireThat(limits.foreign_limit === 128 && integer(slots,maxPages*32),'unavailable');
  const keys = new Set();
  const staged:Pair = [0n,0n];
  let disputed = 0, foreign = 0;
  for (let offset=0;offset<slots;offset+=32) {
    const page = await read('recovery_obligations',offset);
    const end = Math.min(slots,offset+32);
    requireThat(page.version === t.version && page.open.length <= end-offset &&
      (end === slots ? page.next === null : page.next?.some === end),'unavailable');
    for (const row of page.open) {
      const ledger = text(row.ledger), owner = text(row.owner), asset = t.ledgers.indexOf(ledger);
      const key = owner + '/' + ledger, s = row.status;
      requireThat(person(owner) && person(ledger) && !keys.has(key) && row.paired === (asset >= 0) &&
        row.paired === (offset >= limits.foreign_limit) && [1,2,5].includes(s.state) && s.code === 0 &&
        positive(s.id) && positive(s.gross) && s.gross > s.fee,'unavailable');
      keys.add(key);
      if (s.state === 5) ++disputed;
      if (asset >= 0) staged[asset] += s.gross;
      else ++foreign;
    }
  }
  requireThat(foreign <= limits.foreign_used && keys.size - foreign <= slots - limits.foreign_limit, 'unavailable');
  return {open:keys.size, foreign, disputed, staged, pages:Math.ceil(slots/32)};
}

async function book(p:Plan,t:Target,read:Read,h:Health,limits:Limits) {
  const report = await inspectPool({...t,registry:p.registry}, (name:string,...args:Args<PoolReads['retirement_inventory']>)=>{
    requireThat(name === 'retirement_inventory','unavailable');
    return read('retirement_inventory',...args);
  }, {maxPages:p.maxPages});
  const [accounts,operations,positions] = report.counts;
  requireThat(report.revision === t.records && report.canClear === false &&
    accounts === BigInt(h.users) && operations === BigInt(h.admissions) && positions === BigInt(limits.positions),'unavailable');
  const meta = await read('metadata'), terms = await read('pool_terms');
  requireThat(terms.retired && !terms.can_deposit && !terms.orders && terms.epoch === h.epoch &&
    terms.creation === t.creation && text(terms.registry) === p.registry && text(terms.creator) === t.creator &&
    terms.fee_ppm === t.tier && terms.spacing === t.spacing && text(terms.receiver) === report.receiver &&
    meta.records === t.records && meta.mode === h.mode && same([text(meta.ledger0),text(meta.ledger1)],t.ledgers) &&
    same(report.inventory,[meta.inventory0,meta.inventory1]) && same(report.protocol,[terms.protocol0,terms.protocol1]) &&
    same(report.fees,[meta.fee0,meta.fee1]),'unavailable');

  const available:Pair=[0n,0n], reserved:Pair=[0n,0n], dust:Pair=[0n,0n];
  const pending = new Set<string>();
  let orders=0, blocked=0, feeHolds=0, disputed=0;
  for (const [owner,r] of Object.entries(report.owners as Record<string,Owner>)) {
    if (!r.canExit) ++blocked;
    orders += r.orders.length;
    for (const i of [0,1]) {
      available[i] += r.available[i];
      reserved[i] += r.reserved[i];
      dust[i] += r.dust[i];
    }
    for (const leg of r.pending) {
      pending.add(owner+'/'+leg.id);
      if (leg.state === 7) ++feeHolds;
      if (leg.state === 8) ++disputed;
    }
  }
  // The pending slot index is separate from the inspection projection.
  requireThat(pending.size === h.pending_operations,'unavailable');
  let cursor=0;
  for (let page=0;pending.size;page++) {
    requireThat(page < p.maxPages,'unavailable');
    const rows = await read('open_obligations',cursor,16);
    requireThat(integer(rows.length,16),'unavailable');
    for (const row of rows) {
      requireThat(row.cursor > cursor && pending.delete(text(row.owner)+'/'+row.id),'unavailable');
      cursor = row.cursor;
    }
  }
  return {accounts, operations, positions, orders, blocked, available, reserved, dust, feeHolds, disputed,
    pending:h.pending_operations, inventory:report.inventory as Pair, protocol:report.protocol as Pair, canClear:false as const};
}

type Reading = {
  state:'met'|'depleted'|'shortfall'; records:bigint; version:bigint; retired:boolean;
  liquid:bigint; reserve:bigint; reserveGap:bigint; warnings:string[];
  detail:{state:'current'|'missing'|'expired'|'olderRevision'|'unavailable'; revision?:bigint; capturedAt?:number};
};
type View = {
  client: PoolClient; read: Read; sample: PoolClient['query']; status: ()=>Promise<Status>; rawTip: ()=>Promise<Uint8Array>;
  copy:Copy|null; target:Target;
};
type Row = Target & {
  canClear:false; complete:boolean;
  inventory:Awaited<ReturnType<typeof book>>|null;
  returns:Awaited<ReturnType<typeof returns>>|null;
  backup:Reading['detail'];
  resources:Pick<Reading,'state'|'liquid'|'reserve'|'reserveGap'|'warnings'>|null;
  work:{mode:number; paused:boolean; workflows:number; logical:number; physical:number; outgoing:bigint; backlog:bigint};
};

async function observe(p:Plan,v:View,clock:Clients['clock']):Promise<Row> {
  const {client,read,sample,status,rawTip,target:t,copy} = v;
  const h = await current(t,read);
  const limits = await read('operator_limits');
  requireThat(limits.version === t.version && limits.mode === h.mode, 'pool-changed');
  const inventory = await book(p,t,read,h,limits).catch(()=>null);
  const journal = await returns(t,read,limits,p.maxPages).catch(()=>null);
  const work = {mode:h.mode, paused:h.dispatch_paused, workflows:h.workflow_pending,
    logical:h.logical_calls, physical:h.physical_calls, outgoing:h.reactor_outgoing, backlog:limits.forwarding_backlog};
  const monitor = {principal:client.principal, canisterId:client.canisterId, network:p.network, role:'backup',
    status,rawTip,
    async query(name:keyof PoolReads) {
      requireThat(['operator_health','operator_limits','pool_terms','metadata'].includes(name),'unavailable');
      return sample(name);
    }};
  const scope = {identity:{...t,registry:p.registry}, role:'backup', operator:p.governance, network:p.network,
    wasm:POOL, policy:p.reserve, clock, maxAgeMs:p.maxAgeMs, maxBackupAgeMs:p.maxBackupAgeMs};
  const capped = copy && !integer(copy.receipt.revision,p.maxPages*8);
  // The JS monitor defaults its third argument to null. Type its optional
  // selected receipt and the two result shapes at this adapter boundary.
  const monitorPool = getCycleInfo as (config:typeof scope,source:typeof monitor,copy:Copy|null)
    =>Promise<Reading|{state:'unknown'}>;
  const result = await monitorPool(scope,monitor,capped ? null : copy);
  const valid = result.state !== 'unknown' && result.retired && result.version === t.version && result.records === t.records;
  const backup:Reading['detail'] = valid && !capped ? {...result.detail} : {state:'unavailable'};
  const resources = valid ? {state:result.state,liquid:result.liquid,reserve:result.reserve,
    reserveGap:result.reserveGap,warnings:result.warnings} : null;
  return {...t, inventory, returns:journal, work, backup, resources, canClear:false,
    complete:!!inventory && !!journal && !!resources && backup.state === 'current'};
}

export type Review = {
  membership:'denied'; reason:Denial; targetIndex:number|null; complete:false; canClear:false; rows:[];
} | {
  membership:'verified'; plan:Plan; observedFrom:number; observedUntil:number; complete:boolean;
  canClear:false; rows:Row[];
};

// The admission guard checks the signed client's principal against the
// registry before querying any private pool. On final fence failure discard
// all rows, even if a different pool had a perfectly valid earlier reading.
export async function batchClearRemovedPoolValidate(input:Plan, clients:Clients):Promise<Review> {
  let index:number|null=null, validPlan=false;
  try {
    validate(input);
    const p = structuredClone(input);
    validate(p);
    validPlan=true;
    const mark = (i:number|null)=>{index=i;};
    const clock = clients.clock.bind(clients), start = await clock();
    let last=start;
    function advance(at:number) {
      requireThat(integer(at) && at>=last && at-start<=p.maxAgeMs,'expired');
      last=at;
    }
    advance(start);
    let invalid:unknown;
    async function guarded<T>(action:()=>Promise<T>) {
      try { return await action(); }
      catch (e) { if (e instanceof Refusal) invalid ??= e; throw e; }
    }
    function scoped<M>(source:Source<M>,pool:string,wasm:string) {
      const bound = ()=>{
        requireThat(source && text(source.principal) === p.governance,'governance');
        requireThat(text(source.canisterId) === pool && source.wasm === wasm && source.network === p.network,'wrong-client');
      };
      const sample = <K extends keyof M>(method:K,...args:Args<M[K]>)=>guarded(async()=>{
        bound();
        const q = await source.query(method,...args);
        bound();
        requireThat(q.pool === pool,'wrong-client');
        advance(q.at);
        return q;
      });
      return {bound,sample,async query<K extends keyof M>(method:K,...args:Args<M[K]>) {
        return (await sample(method,...args)).value;
      }};
    }
    const registry = scoped(clients.registry,p.registry,REGISTRY);
    await members(p,registry.query,mark);
    const views = p.targets.map((t,i):View=>{
      mark(i);
      const client = clients.pools.get(t.pool);
      requireThat(client,'wrong-client');
      const {query:read,sample,bound} = scoped<PoolReads>(client,t.pool,POOL);
      bound();
      const selected = clients.copies?.get(t.pool);
      const copy = selected ? {...selected,receipt:Object.freeze({...selected.receipt})} : null;
      async function status() {
        bound();
        const s = await client!.status();
        bound();
        advance(s.at);
        requireThat(s.running === true && s.pool === t.pool && s.wasm === POOL && s.version === t.version,'pool-changed');
        requireThat(same(s.controllers.map(text).sort(),[p.governance,p.registry].sort()),'controllers');
        return s;
      }
      async function rawTip() {
        bound();
        const bytes = await client!.rawTip();
        bound();
        return bytes;
      }
      return {client,read,sample,status:()=>guarded(status),rawTip:()=>guarded(rawTip),copy,target:t};
    });
    const rows:Row[]=[];
    for (const [i,v] of views.entries()) {
      mark(i);
      await v.status();
      rows.push(await observe(p,v,clock));
      if (invalid) throw invalid;
    }
    for (const [i,v] of views.entries()) {
      mark(i);
      await v.status();
      await current(v.target,v.read);
    }
    mark(null);
    await members(p,registry.query,mark);
    const end = await clock();
    advance(end);
    for (const r of rows) {
      if (r.backup.state === 'current' && (!r.backup.capturedAt || end-r.backup.capturedAt>p.maxBackupAgeMs)) {
        r.backup.state='expired';
        r.complete=false;
      }
    }
    return {membership:'verified',plan:p,observedFrom:start,observedUntil:end,complete:rows.every(r=>r.complete),
      canClear:false,rows};
  } catch (e) {
    return {membership:'denied',reason:e instanceof Refusal?e.code:validPlan?'unavailable':'invalid-plan',
      targetIndex:index,complete:false,canClear:false,rows:[]};
  }
}
