// Additive recovery for one outstanding owner + ledger + renewal number.
// The original journal is authoritative. A temporary session reuses the
// existing wallet's exact encoding, approval, capacity and receipt checks.
import {renewalWallet} from '../renewals/client.mjs';
import {ownerJournal} from '../renewals/journal.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';

const check=(x,msg)=>{if(!x) throw Error(msg);};
const final=s=>['paid','released','declined'].includes(s);
const freeze=x=>{
  if(x && typeof x==='object') {
    for(const child of Object.values(x)) freeze(child);
    Object.freeze(x);
  }
  return x;
};

export function sameNumber(options,ledger) {
  const {path,actor}=options;
  const input=typeof ledger==='string'?ledger:ledger.toText();
  const base=renewalWallet({...options,create:false});
  let first;
  try {first=base.history().last.find(x=>x?.plan.ledger===input)?.plan;}
  finally {base.close();}
  check(first,'No saved renewal for this ledger');
  const {scope,asset,id}=first;
  const log=ownerJournal(path,scope,false);
  let current,generation=0;

  function group() {
    const {events,last,version}=log.read(),entry=last[asset];
    check(same(entry.plan,first),'A later wallet decision exists');
    const versions=[first],excluded=[];
    let selected=null;
    for(const event of events.slice(first.version+1)) {
      if(event.asset!==asset || event.id!==id) continue;
      if(event.kind==='result') {
        if(event.state==='conflict') excluded.push(versions.at(-1).argumentHex);
        else if(event.state!=='declined') {
          const key=event.matchedArgumentHex??first.argumentHex;
          check(!selected || selected===key,'Inconsistent local winner');
          selected=key;
        }
      }
      if(event.kind==='reply' && event.purpose==='same-number' && event.outcome.state==='declined')
        excluded.push(versions.at(-1).argumentHex);
      if(event.kind==='action' &&
          event.purpose==='same-number' && event.plan.method==='renew_withdrawal') {
        const p=event.plan;
        check(same(p.scope,scope) && p.ledger===input && p.id===id &&
          p.asset===asset && p.expires>versions.at(-1).expires,'Invalid renewal group');
        versions.push(p);
      }
    }
    return {entry,version,versions,selected,excluded};
  }

  function session() {
    const dir=mkdtempSync(join(dirname(path),'.review-'));
    const control={};
    const proxy={
      get network(){return actor.network;},get wire(){return actor.wire;},
      get principal(){return actor.principal;},get canisterId(){return actor.canisterId;},
      query:(...args)=>actor.query(...args),icrc21:arg=>actor.icrc21(arg),
      sign:(method,bytes)=>control.send(method,bytes),
    };
    try {
      const w=renewalWallet({...options,path:join(dir,'session.sqlite'),create:true,actor:proxy});
      let closed=false;
      return {w,control,close(){
        if(closed)return;
        closed=true;
        w.close();
        rmSync(dir,{recursive:true});
      }};
    } catch(e) {rmSync(dir,{recursive:true});throw e;}
  }

  function match(g,row) {
    if(row.state==='missing') return null;
    const winner=g.versions.find(p=>p.expires===row.expires&&p.gross===row.gross&&
      p.fee===row.fee&&p.ledger===row.ledger&&p.id===row.id&&same(p.scope,row.scope));
    check(winner,'No signed version matches this receipt');
    check(!g.excluded.includes(winner.argumentHex) &&
      (!g.selected || g.selected===winner.argumentHex),'Receipt contradicts a confirmed version');
    return winner;
  }

  async function inspect() {
    const g=group(),s=session();
    try {
      const row=await s.w.inspect(input,id);
      const winner=match(g,row);
      if(final(g.entry.state)) {
        check(row.state===g.entry.state && row.block===g.entry.block,'Final receipt changed');
      } else if(winner && row.state!==g.entry.state) {
        log.append(g.version,{kind:'result',asset,id,state:row.state,block:row.block,
          matchedExpiry:winner.expires,matchedArgumentHex:winner.argumentHex});
      }
      return freeze({...row,winner,versions:g.versions.length});
    } finally {s.close();}
  }

  function invalidate() {
    generation++;
    current?.s.close();
    current=undefined;
  }
  async function missing(s,g) {
    check(g.entry.state==='intent','Inspect the existing renewal first');
    const row=await s.w.inspect(input,id);
    check(row.state==='missing','Original renewal exists. Inspect it.');
    const capacity=await s.w.preflight(input);
    check(capacity.id===id && same(capacity.scope,scope),'Original renewal number advanced');
    check(capacity.observed>=g.versions.at(-1).expires,'Wait for every previous approval to expire');
    return capacity;
  }
  async function prepare(expires,action,block) {
    invalidate();
    const epoch=generation,g=group(),s=session();
    try {
      let raw;
      if(action) {
        const row=await s.w.inspect(input,id);
        check(match(g,row),'Missing receipt');
        raw=await s.w.reviewRecovery(input,id,action,block);
        check(match(g,raw),'Changed receipt');
      } else {
        const p=await missing(s,g);
        check(['ready','refresh_fee'].includes(p.reason),p.guidance);
        raw=await s.w.review(input,expires);
        check(raw.reason===p.reason && raw.observed>=p.observed,'Recheck capacity and fees');
      }
      check(epoch===generation && group().version===g.version && raw.id===id &&
        raw.ledger===input && raw.asset===asset && same(raw.scope,scope),'Review changed');
      const plan=freeze({prior:g.versions,proposed:raw,
        warning:action?'Act on the existing matching receipt only.':
          raw.method==='renew_withdrawal'?
          'The earlier submission is unresolved. This authorizes a withdrawal with fresh terms using the same number. Only one version can win.':
          'Refresh the selected fee only. Earlier withdrawals remain unresolved.'});
      current={plan,raw,s,g,action};
      return plan;
    } catch(e) {s.close();throw e;}
  }
  async function sign(plan,approve) {
    check(plan && current?.plan===plan,'Review required');
    const {raw,s,g,action}=current;
    current=undefined;
    const epoch=++generation;
    let version;
    try {
      s.control.send=(method,bytes)=>{
        check(epoch===generation && method===raw.method &&
          Buffer.from(bytes).toString('hex')===raw.argumentHex,'Wallet changed');
        version=log.append(g.version,{kind:'action',purpose:'same-number',asset,id,plan:raw}).version;
        return actor.sign(method,bytes);
      };
      const result=await s.w.sign(raw,async()=>{
        const shown=structuredClone(plan);
        if(await approve(shown)!==true) return false;
        check(same(shown,plan) && epoch===generation,'Approval changed');
        if(!action) await missing(s,g);
        check(group().version===g.version,'Another wallet decision exists');
        return true;
      });
      if(!result) return null;
      if(version!==undefined) {
        const conflict=['admitted','conflict'].includes(result.state);
        log.append(version,conflict?
          {kind:'result',asset,id,state:result.state,reason:result.reason,matchedArgumentHex:raw.argumentHex}:
          {kind:'reply',purpose:'same-number',asset,id,method:raw.method,outcome:result});
      }
      // A decline of this version cannot absolve an earlier uncertainty.
      return freeze({...result,next:'inspect',originalUnresolved:true});
    } finally {s.close();}
  }
  return {inspect,review:expires=>prepare(expires),
    reviewRecovery:(action,block)=>prepare(undefined,action,block),
    consent(plan) {
      check(plan && current?.plan===plan,'Review required');
      return current.s.w.consent(current.raw);
    },
    sign,invalidate,history:()=>freeze(group()),close(){invalidate();log.close();}};
}
