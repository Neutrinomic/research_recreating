// Recovery reads use the caller's pinned registry and generated Wire clients.
// No private key, approval, update transport or catalog-supplied route is needed.
const MAX = (1n << 64n) - 1n;
const phases = Object.freeze({active:3, retiring:4, retired:5});
const names = Object.freeze({3:'active', 4:'retiring', 5:'retired'});
const tiers = new Map([[500,10],[3000,60],[10000,200]]);
const same = (a,b) => a?.length === b?.length && a.every((v,i) => v === b[i]);
const u64 = n => typeof n === 'bigint' && n >= 0n && n <= MAX;
const requireValue = (ok,reason) => { if (!ok) throw new Error(reason); };
const stable = ok => requireValue(ok, 'Discovery changed during this read. Restart from the first page.');
const principal = p => {
  requireValue(p instanceof Uint8Array && p.length && p.length <= 29 &&
    !(p.length === 1 && p[0] === 4), 'Expected a non-anonymous principal');
  return new Uint8Array(p);
};

function selector(target) {
  if (Object.hasOwn(target,'creation')) {
    requireValue(!('a' in target || 'b' in target || 'tier' in target) &&
      u64(target.creation) && target.creation > 0n, 'Invalid creation selector');
    return {creation:target.creation};
  }
  const a = principal(target.a), b = principal(target.b);
  requireValue(!same(a,b) && tiers.has(target.tier), 'Invalid pair or fee tier');
  return {a,b,tier:target.tier};
}
function pairMatches(entry,key) {
  return entry.tier === key.tier && (
    same(entry.ledger0,key.a) && same(entry.ledger1,key.b) ||
    same(entry.ledger0,key.b) && same(entry.ledger1,key.a));
}
function validate(entry) {
  for (const p of [entry.id,entry.ledger0,entry.ledger1,entry.creator]) principal(p);
  requireValue(u64(entry.creation) && entry.creation > 0n && !same(entry.ledger0,entry.ledger1) &&
    !same(entry.id,entry.ledger0) && !same(entry.id,entry.ledger1) && tiers.has(entry.tier) &&
    tiers.get(entry.tier) === entry.spacing && entry.hash.length === 32,
    'Inconsistent registry entry');
  requireValue(Object.hasOwn(names,entry.phase), 'Pool activation is incomplete');
  return entry;
}
const matches = (a,b) => Boolean(a && b && a.creation === b.creation && a.phase === b.phase &&
  same(a.id,b.id) && same(a.hash,b.hash) && same(a.creator,b.creator) &&
  same(a.ledger0,b.ledger0) && same(a.ledger1,b.ledger1) && a.tier === b.tier && a.spacing === b.spacing);
const checkPage = (items,after,limit,key) => {
  stable(items.length <= limit);
  for (const item of items) {
    const n = key(item);
    stable(u64(n) && n > after);
    after = n;
  }
};

export function createDiscovery({registry,registryWire,poolWire,catalog,catalogWire,query,hintTimeoutMs=1500}) {
  const authority = principal(registry);
  const cache = catalog == null ? null : principal(catalog);
  requireValue(Number.isInteger(hintTimeoutMs) && hintTimeoutMs >= 1 && hintTimeoutMs <= 30_000,'Invalid hint timeout');
  const continuations = new WeakMap(), scans = new WeakMap();
  async function read(id,wire,name,...args) {
    const method = wire[name];
    requireValue(method?.mode === 'query' && method.methodName === name, 'Expected a generated query binding for '+name);
    const reply = await query(new Uint8Array(id),name,method.encodeRequest(args));
    return method.decodeResponse(reply);
  }
  const directory = (name,...args) => read(authority,registryWire,name,...args);
  async function entries(phase,after,limit) {
    const rows = await directory('pools',phase,after,limit);
    checkPage(rows,after,limit,e=>validate(e).creation);
    stable(rows.every(e=>e.phase === phase));
    return rows;
  }
  async function resolve(key) {
    let entry;
    if (key.creation === undefined) {
      entry = (await directory('get_pool',key.a,key.b,key.tier))?.some;
    } else if (registryWire.pool_by_creation) {
      entry = (await directory('pool_by_creation',key.creation))?.some;
    } else {
      // Older registries expose exact creations through their exclusive page cursor.
      for (const phase of Object.values(phases)) {
        const [row] = await entries(phase,key.creation-1n,1);
        if (row?.creation === key.creation) { entry=row; break; }
      }
    }
    if (!entry) return null;
    validate(entry);
    stable(key.creation === undefined ? pairMatches(entry,key) : entry.creation === key.creation);
    return entry;
  }
  async function hint(key,entry,revision) {
    if (!cache) return 'omitted';
    let timer;
    try {
      const pending = key.creation === undefined
        ? read(cache,catalogWire,'get_pool',key.a,key.b,key.tier)
        : read(cache,catalogWire,'metadata',entry.id);
      const timeout = new Promise((_,reject) => {
        timer = setTimeout(()=>reject(Error('Cache timed out')),hintTimeoutMs);
      });
      const row = (await Promise.race([pending,timeout]))?.some;
      if (!row) return 'missing';
      const aligned = same(row.registry,authority) && same(row.pool,entry.id) &&
        row.creation === entry.creation && same(row.creator,entry.creator) &&
        same(row.token0.id,entry.ledger0) && same(row.token1.id,entry.ledger1) &&
        row.fee_ppm === entry.tier && row.spacing === entry.spacing &&
        entry.phase !== phases.retiring && row.retired === (entry.phase === phases.retired) &&
        row.records === revision && row.published?.some === revision && row.high_water === revision && !row.dirty;
      return aligned ? 'aligned' : 'stale';
    } catch {
      return 'unavailable';
    } finally {
      clearTimeout(timer);
    }
  }
  async function open(entry) {
    const pool = (name,...args) => read(entry.id,poolWire,name,...args);
    const metadata = async () => {
      const m = await pool('metadata');
      stable(same(m.ledger0,entry.ledger0) && same(m.ledger1,entry.ledger1) && u64(m.records));
      return m;
    };
    const market = await metadata();
    const terms = await pool('pool_terms');
    stable(same(terms.registry,authority) && terms.creation === entry.creation && same(terms.creator,entry.creator) &&
      terms.fee_ppm === entry.tier && terms.spacing === entry.spacing &&
      (entry.phase === phases.retiring || terms.retired === (entry.phase === phases.retired)));
    return {
      pool,
      view:{entry, phase:names[entry.phase], revision:market.records, market, retired:terms.retired,
        recovery:entry.phase !== phases.active, activeLiquidity:terms.active, orders:terms.orders},
      async finish() { stable((await metadata()).records === market.records); }
    };
  }
  async function lookup(target) {
    const key = selector(target), entry = await resolve(key);
    if (!entry) return null;
    const {view,finish} = await open(entry);
    const cacheStatus = await hint(key,entry,view.revision);
    await finish();
    stable(matches(entry,await resolve(key)));
    return {...view,cacheStatus};
  }
  async function position(pool,owner,id) {
    const row = await pool('position',id);
    stable(row.id === id && same(row.owner,owner) && row.lower < row.upper &&
      row.liquidity.length === 2 && row.liquidity.some(v=>v>0n));
    return row;
  }
  async function holdings(target,account,{limit=8,cursor=null}={}) {
    const owner = principal(account), key = selector(target);
    requireValue(Number.isInteger(limit) && limit >= 1 && limit <= 8,'Invalid position page limit');
    const prior = cursor === null ? null : continuations.get(cursor);
    requireValue(cursor === null || (prior && same(prior.owner,owner)), 'Invalid position cursor or owner');
    const entry = await resolve(key);
    if (prior) stable(matches(prior.entry,entry));
    if (!entry) return null;
    const {pool,view,finish} = await open(entry);
    if (prior) stable(view.revision === prior.revision);
    const after = prior?.after ?? 0n;
    const ids = await pool('positions',owner,after,limit+1);
    checkPage(ids,after,limit+1,id=>id);
    const positions = [];
    for (const id of ids.slice(0,limit)) {
      positions.push(await position(pool,owner,id));
    }
    const cacheStatus = await hint(key,entry,view.revision);
    await finish();
    stable(matches(entry,await resolve(key)));
    let next = null;
    if (ids.length > limit) {
      next = Object.freeze({creation:entry.creation,revision:view.revision,after:positions.at(-1).id});
      // Copy the registry identity. A view returned to the caller remains mutable.
      continuations.set(next,{owner,entry:structuredClone(entry),revision:view.revision,after:next.after});
    }
    return {...view,cacheStatus,positions,next};
  }
  async function ownerPools(account,{phase='active',cursor=null,limit=4}={}) {
    const owner = principal(account);
    requireValue(Object.hasOwn(phases,phase) && Number.isInteger(limit) &&
      limit >= 1 && limit <= 4, 'Invalid registry page');
    const prior = cursor === null ? null : scans.get(cursor);
    requireValue(cursor === null || (prior && prior.phase === phase && same(prior.owner,owner)),
      'Invalid registry cursor, phase or owner');
    const after = prior?.after ?? 0n;
    const scan = () => entries(phases[phase],after,limit+1);
    const initial = await scan(), examined = initial.slice(0,limit), rows = [];
    for (const entry of examined) {
      const {pool,view,finish} = await open(entry);
      const ids = await pool('positions',owner,0n,1);
      checkPage(ids,0n,1,id=>id);
      if (ids.length) await position(pool,owner,ids[0]);
      await finish();
      if (ids.length) rows.push({...view,first:ids[0]});
    }
    const last = await scan();
    stable(last.length === initial.length && initial.every((row,i)=>matches(row,last[i])));
    let next = null;
    if (initial.length > limit) {
      next = Object.freeze({phase,after:examined.at(-1).creation});
      scans.set(next,{owner,phase,after:next.after});
    }
    return {rows,examined:examined.length,next};
  }
  return Object.freeze({lookup,holdings,ownerPools});
}
