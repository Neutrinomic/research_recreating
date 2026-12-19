// Version-specific scope, capacity, checkpoint and query driver adapted from
// ../retirement-stream/stream.mjs. Its authenticated state is incompatible.
// The caller provides a scoped, authenticated query client, a read-only
// management status observation and a protected key. No update API is used.
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {serialize,deserialize} from 'node:v8';
import {isDeepStrictEqual as same} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {check,u64,count,pair,id,token,buckets,header,returns} from '../retirement-stream/book.mjs';
import {MAX,initial,page,obligations,report} from './lanes.mjs';

export const MAX_CHECKPOINT=4*1024*1024;
const domain=Buffer.from('rangeswap/retirement-renewals/v1');
const digest=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
function principal(x) {
  check(typeof x==='string' && x.length<=63 && Principal.fromText(x).toText()===x,'Use canonical principal text');
  token(x);
  return x;
}
function pin(input) {
  const {pool,registry,creator,creation,tier,spacing,version,revision,network,wasm,controller}=input;
  check(Array.isArray(input.controllers) && input.controllers.length>0 && input.controllers.length<=10 &&
    Array.isArray(input.ledgers) && input.ledgers.length===2,'Invalid scope');
  const controllers=[...input.controllers].map(principal).sort(),ledgers=[...input.ledgers].map(principal);
  for (const value of [pool,registry,creator,controller]) principal(value);
  check(new Set(controllers).size===controllers.length && controllers.includes(controller) && ledgers[0]<ledgers[1] &&
    new Set([pool,registry,...ledgers]).size===4 && digest(network) && digest(wasm) &&
    u64(creation)>0n && u64(version)>0n && u64(revision)>0n && count(tier,1_000_000)>0 &&
    count(spacing,0x7fff_ffff)>0,'Invalid scope');
  const focus=input.focus==null?null:principal(input.focus);
  const after=count(input.after??0,MAX.operations);
  return {pool,registry,creator,creation,tier,spacing,version,revision,network,wasm,controller,controllers,ledgers,focus,after};
}

function seal(s,key) {
  const nonce=randomBytes(12);
  const c=createCipheriv('aes-256-gcm',key,nonce);
  c.setAAD(domain);
  const data=Buffer.concat([nonce,c.update(serialize(s)),c.final(),c.getAuthTag()]);
  check(data.length<=MAX_CHECKPOINT,'Checkpoint too large');
  return data;
}
function restore(input,key,scope) {
  check(input instanceof Uint8Array && input.length>28 && input.length<=MAX_CHECKPOINT,'Invalid checkpoint length');
  let s;
  try {
    const d=createDecipheriv('aes-256-gcm',key,input.subarray(0,12));
    d.setAAD(domain);
    d.setAuthTag(input.subarray(-16));
    // Authenticate before interpreting any serialized aggregate or cursor.
    const decoded=Buffer.concat([d.update(input.subarray(12,-16)),d.final()]);
    s=deserialize(decoded);
  } catch {throw new Error('Checkpoint authentication failed');}
  check(same(s.scope,scope),'Checkpoint belongs to another review');
  return s;
}

function reader(scope,client) {
  function bound() {
    check(client.principal===scope.controller && client.canisterId===scope.pool &&
      client.network===scope.network && client.wasm===scope.wasm,'Wrong authenticated client');
  }
  async function query(name,...args) {
    bound();
    const item=await client.query(name,...args);
    bound();
    check(item.pool===scope.pool,'Wrong query source');
    return item.value;
  }
  async function status() {
    bound();
    const r=await client.status();
    bound();
    check(r.pool===scope.pool && r.running===true && r.wasm===scope.wasm &&
      r.version===scope.version && Array.isArray(r.controllers) &&
      same([...r.controllers].sort(),scope.controllers),'Controller, image or version changed');
  }
  return {query,status};
}

async function observe(b,query) {
  const h=await query('operator_health');
  const l=await query('operator_limits');
  const m=await query('metadata');
  const t=await query('pool_terms');
  const ledgers=b.ledgers.map(token),registry=token(b.registry);
  check(h.retired===true && h.version===b.version && h.records===b.revision && [1,2].includes(h.mode) &&
    h.mode===m.mode && m.records===b.revision && id(m.ledger0)===ledgers[0] && id(m.ledger1)===ledgers[1] &&
    t.creation===b.creation && id(t.registry)===registry && t.retired===true && t.can_deposit===false &&
    t.orders===false && id(t.creator)===token(b.creator) && t.fee_ppm===b.tier && t.spacing===b.spacing &&
    u64(t.epoch)>0n && t.epoch===h.epoch && l.mode===h.mode && l.version===b.version,
    'Original retired book required at pinned revision');
  const owners=count(h.users,MAX.owners),operations=count(h.admissions,MAX.operations);
  const positions=count(l.positions,MAX.positions);
  check(owners<=count(h.user_slots,MAX.owners) && positions<=count(l.max_positions,MAX.positions) &&
    h.max_records===MAX.records && h.records<=MAX.records &&
    operations<=1_000_000+l.max_positions+32*h.user_slots+MAX.shared && b.after<=operations && l.foreign_limit===128 &&
    l.staged_limit_per_asset===65536 && BigInt(operations)<=h.records,'Capacity mismatch');
  const used=[count(l.staged0_used,65536),count(l.staged1_used,65536)];
  return {ordinaryLimit:1_000_000+l.max_positions+16*h.user_slots,pool:token(b.pool),registry,ledgers,mode:h.mode,epoch:h.epoch,owners,operations,positions,
    fees:pair(m,'fee'),inventory:pair(m,'inventory'),protocol:pair(t,'protocol'),receiver:t.receiver,
    pending:count(h.pending_operations,operations),buckets:buckets(h.totals),slots:128+used[0]+used[1],
    foreignUsed:count(l.foreign_used,128),stagedUsed:used};
}

// Read at most maxPages data pages. Each invocation also performs two
// management reads, two sets of four fence queries and one terminal check.
export async function reviewChunk(input,client,{key,checkpoint=null,maxPages=256}) {
  check(key instanceof Uint8Array && key.length===32,'A private 32-byte checkpoint key is required');
  check(count(maxPages,4096)>0,'A positive page budget is required');
  const scope=pin(input),secret=Buffer.from(key);
  const {query,status}=reader(scope,client);
  try {
    const cached=checkpoint===null?null:restore(checkpoint,secret,scope);
    await status();
    const observed=await observe(scope,query);
    const s=cached??initial(scope,observed);
    check(same(s.snapshot,observed),'Checkpoint observation changed');
    const read=async offset=>(await query('retirement_inventory',scope.creation,scope.revision,BigInt(offset),MAX.page))?.some;
    for (let i=0;i<maxPages && s.phase!=='done';++i) {
      switch (s.phase) {
        case 'inventory': page(s,await read(s.offset)); break;
        case 'obligations': obligations(s,await query('open_obligations',s.openCursor,MAX.page)); break;
        case 'returns': returns(s,await query('recovery_obligations',s.returnCursor)); break;
        default: throw new Error('Unknown stream phase');
      }
    }
    if (s.phase==='done') {
      const end=await read(s.offset);
      header(s,end);
      check(end.next===null && end.owners.length===0 && end.operations.length===0 &&
        end.positions.length===0,'Inventory grew past declared counts');
    }
    check(same(s.snapshot,await observe(scope,query)),'Observation changed during review');
    await status();
    const progress={phase:s.phase,pages:s.pages,consumed:s.offset,openRows:s.openRows,returnCursor:s.returnCursor};
    if (s.phase!=='done') return {state:'paused',canClear:false,progress,checkpoint:seal(s,secret)};
    const h=s.snapshot;
    return {state:'complete',canClear:false,scope,progress,owners:s.owners.size,operations:s.requests,
      positions:s.positions,orders:s.orders.size,inventory:h.inventory,protocol:h.protocol,
      receiver:Principal.fromUint8Array(h.receiver).toText(),fees:h.fees,...s.totals,...report(s),
      stagingBalances:'unobserved',ledgerSettlement:'unverified'};
  } finally {secret.fill(0);}
}
