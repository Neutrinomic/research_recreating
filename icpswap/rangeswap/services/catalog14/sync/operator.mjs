// Optional host worker. The only possible writes are one refresh and one
// ingest of a previously enrolled managed pool. Never acknowledge an export.
const copy = p => new Uint8Array(p);
const same = (a,b) => a instanceof Uint8Array && a.length === b.length && a.every((v,i)=>v===b[i]);
const id = p => {
  if (!(p instanceof Uint8Array) || !p.length || p.length>29 || (p.length===1 && p[0]===4))
    throw new TypeError('Expected a non-anonymous principal.');
  return copy(p);
};
const positive = n => typeof n==='bigint' && n>0n && n<=(1n<<64n)-1n;
function binding(wire, name, mode='query') {
  const b=wire?.[name];
  if (b?.methodName!==name || b.mode!==mode || typeof b.encodeRequest!=='function' ||
      typeof b.decodeResponse!=='function') throw new TypeError('Check generated binding for '+name);
  return {name,encode:b.encodeRequest.bind(b),decode:b.decodeResponse.bind(b)};
}

export function createCatalogSync({catalog,registry,operator,adminRevision,entries,catalogWire,
  poolWire,query,update,timeoutMs=5000,start=0,dispatch=false}) {
  catalog=id(catalog);
  registry=id(registry);
  operator=id(operator);
  if (!Array.isArray(entries) || entries.length>128 || !positive(adminRevision) ||
      !Number.isInteger(start) || start<0 || start>=Math.max(entries.length,1) ||
      !Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>30000 ||
      typeof dispatch!=='boolean' || typeof query!=='function' || (dispatch && typeof update!=='function'))
    throw new TypeError('Check the approved roster, grant revision, start index and transport.');
  const pools=new Set(), creations=new Set();
  const roster=Array.from(entries,entry=>{
    const pool=id(entry.id), a=id(entry.ledger0), b=id(entry.ledger1);
    const {tier,creation}=entry;
    if (!positive(creation) || creations.has(creation) || pools.has(String(pool)) ||
        same(pool,registry) || same(pool,catalog) || same(a,b) || !Number.isInteger(tier) ||
        tier<=0 || tier>=1_000_000) throw new TypeError('Check the approved pool identities.');
    pools.add(String(pool));
    creations.add(creation);
    return {pool,a,b,tier,creation};
  });
  const meta=binding(catalogWire,'metadata'), capacity=binding(catalogWire,'fill_capacity');
  const info=binding(catalogWire,'service_info'), admins=binding(catalogWire,'get_admins');
  const source=binding(poolWire,'metadata'), terms=binding(poolWire,'pool_terms');
  const activity=binding(poolWire,'activity_status');
  const refresh=binding(catalogWire,'refresh','update'), ingest=binding(catalogWire,'ingest','update');
  const session=new AbortController();
  const {signal}=session;
  let next=start, running=false;

  async function call(target,method,args=[],transport=query) {
    if (signal.aborted) throw Error('Stopped');
    const data=method.encode(args);
    let cancel,timer;
    const deadline=new Promise((_,reject)=>{
      cancel=()=>reject(Error('Read ended'));
      timer=setTimeout(cancel,timeoutMs);
      signal.addEventListener('abort',cancel,{once:true});
    });
    try {
      const bytes=await Promise.race([deadline,transport(copy(target),method.name,data)]);
      if (signal.aborted) throw Error('Stopped');
      return method.decode(bytes);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }

  async function allowed() {
    const members=await call(catalog,admins);
    if (!members.some(m=>same(m,operator))) return false;
    const record=await call(catalog,info);
    return same(record.catalog,catalog) && record.admin_revision===adminRevision;
  }

  async function check(entry,method) {
    const {pool,a,b,tier,creation}=entry;
    const current=(await call(catalog,meta,[pool]))?.some;
    if (!current) return {state:'missing'};
    if (!same(current.pool,pool) || !same(current.registry,registry) || current.creation!==creation ||
        !same(current.token0.id,a) || !same(current.token1.id,b) || current.fee_ppm!==tier)
      return {state:'identity'};
    const m=await call(pool,source);
    const t=await call(pool,terms);
    if (!same(m.ledger0,a) || !same(m.ledger1,b) || t.fee_ppm!==tier || !same(t.registry,registry) ||
        t.creation!==creation || t.spacing!==current.spacing || !same(t.creator,current.creator))
      return {state:'identity'};
    if (m.records<current.high_water || (current.retired && !t.retired)) return {state:'unavailable'};
    if (method===refresh) {
      const clean=current.published?.some===m.records && current.cursor===0n &&
        !current.dirty && t.retired===current.retired;
      return {state:clean?'idle':'planned', position:current.cursor, revision:current.records};
    }
    const cap=(await call(catalog,capacity,[pool]))?.some;
    const feed=await call(pool,activity);
    if (!cap || feed.consumer || feed.count<cap.observed_count || feed.count<cap.count ||
        (feed.last!==null)!==(feed.count>0n)) return {state:'unavailable'};
    if (feed.count===cap.count) return {state:'idle'};
    if (feed.count>cap.pool_limit || cap.remaining===0n) return {state:'full'};
    return {state:'planned',position:cap.count};
  }

  async function visit(entry,method) {
    if (signal.aborted) return 'stopped';
    let attempted=false;
    try {
      const initial=await check(entry,method);
      if (initial.state!=='planned') return initial.state;
      if (!await allowed()) return 'grant';
      if (!dispatch) return 'planned';
      if (signal.aborted) return 'stopped';
      attempted=true;
      const accepted=await call(catalog,method,[entry.pool,8],update);
      if (accepted!==true) return accepted===false ? 'refused' : 'uncertain';
      // Another commit can advance or restart a page before this observation.
      // Report only the progress we can see, never credit it to this request.
      const last=await check(entry,method);
      if (last.state==='idle') return method===refresh?'published':'caught-up';
      if (last.state==='full') return 'full';
      if (last.state==='planned' && (last.position>initial.position ||
          (method===refresh && last.revision>initial.revision))) return 'advanced';
      return 'uncertain';
    } catch {
      return attempted ? 'uncertain' : signal.aborted ? 'stopped' : 'unavailable';
    }
  }

  async function step() {
    if (running) throw Error('Wait for the current catalog visit to finish.');
    if (signal.aborted || !roster.length) return null;
    const index=next,entry=roster[index];
    next=(index+1)%roster.length;
    running=true;
    try {
      return {pool:copy(entry.pool),index,next,
        refresh:await visit(entry,refresh),ingest:await visit(entry,ingest)};
    } finally {
      running=false;
    }
  }
  return Object.freeze({step,stop:()=>session.abort(),get next(){return next;}});
}
