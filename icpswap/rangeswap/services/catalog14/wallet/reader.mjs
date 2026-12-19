// Display-only catalog observations. No approvals, updates, peer selection or
// ownership inference. The transport must authenticate the pinned canister.
const MAX_KEYS = 128;
const MAX_PAGE = 64;
const messages = {
  setup: 'Check the catalog identity and use its matching generated query bindings.',
  input: 'Choose a non-anonymous account and a page size from 1 through 64.',
  changed: 'The catalog changed during this read. Discard these pages and start again.',
  session: 'The selected account or catalog changed. Restart with the intended account.',
  invalid: 'The catalog returned inconsistent data. Check the deployment and bindings before retrying.',
  refused: 'The catalog declined this page. Check the account and version, then start again.',
  offline: 'The catalog is unavailable. Retry from the beginning or use the registry to locate positions.',
  timeout: 'The catalog took too long to reply. Retry from the beginning or use the registry.',
  cancelled: 'Catalog read cancelled. Start again to load a complete list.',
};
export class CatalogReadError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'CatalogReadError';
    this.code = code;
  }
}
function requireValue(ok,code='invalid') {
  if (!ok) throw new CatalogReadError(code);
}
const bytes = value => new Uint8Array(value);
const principal = (p,code='invalid') => {
  requireValue(p instanceof Uint8Array && p.length >= 1 && p.length <= 29 &&
    !(p.length === 1 && p[0] === 4),code);
  return bytes(p);
};

// ic_principal 0.1.5 derives Ord on {len, bytes[29]}, in field order.
// The unused suffix is zero. Text order and a bytes-first comparator differ.
function compare(a,b) {
  if (a.length !== b.length) return a.length - b.length;
  for (let i=0; i<a.length; ++i) if (a[i] !== b[i]) return a[i]-b[i];
  return 0;
}
const matches = (a,b) => b instanceof Uint8Array && compare(a,b) === 0;
export function compareCatalogKeys(a,b) {
  return compare(principal(a,'input'),principal(b,'input'));
}

function ordered(value,maximum,after=null) {
  requireValue(Array.isArray(value) && value.length <= maximum);
  const out=[];
  for (const raw of value) {
    const key=principal(raw);
    requireValue(!after || compare(after,key)<0);
    out.push(key);
    after=key;
  }
  return out;
}

function unwrap(option) {
  requireValue(option && typeof option === 'object' && Object.hasOwn(option,'some'));
  return option.some;
}

function binding(wire,name) {
  const codec=wire?.[name];
  requireValue(codec?.mode==='query' && codec.methodName===name &&
    typeof codec.encodeRequest==='function' && typeof codec.decodeResponse==='function','setup');
  return {name,encode:codec.encodeRequest.bind(codec),decode:codec.decodeResponse.bind(codec)};
}

function result(catalog,owner,pools,counts) {
  return Object.freeze({
    source:'catalog', authoritative:false, ...counts,
    get catalog() { return bytes(catalog); },
    get owner() { return bytes(owner); },
    get pools() { return pools.map(bytes); },
    guidance:(pools.length ? 'Pools listed for this account.' : 'No pools are listed for this account.')+
      ' Following or hiding a pool changes this list. Check the registry and original pools for positions.',
  });
}

export function createCatalogReader({catalog,catalogWire,query,currentOwner,timeoutMs=5000}) {
  const target=principal(catalog,'setup');
  const paged=binding(catalogWire,'owner_pools_page');
  const full=binding(catalogWire,'get_user_pools');
  requireValue(typeof query==='function' && (currentOwner===undefined || typeof currentOwner==='function') &&
    Number.isInteger(timeoutMs) && timeoutMs>=1 && timeoutMs<=30_000,'setup');
  let session=new AbortController();

  function invalidate() {
    const old=session;
    session=new AbortController();
    old.abort();
  }

  function observation(input,signal) {
    const owner=principal(input,'input');
    requireValue(signal===undefined || (typeof signal?.aborted==='boolean' &&
      typeof signal.addEventListener==='function' && typeof signal.removeEventListener==='function'),'input');
    const guard=session.signal;
    function checkSession() {
      requireValue(!guard.aborted && matches(target,catalog) && matches(owner,input),'session');
      requireValue(!signal?.aborted,'cancelled');
      if (currentOwner) {
        let current;
        try { current=currentOwner(); } catch { throw new CatalogReadError('session'); }
        requireValue(matches(owner,current),'session');
      }
    }

    async function read(method,...tail) {
      checkSession();
      let encoded;
      try { encoded=method.encode([bytes(owner),...tail]); }
      catch { throw new CatalogReadError('setup'); }
      let timer,cancel,reset;
      try {
        const deadline=new Promise((_,reject)=>{
          cancel=()=>reject(new CatalogReadError('cancelled'));
          reset=()=>reject(new CatalogReadError('session'));
          timer=setTimeout(()=>reject(new CatalogReadError('timeout')),timeoutMs);
          guard.addEventListener('abort',reset,{once:true});
          signal?.addEventListener('abort',cancel,{once:true});
        });
        const call=async()=>{
          try { return await query(bytes(target),method.name,encoded); }
          catch { throw new CatalogReadError('offline'); }
        };
        const raw=await Promise.race([call(),deadline]);
        checkSession();
        try { return method.decode(raw); }
        catch { throw new CatalogReadError('invalid'); }
      } finally {
        clearTimeout(timer);
        guard.removeEventListener('abort',reset);
        signal?.removeEventListener('abort',cancel);
      }
    }

    return {owner,read,checkSession};
  }

  // The full query returns visible keys only, with no physical scan metrics.
  async function listing(input,{signal}={}) {
    const {owner,read,checkSession}=observation(input,signal);
    const pools=ordered(await read(full),MAX_KEYS);
    checkSession();
    return result(target,owner,pools);
  }

  async function ownerPools(input,{limit=MAX_PAGE,signal}={}) {
    const {owner,read,checkSession}=observation(input,signal);
    requireValue(Number.isInteger(limit) && limit>=1 && limit<=MAX_PAGE,'input');
    const pools=[];
    let pages=0,examined=0,after=null;
    do {
      const response=await read(paged,after ? {some:bytes(after)} : null,limit);
      requireValue(response!==null,'refused');
      const page=unwrap(response);
      requireValue(page && matches(owner,page.owner),'session');
      const count=page.examined;
      requireValue(Number.isInteger(count) && count>=0 && count<=limit &&
        (!after || count>0) && examined+count<=MAX_KEYS);
      examined+=count;
      pages++;
      const visible=ordered(page.pools,count,after);
      const next=page.next===null ? null : principal(unwrap(page.next));
      if (next) {
        requireValue(count===limit && examined<MAX_KEYS &&
          (!after || compare(after,next)<0));
        if (visible.length) {
          const order=compare(visible.at(-1),next);
          requireValue(order<=0 && (visible.length<count || order===0));
        }
      }
      pools.push(...visible);
      after=next; // A hidden trailing key can be greater than every visible key.
    } while (after);

    const latest=ordered(await read(full),MAX_KEYS);
    checkSession();
    requireValue(latest.length===pools.length && pools.every((id,i)=>matches(id,latest[i])),'changed');
    return result(target,owner,pools,{examined,pages});
  }
  return Object.freeze({listing,ownerPools,invalidate});
}
