// J20 controller client. Only the three explicitly selected replicated
// methods can be sent. The public catalog and Reactor are independent.
import {Principal} from '@icp-sdk/core/principal';
import {openJournal} from './journal.mjs';

const MAX=1_206_608, PAGE=100, MAX64=(1n<<64n)-1n;
const READ='read_transactions', INDEX='prepare_transaction_index', ACK='delete_synced_data';
const some=n=>({some:n});
const check=(ok,message)=>{if(!ok) throw Error(message)};
const u64=n=>typeof n==='bigint' && n>=0n && n<=MAX64;
const count=(n,max=MAX)=>Number.isInteger(n) && n>=0 && n<=max;
const digest=h=>typeof h==='string' && /^[a-f0-9]{64}$/.test(h);
function principal(x) {
  const p=typeof x==='string'?Principal.fromText(x)
    :Principal.fromUint8Array(Uint8Array.from(x?.toUint8Array?.()??x));
  check(p.toUint8Array().length>0 && !p.isAnonymous(),'Missing authenticated principal');
  return p.toText();
}

function bind(identity) {
  const {network,creation,wasm}=identity;
  check(digest(network) && digest(wasm) && u64(creation) && Array.isArray(identity.ledgers)
    && identity.ledgers.length===2,'Invalid archive scope');
  const [pool,controller,ledger0,ledger1]=[identity.pool,identity.controller,...identity.ledgers].map(principal);
  check(new Set([pool,ledger0,ledger1]).size===3,'Repeated pool or ledger identity');
  return {network,pool,controller,creation:String(creation),ledger0,ledger1};
}

function state(s,scope) {
  check(principal(s.pool)===scope.pool && u64(s.creation) && String(s.creation)===scope.creation &&
    principal(s.ledger0)===scope.ledger0 && principal(s.ledger1)===scope.ledger1,'Unexpected transaction source');
  const {legacy_end,legacy_total,scanned,visible,completed,acknowledged,pending,paused}=s;
  check([legacy_end,legacy_total,scanned,visible,completed,acknowledged,pending].every(n=>count(n)) &&
    legacy_total<=legacy_end && scanned<=legacy_end && visible<=completed && completed>=legacy_total &&
    acknowledged<=visible && acknowledged+pending===completed && typeof paused==='boolean' &&
    (scanned===legacy_end?visible===completed:visible<=Math.min(scanned,legacy_total)),
    'Inconsistent transaction counters');
  return {visible,completed,pending,acknowledged,paused,unscanned:legacy_end-scanned};
}

function validateLeg(p,index,r,transaction) {
  const side=r.zero_for_one?0:1;
  const asset=r.route===6 && index>0?index-1:index===1 && ![5,7].includes(r.route)?1-side:side;
  check([0,4,5,6].includes(p.state) && [p.gross,p.fee,p.net,p.kept,p.sent_at].every(u64) &&
    count(p.fee_refusals,4) && p.asset===asset &&
    (p.state===0?p.gross===0n && p.fee===0n:p.gross>0n && p.fee===(asset?r.fee1:r.fee0)),
    'Unresolved or malformed payment leg');
  if(p.state===4) {
    check(u64(p.block?.some) && p.gross>p.fee && p.net===p.gross-p.fee && p.kept===0n,
      'Malformed paid transfer');
    const memo=Buffer.alloc(24);
    memo.write('rsxswap1');
    memo.writeBigUInt64BE(r.id,8);
    memo.writeUInt16BE((transaction-1)&65535,16);
    memo[18]=index;
    memo[19]=r.route;
    memo[20]=p.fee_refusals;
    memo.writeUInt16BE((transaction-1)>>>16,21);
    check(memo.equals(Buffer.from(p.memo)),'Mismatched payment identity');
  } else {
    check(p.block===null && p.memo.length===0 && p.net===0n &&
      p.kept===(index>0 && [5,6].includes(p.state)?p.gross:0n),'Malformed nonpayment');
    if(p.state===6) check(index>0 && p.gross<=p.fee,'Malformed retained dust');
  }
}

// Wire checks layout and bounds. Independently validate finality, account
// identity, payment attribution and the major amount conservation rules.
function validate(row,sequence) {
  const {record:r,transaction}=row;
  check(row.sequence===sequence && count(sequence) && sequence>0 && count(transaction) && transaction>0,
    'Wrong settlement sequence or transaction ID');
  principal(r.owner);
  check([r.id,r.requested,r.minimum,r.used,r.gross,r.fee,r.residual,r.fee0,r.fee1,r.created,r.expires].every(u64)
    && r.id!==0n && typeof r.zero_for_one==='boolean' && count(r.route,7) &&
    [0,32].includes(r.subaccount.length),'Invalid transaction amounts');
  const {funding,output,refund,decision,route}=r;
  [funding,output,refund].forEach((p,i)=>validateLeg(p,i,r,transaction));
  const funded=route>=1 && route<=4;
  check(funded?funding.state===(decision===4?5:4):funding.state===0,'Invalid funding leg');
  if(funded) check(funding.gross===r.requested+(route===3?0n:funding.fee),'Invalid funding amount');
  check((route===6)===(r.liquidity!==null),'Mismatched liquidity detail');
  if(decision===2 || decision===3) {
    check(route<=2 && r.residual+r.used===r.requested,'Invalid effective input');
    if(decision===2) check(r.used>0n && r.used>=r.fee && r.gross>0n && r.gross>=r.minimum &&
      (r.partial || !r.residual),'Invalid fill');
    else check(funded && r.used===0n && r.gross===0n,'Invalid refund');
    check(output.gross===(funded?r.gross:0n) && refund.gross===(funded?r.residual:0n),'Invalid swap legs');
  } else if(decision===4 || decision===5) {
    check(funded && (decision===4 || route>=3) && output.state===0 && refund.state===0,'Invalid deposit');
  } else if(decision===6) {
    check([5,7].includes(route) && output.gross===r.requested && output.gross>0n &&
      refund.state===0,'Invalid withdrawal');
  } else {
    const lp=r.liquidity?.some;
    check(decision===7 && route===6 && count(lp?.op,9) && lp.op>0 && lp.automatic===(lp.op===9),
      'Invalid liquidity decision');
  }
  return row;
}

export function transactionReceiver({path,create=false,key,identity,actor,timeoutMs=30_000}) {
  const scope=bind(identity),wasm=identity.wasm,wire=actor.wire,update=actor.update;
  const pool=Principal.fromText(scope.pool).toUint8Array(),creation=BigInt(scope.creation);
  check(count(timeoutMs,300_000) && timeoutMs>0,'Invalid consumer timeout');
  let closed=false;
  function bound() {
    check(!closed && actor.network===scope.network && actor.wasm===wasm && actor.wire===wire &&
      actor.update===update && typeof update==='function' &&
      principal(actor.principal)===scope.controller && principal(actor.canisterId)===scope.pool,
      'Receiver closed or trusted client changed');
  }
  bound();
  for(const name of [READ,INDEX,ACK]) check(wire[name]?.mode==='update' && wire[name].methodName===name,
    'Matching replicated transaction methods required');
  const db=openJournal({path,create,key,scope});
  function close(){if(!closed){closed=true;db.close();}}
  function status(){bound();return db.status();}
  const receipt=rows=>wire[ACK].encodeRequest([pool,creation,rows]);
  function decode(item) {
    check(item,'Missing saved record');
    const [p,c,rows]=wire[ACK].decodeRequest(item.bytes);
    check(principal(p)===scope.pool && c===creation && rows.length===1 && rows[0].transaction===item.tx &&
      item.bytes.equals(receipt(rows)),'Corrupt saved receipt');
    return validate(rows[0],item.sequence);
  }
  function lookup(transaction) {
    bound();
    check(count(transaction) && transaction>0,'Invalid transaction ID');
    const item=db.byTransaction(transaction);
    return item?decode(item):null;
  }
  function page(after=0,limit=PAGE) {
    const {saved}=status();
    check(count(after,saved) && count(limit,PAGE),'Invalid archive page');
    const rows=[];
    for(let i=after+1;i<=Math.min(saved,after+limit);i++) rows.push(decode(db.bySequence(i)));
    return rows;
  }
  async function send(method,bytes) {
    bound();
    let timer;
    try {
      const expiration=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Transaction receiver timed out. Read the retained page again.')),timeoutMs);
      });
      const reply=await Promise.race([actor.update(method,bytes),expiration]);
      bound();
      return wire[method].decodeResponse(reply);
    } finally {clearTimeout(timer);}
  }
  async function read(after,limit) {
    const response=await send(READ,wire[READ].encodeRequest([some(after),some(limit)]));
    const s=state(response.state,scope);
    const rows=response.rows;
    check(after<=s.visible && rows.length===Math.min(limit,s.visible-after),'Missing or truncated retained page');
    rows.forEach((row,i)=>validate(row,after+1+i));
    return {s,rows};
  }
  async function prepare(limit=PAGE) {
    check(count(limit,PAGE) && limit>0,'Choose 1 to 100 physical slots');
    const {s}=await read(0,0);
    if(!s.unscanned || s.paused) return s;
    return state(await send(INDEX,wire[INDEX].encodeRequest([limit])),scope);
  }

  async function sync(limit=PAGE) {
    check(count(limit,PAGE) && limit>0,'Choose 1 to 100 transactions');
    const base=status(),after=base.confirmed;
    const overlap=after>0?1:0;
    // A retry always checks its entire unconfirmed page. For subsequent
    // pages reserve one slot to authenticate the last confirmed boundary.
    const width=base.saved-after || Math.min(limit,PAGE-overlap);
    const {s,rows}=await read(after-overlap,width+overlap);
    bound();
    if(overlap) {
      const last=db.bySequence(after);
      check(last && last.bytes.equals(receipt([rows.shift()])),'Retained source boundary changed');
    }
    // Preflight the complete Wire budget before fixing a retry width.
    // If encoding fails, a smaller fresh page can still be requested.
    const expected=rows.length?Buffer.from(receipt(rows)):null;
    const items=rows.map(row=>({sequence:row.sequence,tx:row.transaction,bytes:Buffer.from(receipt([row]))}));
    const saved=db.store(base,items);
    if(!items.length || s.paused)
      return {...saved,source:s,outcome:s.paused?'paused':s.unscanned?'prepare':'caught_up'};
    // Read through the committed store, even on a retry. There is no API
    // for the caller to choose an acknowledgment or inject a row.
    const stored=page(after,items.length);
    check(stored.length===items.length,'Incomplete durable page');
    const durable=receipt(stored);
    check(expected.equals(durable),'Changed durable page');
    const result=await send(ACK,durable);
    bound();
    if(result!==true) return {...status(),source:s,outcome:'unconfirmed'};
    return {...db.confirm(saved),source:s,outcome:'confirmed'};
  }
  return Object.freeze({sync,prepare,status,lookup,page,close});
}
