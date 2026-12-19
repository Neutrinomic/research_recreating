// Consume a physical stream in which one ordinary and two per-asset
// renewal sequences share IDs. Reuse the original accounting validator.
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import * as base from '../retirement-stream/book.mjs';
const {check,id,token,pair,count,u64}=base;
const GUARANTEED=8, PREFIX=32_768;
export const MAX=Object.freeze({...base.MAX,operations:1_206_608,shared:65_536,records:4_524_288n});
const open=state=>[1,2,7,8].includes(state);
const zero=()=>[0n,0n];

export function initial(scope,snapshot) {
  return {...base.initial(scope,snapshot),lanes:new Map(),focusKey:scope.focus?token(scope.focus):null,
    slip:null,openItems:[],overflow:false,requestHash:'',identityHash:'',
    renewal:{ordinary:0,protected:0,shared:0,paid:zero(),released:zero(),pending:zero(),count:[0,0]}};
}

// Validate original wire IDs independently of the physical cursor projection
// used below. Both ordered digests must match at the end of open_obligations.
function identity(previous,cursor,key,number) {
  return createHash('sha256').update([previous,cursor,key,u64(number)].join('/')).digest('hex');
}
function detail(s,r,cursor,name,role) {
  const x=r[role];
  return {owner:name,cursor,id:r.id,route:r.route,decision:r.decision,role,asset:x.asset,
    ledger:s.scope.ledgers[x.asset],state:x.state,gross:x.gross,fee:x.fee,block:x.block?.some??null};
}
function register(s,r) {
  const key=id(r.owner);
  check(!s.lanes.has(key),'Duplicate owner');
  const a={high:u64(r.high),last:0n,renewed:zero(),exits:[0,0],released:zero(),
    available:pair(r,'available'),reserved:pair(r,'reserved'),funding:r.pending_funding};
  s.lanes.set(key,a);
  if (key===s.focusKey) {
    const {network,pool,registry,creation,ledgers,revision,focus}=s.scope;
    s.slip={network,pool,registry,creation,ledgers,owner:focus,revision,fees:s.snapshot.fees,
      high:a.high,available:a.available,reserved:a.reserved,renewalHigh:a.renewed,
      ordinaryIdExhausted:a.high===((1n<<64n)-1n),held:!r.can_exit || !!a.funding,latest:[null,null],positions:0,orders:0};
  }
}
function ordinary(s,a,r,cursor) {
  check(u64(r.id)>a.last && r.id<=a.high,'Ordinary request out of order or above owner high');
  check(++s.renewal.ordinary<=s.snapshot.ordinaryLimit,'Ordinary limit exceeded');
  a.last=r.id;
  const i=count(r.output.asset,1);
  if (a.renewed[0] || a.renewed[1])
    check(r.route===5 && !a.renewed[i],'Unexpected ordinary activity after renewal');
  if (r.route!==5 || cursor<=PREFIX) return;
  // Continued ordinary and protected exits share the same DTO. Only the
  // canister can prove that the eight withdrawals spent protected attempts.
  a.exits[i]++;
  a.released[i]=r.output.state===5?r.output.gross:0n;
}
function renewal(s,a,r,cursor,key) {
  const x=r.output,i=count(x.asset,1),t=s.renewal;
  check(a.exits[i]>=GUARANTEED,'Missing earlier withdrawals on this ledger');
  check(u64(r.id)===a.renewed[i]+1n,'Nonconsecutive renewal on this ledger');
  check(r.position===0n && r.order===0n && [1,2,4,5,8].includes(x.state) &&
    u64(x.gross)>u64(x.fee) && r.decision===6,'Invalid renewal payment');
  check(!a.funding && a.released[i]===x.gross,'Renewal requires the entire previous release');
  a.released[i]=x.state===5?x.gross:0n;
  a.renewed[i]=r.id;
  if (r.id<=BigInt(GUARANTEED)) ++t.protected;
  else check(++t.shared<=MAX.shared,'Shared renewal limit exceeded');
  ++t.count[i];
  t[x.state===5?'released':x.state===4?'paid':'pending'][i]+=x.gross;
  if (key===s.focusKey) s.slip.latest[i]=detail(s,r,cursor,s.scope.focus,'output');
  // No later credit is possible on this side after terminal exhaustion.
  // Validate the final state once at the end, after all retries are known.
  a.held??=zero();
  a.held[i]=open(x.state)?x.gross:0n;
}
function pending(s,r,cursor,key) {
  s.requestHash=identity(s.requestHash,cursor,key,r.id);
  if (key===s.focusKey) s.slip.held=true;
  if (cursor<=s.scope.after) return;
  if (s.openItems.length===MAX.page) {s.overflow=true;return;}
  const name=Principal.fromUint8Array(r.owner).toText();
  const legs=['funding','output','refund'].filter(k=>open(r[k].state))
    .map(k=>detail(s,r,cursor,name,k));
  s.openItems.push({cursor,owner:name,id:r.id,route:r.route,legs});
}

export function page(s,p) {
  base.header(s,p);
  for (const section of [p.owners,p.operations,p.positions])
    check(Array.isArray(section) && section.length<=MAX.page,'Invalid inventory page');
  const incoming=new Map();
  for (const row of p.owners) {
    register(s,row);
    incoming.set(id(row.owner),{...row,high:0n});
  }
  // base.page has one increasing ID per owner. Use the one-based row cursor
  // as that private accounting key. No cursor ever replaces a public ID.
  // A renewal has the economic roles of a withdrawal, after stricter checks.
  const operations=p.operations.map((r,j)=>{
    const key=id(r.owner),a=s.lanes.get(key),cursor=s.requests+1+j;
    check(a,'Missing owner');
    if (r.route===7) renewal(s,a,r,cursor,key);
    else ordinary(s,a,r,cursor);
    if (!r.settled) pending(s,r,cursor,key);
    const projected=incoming.get(key)??s.owners.get(key);
    projected.high=BigInt(cursor);
    return {...r,route:r.route===7?5:r.route,id:projected.high};
  });
  for (const r of p.positions) {
    const key=id(r.owner),a=s.lanes.get(key);
    check(a && !a.renewed[0] && !a.renewed[1],'Live position on renewed owner or missing owner');
    if (key===s.focusKey) {
      ++s.slip.positions;
      if (r.order) ++s.slip.orders;
      s.slip.held=true;
    }
  }
  base.page(s,{...p,owners:[...incoming.values()],operations});
  if (s.phase!=='obligations') return;
  for (const a of s.lanes.values()) {
    check(a.last===a.high,'Ordinary owner high mismatch');
    for (const i of [0,1]) if (a.renewed[i])
      check(a.available[i]===a.released[i] && a.reserved[i]===a.held[i],'Renewal credit or hold mismatch');
  }
  const t=s.renewal;
  check(t.protected<=2*GUARANTEED*s.snapshot.owners &&
    t.protected+t.shared===t.count[0]+t.count[1] &&
    t.ordinary+t.protected+t.shared===s.requests,'Renewal count mismatch');
}
export function obligations(s,rows) {
  check(Array.isArray(rows) && rows.length<=MAX.page,'Invalid open page');
  const projected=rows.map(r=>{
    const cursor=count(r.cursor,s.requests);
    s.identityHash=identity(s.identityHash,cursor,id(r.owner),r.id);
    return {...r,id:BigInt(cursor)};
  });
  base.obligations(s,projected);
  if (s.phase==='returns') check(s.requestHash===s.identityHash,'Open request identity mismatch');
}
export function report(s) {
  const next=s.overflow?s.openItems.at(-1).cursor:null;
  return {renewal:s.renewal,obligations:{rows:s.openItems,next},ownerSlip:s.slip};
}
