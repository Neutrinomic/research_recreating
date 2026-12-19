// Read-only governance client. The caller supplies an authenticated, pinned
// registry transport. Hash links check continuity, not payment or certification.
const CAP = 131072;
const STATES = [null,'pending','done','refused','ready','held','spent','returned','exists'];
const TRANSFERS = new Set(['stage','pull','withdraw','exit','treasury']);
const RIGHTS = new Set(['issue','return','create']);
const ADMIN = new Set([
  'configure','policy','token','fee','staff','approve_hash','queue','remove','retire',
  'retired_reply','batch_start','batch_send','batch_observed','batch_skip','batch_reply',
  'provision','provisioned','pool_upgrade',
]);

const messages = {
  unauthorized:'Select the governance principal configured on this registry.',
  changed:'The active signer changed. Switch back to governance and restart the review.',
  stale:'The registry changed. Restart the review from the first page.',
  unavailable:'Could not verify the history. Check the registry and reload before drawing conclusions.',
  invalid:'Check the registry and ledger IDs, history size (0–131072) and page size (1–8).',
  cancelled:'Review stopped. No partial history is shown.',
};
const fail = status => ({status,message:messages[status]});

function check(ok) {
  if (!ok) throw new Error('inconsistent manager log');
}
function bytes(x) {
  check(x instanceof Uint8Array);
  return new Uint8Array(x);
}
function id(x) {
  const b=bytes(x);
  check(b.length>0 && b.length<=29 && !(b.length===1 && b[0]===4));
  return b;
}
function hash(x) {
  check(Array.isArray(x) && x.length===32);
  for (const n of x) check(Number.isInteger(n) && n>=0 && n<=255);
  return new Uint8Array(x);
}
function equal(a,b) {
  return a===b || (a instanceof Uint8Array && b instanceof Uint8Array &&
    a.length===b.length && a.every((v,i)=>v===b[i]));
}
function u64(n) {
  check(typeof n==='bigint' && n>=0n && n<(1n<<64n));
  return n;
}
function positive(n) {
  check(u64(n)>0n);
  return n;
}
function option(v,parse) {
  if (v===null) return null;
  check(Object.hasOwn(v,'some') && Object.keys(v).length===1);
  return parse(v.some);
}
const FIELDS = {
  owner:id,request:positive,ticket:positive,link:positive,amount:positive,fee:u64,
  ledger0:id,ledger1:id,tier:n=>{check([500,3000,10000].includes(n));return n;},
  pool:id,creation:positive,recipient:id,
};

function explain(e) {
  if (e.phase==='administrative') return 'Registry action recorded. No payment information in this event.';
  if (e.phase==='refused') return 'Registry recorded a refusal. Check the original request before acting.';
  if (e.phase==='confirmed') return e.tag==='create'
    ? 'Pool activation confirmed. No ledger transfer.'
    : 'Registry recorded ledger block '+e.ledgerBlock+'. Verify the original receipt before acting.';
  if (e.tag==='issue') return 'Passcode issued at the original price. Current status is '+e.state+'.';
  if (e.tag==='return') return 'Passcode returned to the creator’s registry balance.';
  if (e.state==='exists') return 'Pool already existed. Check the linked passcode before using it.';
  if (e.state==='pending') return 'Outcome unknown. Check the original receipt. Do not resubmit.';
  return 'Request recorded. Its later outcome appears as a separate event.';
}

function describe(row,governance) {
  const {tag}=row;
  const event={tag,index:u64(row.index),committedAtNs:u64(row.committed_at_ns)};
  for (const [k,parse] of Object.entries(FIELDS)) event[k]=option(row[k],parse);
  const state=option(row.state_at_revision,n=>{
    check(Number.isInteger(n) && n>=1 && n<STATES.length);
    return STATES[n];
  });
  const reply=option(row.reply,v=>{check(typeof v==='boolean'); return v;});
  const ledgerBlock=option(row.ledger_block,u64);
  const money=TRANSFERS.has(tag), right=RIGHTS.has(tag);
  const needed = new Set();
  if (money || right) {
    for (const k of ['owner','request','amount']) needed.add(k);
    if (tag!=='treasury') needed.add('ticket');
    if (money) needed.add('fee');
    if (tag==='treasury') {
      needed.add('recipient');
      check(equal(event.owner,governance));
    }
    if (right) {
      for (const k of ['ledger0','ledger1','tier']) needed.add(k);
      check(!equal(event.ledger0,event.ledger1));
      if (tag!=='issue') {
        needed.add('link');
        check(event.link<event.ticket);
      }
      if (tag==='create') {
        needed.add('creation');
        needed.add('pool');
      }
    }
  } else check(ADMIN.has(tag));
  for (const k of Object.keys(FIELDS)) check((event[k]!==null)===needed.has(k));
  if (money && tag!=='pull') check(event.amount>event.fee);
  if (tag==='issue') check(['ready','held','spent','returned'].includes(state));
  else if (tag==='return') check(state==='done');
  else if (money || tag==='create') {
    check(['pending','done','refused'].includes(state) || (tag==='create' && state==='exists'));
  } else check(state===null);
  if (reply!==null) {
    check((money || tag==='create') && state===(reply?'done':'refused'));
  }
  check((ledgerBlock!==null)===(money && reply===true));
  const phase=state===null?'administrative':reply===null?'admission':reply?'confirmed':'refused';
  Object.assign(event,{phase,state,ledgerBlock});
  event.message=explain(event);
  return event;
}

// A suffix can start with replies to admissions that are outside the window.
// Never treat those as new requests. When both events are visible, their
// immutable details and their state at this revision must agree exactly.
function correlate(event,seen,full) {
  if (event.phase==='administrative') return;
  const lane=event.tag==='exit'?'exit':event.tag==='treasury'?'treasury':'wallet';
  const key=lane+'/'+(event.ticket??event.request);
  if (event.link!==null) {
    const issue=seen.get('wallet/'+event.link);
    // A linked issue can precede the selected suffix.
    if (full || issue) {
      check(issue?.tag==='issue');
      for (const k of ['owner','amount','ledger0','ledger1','tier']) check(equal(event[k],issue[k]));
      if (event.tag==='return') check(issue.state==='returned');
      if (event.state==='pending') check(issue.state==='held');
      if (event.tag==='create' && event.state==='done') check(issue.state==='spent');
    }
  }
  const old=seen.get(key);
  if (old) {
    check(old.phase==='admission' && event.phase!=='admission' &&
      old.tag===event.tag && old.state===event.state);
    for (const k of Object.keys(FIELDS)) check(equal(old[k],event[k]));
  } else if (full) check(event.phase==='admission');
  seen.set(key,event);
}

export async function reviewLog(options={}) {
  const {call,signer,count=null,limit=8,signal}=options??{};
  let registry,ledger,governance;
  try {
    registry=id(options.registry);
    ledger=id(options.ledger);
    governance=id(options.governance);
    check(typeof signer==='function' && typeof call==='function');
    check(count===null || (Number.isInteger(count) && count>=0 && count<=CAP));
    check(Number.isInteger(limit) && limit>0 && limit<=8);
  } catch { return fail('invalid'); }
  const entries=[], seen=new Map();
  let revision,tip,window,previous,cursor=null;
  try {
    const active=async()=>{
      if (signal?.aborted) return 'cancelled';
      const caller=await signer();
      if (signal?.aborted) return 'cancelled';
      return equal(caller,governance)?null:'changed';
    };
    do {
      const before=await active();
      if (before) return fail(before);
      const response=await call('manager_log',count===null?null:{some:count},cursor,limit);
      const after=await active();
      if (after) return fail(after);
      check(Object.keys(response).length===1);
      if (Object.hasOwn(response,'err')) {
        switch (response.err.tag) {
          case 'Stale': return fail('stale');
          case 'Unauthorized': return fail('unauthorized');
          case 'InvalidPage': return fail('invalid');
          default: return fail('unavailable');
        }
      }
      const page=response.ok;
      check(equal(page.registry,registry) && equal(page.ledger,ledger));
      if (cursor===null) {
        revision=u64(page.revision);
        check(revision<=BigInt(CAP));
        tip=option(page.tip,hash);
        check((revision===0n)===(tip===null));
        window=Math.min(count??5000,Number(revision));
      }
      check(page.window===window && page.revision===revision && equal(option(page.tip,hash),tip));
      check(Array.isArray(page.entries) && page.entries.length===Math.min(limit,window-entries.length));
      for (const row of page.entries) {
        check(row.index===revision-BigInt(window-entries.length));
        const parent=option(row.parent,hash);
        check((row.index===0n)===(parent===null));
        if (previous) check(equal(parent,previous));
        previous=hash(row.hash);
        const event=describe(row,governance);
        correlate(event,seen,revision===BigInt(window));
        entries.push(event);
      }
      if (entries.length===window) {
        check(page.next===null && (!entries.length || equal(tip,previous)));
        cursor=null;
      } else {
        const c=option(page.next,x=>x);
        check(c && equal(c.registry,registry) && c.revision===revision && c.window===window &&
          c.offset===entries.length && equal(hash(c.tip),tip) && equal(hash(c.previous),previous));
        cursor={some:{registry:bytes(registry),revision,window,offset:entries.length,
          tip:[...tip],previous:[...previous]}};
      }
    } while (cursor);
    for (const e of seen.values()) {
      if (TRANSFERS.has(e.tag) || e.tag==='create') {
        check((e.state==='pending'||e.state==='exists')===(e.phase==='admission'));
      }
    }
    return {status:'ready',registry,ledger,revision,tip,window,complete:BigInt(window)===revision,entries};
  } catch {
    return fail(signal?.aborted?'cancelled':'unavailable');
  }
}
