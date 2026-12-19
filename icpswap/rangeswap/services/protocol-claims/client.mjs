// Public C15 accounting. A claim credits the receiver within the pool.
// Neither these totals nor the compatibility JSON establish ledger payment.
const CAP = 4_524_288n; // book::renewal::PHYSICAL_RECORDS
const messages = {
  Interface:'Use the generated C15 query bindings for this pool.',
  InvalidPage:'Choose 1–16 rows and continue with the last cursor from this reader.',
  WrongPool:'Check the original pool, creation number and ordered ledger IDs.',
  Unavailable:'The pool cannot supply these claim records. Recheck the pool and retry.',
  Offline:'The read failed. Retry this page without advancing the cursor.',
  Changed:'Claim details disagree. Verify the deployment and restart with a fresh reader.'
};

export class ClaimReadError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'ClaimReadError';
    this.code = code;
  }
}
function check(value, code='Changed') {
  if (!value) throw new ClaimReadError(code);
}
function u64(n) {
  check(typeof n === 'bigint' && n >= 0n && n < 1n << 64n);
  return n;
}
const anonymous = p => p.length === 1 && p[0] === 4;
const same = (a,b) => a instanceof Uint8Array && b instanceof Uint8Array &&
  a.length === b.length && a.every((v,i) => v === b[i]);
function id(p, allowAnonymous=false) {
  check(p instanceof Uint8Array && p.length && p.length <= 29 &&
    (allowAnonymous || !anonymous(p)), 'WrongPool');
  return new Uint8Array(p);
}
function only(x,key) {
  return x != null && Object.hasOwn(x,key) && Object.keys(x).length === 1;
}
function unwrap(result) {
  if (only(result,'err')) {
    const e = result.err;
    check(e?.value === null && ['InvalidPage','WrongPool','Unavailable'].includes(e.tag));
    throw new ClaimReadError(e.tag);
  }
  check(only(result,'ok'));
  return result.ok;
}
function jsonLine({amount0,amount1,timestamp_ns}) {
  return JSON.stringify({amount0:String(amount0),amount1:String(amount1),
    timestamp:String(timestamp_ns / 1_000_000_000n)});
}

// Supply the same Wire object and bound client(pic, id, wire, sender) used
// for the deployment. Queries are trusted observations, not certified reads.
export function createClaimReader({pool,creation,ledger0,ledger1,wire,query}) {
  pool = id(pool);
  ledger0 = id(ledger0);
  ledger1 = id(ledger1);
  check(!same(ledger0,ledger1) && !same(pool,ledger0) && !same(pool,ledger1) &&
    typeof creation === 'bigint' && creation > 0n && creation < 1n << 64n,'WrongPool');
  const cursors = new WeakMap();
  let latest;

  async function read(name,...args) {
    const method = wire?.[name];
    check(method?.methodName === name && method.mode === 'query' &&
      typeof query === 'function','Interface');
    try { return await query(name,...args); }
    catch { throw new ClaimReadError('Offline'); }
  }

  function header(raw) {
    check(same(raw?.pool,pool) && raw.creation === creation &&
      same(raw.ledger0,ledger0) && same(raw.ledger1,ledger1),'WrongPool');
    const {high,unindexed_records,prior_last_ns} = raw;
    check(Number.isInteger(high) && high >= 0 && BigInt(high) + u64(unindexed_records) <= CAP);
    check(u64(prior_last_ns) === 0n || unindexed_records > 0n);
    const receiver = id(raw.receiver,high === 0 && prior_last_ns === 0n);
    return {pool:id(pool),creation,ledger0:id(ledger0),ledger1:id(ledger1),receiver,
      high,unindexed_records,prior_last_ns,coverage:unindexed_records ? 'legacy-gap' : 'indexed'};
  }

  // Only fresh starts must have a nondecreasing high. An earlier pinned
  // cursor can finish after a more recent state read. Retired pools can
  // collect in the same round, so two sequences may share a timestamp.
  function observe(h,through,stamp,pinned=false) {
    if (latest) {
      check(h.unindexed_records === latest.unindexed_records && h.prior_last_ns === latest.prior_last_ns &&
        (anonymous(latest.receiver) || same(h.receiver,latest.receiver)) &&
        (pinned || h.high >= latest.high));
      check(through === latest.through ? stamp === latest.stamp :
        through < latest.through ? stamp <= latest.stamp : stamp >= latest.stamp);
    }
    const known = latest && through < latest.through ? latest : {through,stamp};
    latest = {receiver:new Uint8Array(h.receiver),high:Math.max(h.high,latest?.high ?? 0),
      unindexed_records:h.unindexed_records,prior_last_ns:h.prior_last_ns,
      through:known.through,stamp:known.stamp};
  }

  async function state() {
    const raw = await read('token_amount_state');
    const h = header(raw);
    const {inventory0,inventory1,protocol0,protocol1,last_collection_ns} = raw;
    check(u64(protocol0) <= u64(inventory0) && u64(protocol1) <= u64(inventory1));
    const stamp = u64(last_collection_ns);
    check(h.high ? stamp > 0n && stamp >= h.prior_last_ns : stamp === h.prior_last_ns);
    observe(h,h.high,stamp);
    return {...h,inventory0,inventory1,protocol0,protocol1,last_collection_ns};
  }

  function match(cursor,h,after) {
    const c = cursor?.some;
    return only(cursor,'some') && same(c?.pool,pool) && c.creation === creation &&
      c.unindexed_records === h.unindexed_records && c.high === h.high && c.after === after;
  }
  function option(h,after) {
    return {some:{pool:id(pool),creation,unindexed_records:h.unindexed_records,high:h.high,after}};
  }
  async function page({cursor=null,limit=16}={}) {
    check(Number.isInteger(limit) && limit >= 1 && limit <= 16,'InvalidPage');
    const prior = cursors.get(cursor);
    check(cursor === null || (prior && match(cursor,prior,prior.after)),'InvalidPage');
    const after = prior?.after ?? 0;
    const raw = unwrap(await read('claim_log',prior ? option(prior,after) : null,limit));
    const h = header(raw);
    if (prior) check(h.high === prior.high && h.unindexed_records === prior.unindexed_records);
    const through = Math.min(after+limit,h.high);
    check(Array.isArray(raw.entries) && raw.entries.length === through-after);
    const entries = [], totals = prior ? [...prior.totals] : [0n,0n];
    let stamp = prior?.stamp ?? h.prior_last_ns;
    for (const [i,row] of raw.entries.entries()) {
      check(row?.sequence === after+i+1);
      const {sequence,amount0,amount1,timestamp_ns} = row;
      check(u64(amount0)+u64(amount1) > 0n && u64(timestamp_ns) > 0n && timestamp_ns >= stamp);
      if (sequence === latest?.through) check(timestamp_ns === latest.stamp);
      stamp = timestamp_ns;
      totals[0] += amount0;
      totals[1] += amount1;
      entries.push({sequence,amount0,amount1,timestamp_ns});
    }
    const done = through === h.high;
    check(done ? raw.next === null : match(raw.next,h,through));
    observe(h,through,stamp,!!prior);
    const next = done ? null : option(h,through);
    if (next) cursors.set(next,{after:through,high:h.high,unindexed_records:h.unindexed_records,
      stamp,totals:[...totals]});
    return {...h,entries,json:entries.map(jsonLine),totals,through,next,
      complete:done && h.unindexed_records === 0n};
  }
  return Object.freeze({state,page});
}
