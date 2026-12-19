// Stream the retained retirement tables in their physical order. Request IDs
// are strictly increasing per owner, with gaps allowed. Keep one last ID per
// owner. Both installed versions enumerate live positions by increasing ID.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';

export const MAX = Object.freeze({owners:4096, operations:1_075_536, positions:10_000, page:16});
export function check(value, code) {
  if (!value) throw new Error(code);
}
export function u64(n) {
  check(typeof n === 'bigint' && n >= 0n && n < 1n<<64n,'Invalid amount or ID');
  return n;
}
export function count(n, max) {
  check(Number.isSafeInteger(n) && n>=0 && n<=max,'Invalid count');
  return n;
}
export const pair = (r,name)=>[u64(r[name+'0']),u64(r[name+'1'])];
const zero = ()=>[0n,0n];
export function id(value) {
  check(value instanceof Uint8Array && value.length>0 && value.length<=29 &&
    !(value.length===1 && value[0]===4),'Invalid principal bytes');
  return Buffer.from(value.buffer,value.byteOffset,value.byteLength).toString('hex');
}
export const token = name=>id(Principal.fromText(name).toUint8Array());
const open = state=>state===1 || state===2 || state===7 || state===8;
function bucket(groups,asset,funding,state,n,gross) {
  const index=18*asset+(funding?0:9)+state;
  const g=groups[index]??={asset,funding,state,count:0,gross:0n};
  g.count+=n;
  g.gross+=gross;
}
export function buckets(items) {
  check(Array.isArray(items) && items.length<=16,'Invalid health totals');
  const result={};
  for (const {asset,funding,state,count:n,gross} of items) {
    check((asset===0||asset===1) && typeof funding==='boolean' && open(state) &&
      count(n,MAX.operations)>0 && u64(gross)>0n,'Invalid health total');
    bucket(result,asset,funding,state,n,gross);
  }
  check(Object.keys(result).length===items.length,'Repeated health bucket');
  return result;
}
export function initial(scope,snapshot) {
  return {scope,snapshot,owners:new Map(),positions:0,lastPosition:0n,orders:new Set(),returnCounts:[0,0],
    phase:'inventory',offset:0,requests:0,openCursor:0,openRows:0,returnCursor:0,
    bookHash:'',indexHash:'',pages:{inventory:0,obligations:0,returns:0},
    totals:{available:zero(),reserved:zero(),dust:zero(),netFunding:zero(),grossPaid:zero(),
      payoutDustHistory:zero(),releasedPayoutHistory:zero(),deniedFundingGross:zero(),owed:zero(),
      pending:0,pendingFunding:0,blockedOwners:0,settled:0,buckets:{},orderStates:{},
      returns:{open:0,foreign:0,pairedGross:zero(),disputed:0}}};
}

function owner(s,r) {
  const name=id(r.owner);
  check(!s.owners.has(name) && typeof r.can_exit==='boolean','Duplicate or malformed owner');
  const bytes=r.staging;
  check(bytes.length===32 && bytes[0]===r.owner.length,'Invalid staging');
  for(let i=1;i<32;i++) check(bytes[i]===(r.owner[i-1]??0),'Wrong staging');
  const held=pair(r,'reserved'), credit=pair(r,'available');
  const account={held,high:u64(r.high),last:0n,funding:count(r.pending_funding,65535)};
  s.owners.set(name,account);
  if (!r.can_exit) ++s.totals.blockedOwners;
  for (const i of [0,1]) {
    s.totals.available[i]+=credit[i];
    s.totals.reserved[i]+=held[i];
    if (credit[i]<=s.snapshot.fees[i]) s.totals.dust[i]+=credit[i];
  }
}

// open_obligations projects SENT as 3 when Takt is blocked and only exposes
// paid block IDs. Use exactly the common fields for an ordered cross-check.
function chain(previous,slot,r,projection) {
  const parts=[slot,id(r.owner),u64(r.id),r.decision];
  for (const l of [r.funding,r.output,r.refund]) {
    const state=projection && l.state===3?2:l.state;
    if (projection && state!==4) check(l.block===null,'Unexpected obligation block');
    parts.push(count(state,8),u64(l.gross),u64(l.fee),state===4?u64(l.block?.some):'-');
  }
  return createHash('sha256').update(previous).update('|').update(parts.join('/')).digest('hex');
}

function leg(s,a,l,funding) {
  const i=count(l.asset,1), state=count(l.state,8), gross=u64(l.gross), fee=u64(l.fee);
  if (state===4 || state===8) u64(l.block?.some);
  else check(l.block===null,'Unexpected receipt');
  if (state===0) {
    check(gross===0n && fee===0n,'Nonempty absent leg');
    return false;
  }
  check(state!==3 && gross>0n && (state===6?gross<=fee:gross>fee) &&
    (!funding || (state!==6 && state!==7)),'Invalid economic leg');
  const t=s.totals;
  if (open(state)) {
    bucket(t.buckets,i,funding,state,1,gross);
    if (funding) {
      check(--a.funding>=0,'Funding hold mismatch');
      ++t.pendingFunding;
    } else {
      a.held[i]-=gross;
      check(a.held[i]>=0n,'Reservation mismatch');
    }
    return true;
  }
  if (state===4) {
    if (funding) t.netFunding[i]+=gross-fee;
    else t.grossPaid[i]+=gross;
  } else if (state===5) {
    if (funding) t.deniedFundingGross[i]+=gross;
    else t.releasedPayoutHistory[i]+=gross;
  } else t.payoutDustHistory[i]+=gross;
  return false;
}

function request(s,r) {
  const a=s.owners.get(id(r.owner));
  check(a && u64(r.id)>a.last && r.id<=a.high,'Missing owner or non-increasing request');
  a.last=r.id;
  const route=count(r.route,6), decision=count(r.decision,7);
  const f=r.funding, output=r.output, refund=r.refund;
  const funded=route>=1 && route<=4;
  check((f.state!==0)===funded && output.asset===(route===6?0:route===5?f.asset:1-f.asset) &&
    refund.asset===(route===6?1:f.asset),'Wrong payment role or asset');
  if (funded) {
    if (f.state===4) check(route>=3?decision===5:decision===2||decision===3,'Bad funded outcome');
    else check(decision===(f.state===5?4:1),'Bad funding decision');
    if (f.state!==4 || route>=3) check(!output.state && !refund.state,'Premature payout');
    if (decision===3) check(!output.state && refund.gross===f.gross-f.fee,'Incomplete refund');
  } else if (route===0) check(decision===2 && !output.state && !refund.state,'Unexpected direct payout');
  else if (route===5) check(decision===6 && output.state && output.state!==6 && !refund.state,'Bad withdrawal');
  else check(decision===7,'Bad liquidity decision');
  const one=leg(s,a,f,true),two=leg(s,a,output,false),three=leg(s,a,refund,false);
  const pending=one||two||three;
  check(r.settled===!pending,'Settlement mismatch');
  ++s.requests;
  if (pending) {
    ++s.totals.pending;
    s.bookHash=chain(s.bookHash,s.requests,r,false);
  } else ++s.totals.settled;
}

function position(s,r) {
  check(s.owners.has(id(r.owner)) && u64(r.id)>s.lastPosition,'Unknown or duplicate position');
  check(r.liquidity.length===2 && (u64(r.liquidity[0])|u64(r.liquidity[1]))>0n,'Invalid liquidity');
  ++s.positions;
  s.lastPosition=r.id;
  if (u64(r.order)>0n) {
    check([1,2,5,6,7].includes(r.state) && !s.orders.has(r.order),'Invalid live order');
    s.orders.add(r.order);
    s.totals.orderStates[r.state]=(s.totals.orderStates[r.state]??0)+1;
  } else check(r.state===0,'Order without identity');
  s.totals.owed[0]+=u64(r.owed0);
  s.totals.owed[1]+=u64(r.owed1);
}

export function header(s,p) {
  const h=s.snapshot,b=s.scope;
  check(p && p.can_clear===false && p.creation===b.creation && p.revision===b.revision &&
    id(p.pool)===h.pool && id(p.registry)===h.registry && id(p.ledger0)===h.ledgers[0] &&
    id(p.ledger1)===h.ledgers[1] && p.owner_count===BigInt(h.owners) &&
    p.operation_count===BigInt(h.operations) && p.position_count===BigInt(h.positions) &&
    same(p.receiver,h.receiver) && same(pair(p,'inventory'),h.inventory) &&
    same(pair(p,'protocol'),h.protocol) && same(pair(p,'fee'),h.fees),'Inventory changed or unavailable');
}

export function page(s,p) {
  header(s,p);
  const h=s.snapshot,total=h.owners+h.operations+h.positions;
  const end=Math.min(s.offset+MAX.page,total);
  const remaining=stop=>Math.max(0,Math.min(end,stop)-s.offset);
  const owners=remaining(h.owners), rows=remaining(h.owners+h.operations)-owners;
  check(Array.isArray(p.owners) && Array.isArray(p.operations) && Array.isArray(p.positions) &&
    p.owners.length===owners && p.operations.length===rows && p.positions.length===end-s.offset-owners-rows &&
    (end===total?p.next===null:p.next?.some===BigInt(end)),'Truncated or displaced inventory');
  for (const r of p.owners) owner(s,r);
  for (const r of p.operations) request(s,r);
  for (const r of p.positions) position(s,r);
  s.offset=end;
  ++s.pages.inventory;
  if (end!==total) return;
  const t=s.totals;
  check(s.owners.size===h.owners && s.requests===h.operations && s.positions===h.positions &&
    t.pending===h.pending && same(t.buckets,h.buckets),'Inventory totals mismatch');
  for (const a of s.owners.values())
    check(a.last===a.high && !a.funding && !a.held[0] && !a.held[1],'Owner obligations mismatch');
  // Unseeded registered markets start at zero. Confirmed movements account
  // for every local atom. Actual ledger balances can differ on lost replies.
  for (const i of [0,1]) {
    check(t.owed[i]+h.protocol[i]<=h.inventory[i],'Unbacked inventory claims');
    check(t.netFunding[i]-t.grossPaid[i]===h.inventory[i]+t.available[i]+t.reserved[i],
      'Confirmed flows do not cover the book');
  }
  s.phase='obligations';
}

export function obligations(s,rows) {
  ++s.pages.obligations;
  check(Array.isArray(rows) && rows.length===Math.min(MAX.page,s.snapshot.pending-s.openRows),
    'Truncated obligations');
  for (const row of rows) {
    check(count(row.cursor,s.requests)>s.openCursor,'Repeated open cursor');
    s.openCursor=row.cursor;
    s.indexHash=chain(s.indexHash,row.cursor,row,true);
    ++s.openRows;
  }
  if (rows.length<MAX.page) {
    check(s.bookHash===s.indexHash,'Open obligations mismatch');
    s.phase='returns';
  }
}

export function returns(s,p) {
  const h=s.snapshot,at=s.returnCursor,end=Math.min(h.slots,at+32);
  check(p.version===s.scope.version && Array.isArray(p.open) && p.open.length<=end-at &&
    (end===h.slots?p.next===null:p.next?.some===end),'Invalid return journal page');
  const t=s.totals.returns;
  for (const r of p.open) {
    const asset=h.ledgers.indexOf(id(r.ledger)),status=r.status;
    id(r.owner);
    check(r.paired===(at>=128) && r.paired===(asset>=0) && status.code===0 && [1,2,5].includes(status.state) &&
      u64(status.id)>0n && u64(status.gross)>u64(status.fee) && status.block===null,'Invalid return');
    ++t.open;
    if (status.state===5) ++t.disputed;
    if (r.paired) {
      check(++s.returnCounts[asset]<=h.stagedUsed[asset],'Staged count mismatch');
      t.pairedGross[asset]+=status.gross;
    } else ++t.foreign;
  }
  check(t.foreign<=h.foreignUsed,'Foreign count mismatch');
  ++s.pages.returns;
  s.returnCursor=end;
  if (end===h.slots) s.phase='done';
}
