// Headless operator client. The host supplies authenticated, pinned Wire
// transports. Every method here is a replicated installer update.
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';

const READ='read_installer_roster', HISTORY='read_installer_rotation', SET='set_installer_admins';
const VERSION='rangeswap-installer-roster-v1', MAX=16, PART=524288, LIMIT=65536;
const refusals=new Map([[1,'invalid'],[2,'stale'],[3,'policy'],[6,'full'],[7,'paused']]);
const encoded=x=>JSON.stringify(x);
const same=(a,b)=>encoded(a)===encoded(b);
const nowValid=n=>Number.isSafeInteger(n) && n>0 && n<=8640000000000000;
const uint=(n,max)=>Number.isInteger(n) && n>=0 && n<=max;
const sha=s=>createHash('sha256').update(s).digest('hex');
class Stop extends Error {}
function check(ok,message) {if(!ok) throw new Stop(message);}
function digest(value) {
  check(typeof value==='string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value),'digest');
  return value;
}
function name(value) {
  const p=typeof value==='string' ? Principal.fromText(value) :
    Principal.fromUint8Array(value instanceof Uint8Array?value:value.toUint8Array());
  const text=p.toText();
  check(p.toUint8Array().length<=29 && !['aaaaa-aa','2vxsx-fae'].includes(text) &&
    (typeof value!=='string' || value===text),'principal');
  return text;
}
const bytes=p=>Principal.fromText(p).toUint8Array();
const unique=xs=>new Set(xs).size===xs.length;
function u64(n) {
  check(typeof n==='bigint' && n>=0n && n<(1n<<64n),'counter');
  return String(n);
}
function deadline(s) {
  check(nowValid(s.createdAt) && nowValid(s.expiresAt) && s.createdAt<s.expiresAt,'deadline');
  return {createdAt:s.createdAt,expiresAt:s.expiresAt};
}
function pair(uploaders,protectedIds) {
  check(Array.isArray(uploaders) && uploaders.length===2,'pair');
  const ids=[name(uploaders[0]),name(uploaders[1])];
  check(unique(ids) && ids.every(id=>!protectedIds.has(id)),'authority');
  return ids;
}

function manifest(m,high,version) {
  if(m===null) return null;
  const {session,uploader,size,received,hash,sealed}=m.some;
  check((hash instanceof Uint8Array || Array.isArray(hash)) && hash.length===32 &&
    Array.from(hash).every(i=>uint(i,255)) && session===high && high>version && version<16n &&
    uint(size,8*PART) && size>=8 && uint(received,size) && received>=8 &&
    (received===size || received%PART===0) && typeof sealed==='boolean' && (!sealed || received===size),
    'manifest');
  return {session:u64(session),uploader:name(uploader),size,received,
    hash:digest(Buffer.from(hash).toString('hex')),sealed};
}

function parseRoster(row,pin,registry,protectedIds) {
  check(row?.some,'installer');
  const r=row.some;
  check(name(r.service)===pin.service && name(r.approver)===pin.approver && name(r.registry)===registry,
    'authority');
  check(r.limit===LIMIT && uint(r.revision,LIMIT) && typeof r.paused==='boolean' &&
    typeof r.blocked==='boolean' && r.version<=16n && r.version<=r.high,'roster');
  const high=u64(r.high),version=u64(r.version),staged=manifest(r.staged,r.high,r.version);
  const uploaders=pair([r.first,r.second],protectedIds);
  check(r.blocked===(staged!==null && !uploaders.includes(staged.uploader)) &&
    (!staged || !protectedIds.has(staged.uploader)),'staging owner');
  return {revision:r.revision,uploaders,high,version,staged,blocked:r.blocked,paused:r.paused};
}

function change(item,registry) {
  const {prior:p,next}=item, m=p.staged;
  return {service:bytes(item.service),registry:bytes(registry),approver:bytes(item.approver),
    revision:p.revision,first:bytes(p.uploaders[0]),second:bytes(p.uploaders[1]),
    high:BigInt(p.high),version:BigInt(p.version),
    staged:m===null?null:{some:{...m,session:BigInt(m.session),uploader:bytes(m.uploader),
      hash:Uint8Array.from(Buffer.from(m.hash,'hex'))}},
    next_first:bytes(next[0]),next_second:bytes(next[1])};
}

function task(pin,prior,next,protectedIds) {
  check(!prior.paused,'paused');
  check(prior.revision<LIMIT,'full');
  const proposed=pair(next,protectedIds);
  check(proposed.some(id=>!prior.uploaders.includes(id)),'unchanged');
  const owner=prior.staged?.uploader;
  check(!prior.blocked || !proposed.includes(owner),'clear abandoned session first');
  const staging=!owner?'empty':proposed.includes(owner)?'retained':'approver must clear';
  return {...pin,prior,next:proposed,staging};
}

// Pin object and function identities too. The authenticated host remains
// responsible for verifying code, endpoint, caller and reply provenance.
function endpoint(actor,pin,network,registry,signer) {
  const {wire,update}=actor, methods=[READ,HISTORY,SET].map(id=>{
    const method=wire[id];
    check(method?.methodName===id && method.mode==='update' &&
      typeof method.encodeRequest==='function' && typeof method.decodeResponse==='function','Wire method');
    return [id,method,method.encodeRequest,method.decodeResponse];
  });
  const bound=()=>{
    check(actor.network===network && actor.wasm===pin.wasm && actor.role===2 &&
      name(actor.registry)===registry && name(actor.approver)===pin.approver &&
      name(actor.canisterId)===pin.service && name(actor.principal)===signer &&
      actor.wire===wire && actor.update===update && typeof update==='function' &&
      methods.every(([id,m,encode,decode])=>wire[id]===m && m.mode==='update' && m.methodName===id &&
        m.encodeRequest===encode && m.decodeResponse===decode),'binding');
  };
  return {pin,actor,wire,bound};
}

export function installerBatch({network,registry,signer,targets,clock=Date.now,timeoutMs=30000}) {
  network=digest(network);
  registry=name(registry);
  signer=name(signer);
  check(Array.isArray(targets) && targets.length>0 && targets.length<=MAX,'batch size');
  check(typeof clock==='function' && uint(timeoutMs,300000) && timeoutMs>0,'runtime');
  const endpoints=Array.from(targets,t=>{
    check(t.role===2,'installer role');
    const pin={service:name(t.service),role:2,wasm:digest(t.wasm),approver:name(t.approver)};
    return endpoint(t.actor,pin,network,registry,signer);
  });
  const approvers=new Set(endpoints.map(e=>e.pin.approver));
  const authorities=[registry,signer,...approvers,...endpoints.map(e=>e.pin.service)];
  check(unique(authorities),'repeated service or overlapping authority');
  const protectedIds=new Set(authorities);
  const bound=()=>endpoints.forEach(e=>e.bound());
  bound();
  let lastClock=0, busy=false;
  const now=()=>{
    const n=clock();
    check(nowValid(n) && n>=lastClock,'clock');
    lastClock=n;
    return n;
  };
  async function send(e,id,args,expiresAt) {
    bound();
    const m=e.wire[id],payload=m.encodeRequest(args);
    let timer;
    try {
      const expiration=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Stop('timeout')),timeoutMs);
      });
      bound();
      if(id===SET) check(now()<expiresAt,'expired');
      const reply=await Promise.race([e.actor.update(id,payload),expiration]);
      bound();
      return m.decodeResponse(reply);
    } finally {clearTimeout(timer);}
  }
  async function roster(e) {
    return parseRoster(await send(e,READ,[]),e.pin,registry,protectedIds);
  }
  const header=times=>({schema:VERSION,network,signer,registry,...deadline(times)});

  async function review(replacements,expiresAt) {
    const plan=header({createdAt:now(),expiresAt});
    check(Array.isArray(replacements) && replacements.length===endpoints.length,'target count');
    const pairs=endpoints.map(({pin},i)=>{
      check(name(replacements[i].service)===pin.service,'target order');
      return pair(replacements[i].uploaders,protectedIds);
    });
    plan.tasks=[];
    for(const [i,e] of endpoints.entries()) {
      plan.tasks.push(task(e.pin,await roster(e),pairs[i],protectedIds));
    }
    check(now()<expiresAt,'expired');
    bound();
    const snapshot=encoded(plan);
    return Object.freeze({snapshot,digest:sha(snapshot)});
  }

  // Parse saved bytes without accepting duplicate, unknown or omitted fields.
  // Rebuild every mutation solely from reviewed values, never from fresh data.
  function restore(snapshot,approved) {
    check(typeof snapshot==='string' && snapshot.length<=65536 && sha(snapshot)===digest(approved),'approval');
    const saved=JSON.parse(snapshot), plan=header(saved);
    check(Array.isArray(saved.tasks) && saved.tasks.length===endpoints.length,'target count');
    plan.tasks=endpoints.map(({pin},i)=>{
      const {prior,next}=saved.tasks[i], stage=prior.staged;
      const r={service:pin.service,registry,approver:pin.approver,limit:LIMIT,revision:prior.revision,
        first:prior.uploaders[0],second:prior.uploaders[1],high:BigInt(prior.high),version:BigInt(prior.version),
        blocked:prior.blocked,paused:prior.paused,staged:stage===null?null:{some:{...stage,
          session:BigInt(stage.session),hash:Buffer.from(digest(stage.hash),'hex')}}};
      return task(pin,parseRoster({some:r},pin,registry,protectedIds),next,protectedIds);
    });
    check(encoded(plan)===snapshot && now()>=plan.createdAt,'review binding');
    return plan;
  }

  function describe(snapshot) {
    const id=sha(snapshot),plan=restore(snapshot,id);
    const lines=[
      'Replace uploaders on '+plan.tasks.length+' installer service(s). Each change commits separately.',
      'Network '+plan.network,
      'Registry '+plan.registry,
      'Signer '+plan.signer,
      'Reviewed '+new Date(plan.createdAt).toISOString()+'. New sends stop at '+
        new Date(plan.expiresAt).toISOString()+'.',
    ];
    for(const [i,t] of plan.tasks.entries()) {
      const p=t.prior,m=p.staged;
      lines.push('',(i+1)+'. Installer '+t.service,'Wasm '+t.wasm,'Approver '+t.approver,
        'Current uploaders '+p.uploaders.join(' and '),'Proposed uploaders '+t.next.join(' and '),
        'Revision '+p.revision+' to '+(p.revision+1)+'. Release '+p.version+'. Last session '+p.high+'.');
      if(!m) lines.push('No staged upload.');
      else lines.push('Session '+m.session+' by '+m.uploader,
        'Staged '+m.received+' of '+m.size+' bytes, '+(m.sealed?'sealed':'unsealed')+'.',
        'Expected SHA-256 '+m.hash,
        t.staging==='retained'?'The current uploader keeps this session.':
          (p.blocked?'This session stays frozen.':'Removing this uploader freezes this session.')+
          ' Only the approver can clear it.');
    }
    lines.push('','Plan SHA-256 '+id);
    return lines.join('\n');
  }

  async function observe(e,item,expiresAt) {
    const current=await roster(e), rev=item.prior.revision+1;
    const state={service:item.service,revision:current.revision,blocked:current.blocked,paused:current.paused};
    if(current.revision<rev) {
      if(current.paused) return {...state,status:'paused'};
      if(!same(item.prior,current)) return {...state,status:'stale'};
      return {...state,status:now()<expiresAt?'ready':'expired'};
    }
    const row=(await send(e,HISTORY,[rev]))?.some;
    check(row && row.revision===rev,'receipt');
    const encode=args=>Buffer.from(e.wire[SET].encodeRequest([args]));
    if(name(row.by)!==signer || !encode(change(item,registry)).equals(encode(row.change))) {
      return {...state,status:'conflict'};
    }
    check(BigInt(current.high)>=BigInt(item.prior.high) && BigInt(current.version)>=BigInt(item.prior.version)
      && (rev!==current.revision || same(current.uploaders,item.next)),'inconsistent receipt');
    // Plan and digest are in the host's approval archive. This step
    // identifies the exact authenticated revision read for this target.
    const receipt={revision:rev,by:signer,changeSha256:sha(encode(row.change))};
    return {...state,receipt,status:current.revision>rev?'superseded':current.paused?'paused':'confirmed'};
  }

  async function run(snapshot,approved,apply) {
    const plan=restore(snapshot,approved), {tasks,expiresAt}=plan;
    const rows=tasks.map(({service})=>({service,status:'unchecked'}));
    const result=()=>{
      const confirmed=rows.filter(r=>r.status==='confirmed').length;
      const outcome=confirmed===rows.length?'complete':
        rows.every(r=>['confirmed','ready'].includes(r.status))?'ready':'stopped';
      return {outcome,approved,confirmed,rows};
    };
    let active=0,attempted=false;
    try {
      // Read the entire batch before any change. An expired plan remains
      // useful for authenticating historical receipts through inspect().
      for(const [i,e] of endpoints.entries()) {
        active=i;
        rows[i]=await observe(e,tasks[i],expiresAt);
      }
      if(!apply || result().outcome!=='ready') return result();
      for(const [i,e] of endpoints.entries()) {
        if(rows[i].status==='confirmed') continue;
        active=i;
        rows[i]=await observe(e,tasks[i],expiresAt);
        if(rows[i].status==='confirmed') continue;
        if(rows[i].status!=='ready') break;
        const expected=change(tasks[i],registry);
        attempted=true;
        const code=await send(e,SET,[expected],expiresAt);
        if(refusals.has(code)) {
          rows[i]={service:tasks[i].service,status:refusals.get(code),code};
          break;
        }
        check(code===0 || code===8,'reply');
        const verified=await observe(e,tasks[i],expiresAt);
        check(verified.receipt,'receipt');
        rows[i]={...verified,code};
        attempted=false;
        if(verified.status!=='confirmed') break;
      }
    } catch(error) {
      const reason=error instanceof Stop?error.message:'transport or malformed reply';
      const status=reason==='expired'?'expired':attempted?'unconfirmed':'unavailable';
      rows[active]={service:tasks[active].service,status,reason};
    }
    return result();
  }

  async function serial(operation) {
    check(!busy,'batch already in progress');
    busy=true;
    try {return await operation();} finally {busy=false;}
  }
  return Object.freeze({
    describe,
    review:(replacements,expiresAt)=>serial(()=>review(replacements,expiresAt)),
    inspect:(snapshot,digest)=>serial(()=>run(snapshot,digest,false)),
    apply:(snapshot,digest)=>serial(()=>run(snapshot,digest,true)),
  });
}
