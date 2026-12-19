// Read-only J10/J12 overview for one V5 registry generation. Existing
// position actions still fetch their own order, authority and payout terms.
import {createDiscovery} from '../../index/discovery.mjs';
import {nat, payout} from '../../../test/wallet/accounting.mjs';
import {joinSqrt, sqrtAtTick} from '../../../test/wallet/prices.mjs';

const C14 = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const PAGE = 32, LIMIT = 10_000, U64 = (1n << 64n) - 1n, Q96 = 1n << 96n;
const same = (a,b) => a instanceof Uint8Array && b instanceof Uint8Array &&
  a.length === b.length && a.every((v,i) => v === b[i]);
const amount = n => nat(n,U64);

export class IncomeError extends Error {
  constructor(code,message,options) {
    super(message,options);
    this.name = 'IncomeError';
    this.code = code;
  }
}
function check(ok) {
  if (!ok) throw new IncomeError('changed','Position details disagree or changed. Refresh from the first page.');
}
function principal(raw) {
  if (!(raw instanceof Uint8Array) || raw.length < 1 || raw.length > 29 ||
      (raw.length === 1 && raw[0] === 4)) {
    throw new IncomeError('identity','Choose a non-anonymous account and registry.');
  }
  return new Uint8Array(raw);
}
function rowAmounts(row, price, spacing, fees) {
  const {id,lower,upper,liquidity:words} = row;
  check(Number.isInteger(lower) && Number.isInteger(upper) &&
    lower >= -887272 && upper <= 887272 && lower < upper &&
    lower % spacing === 0 && upper % spacing === 0 && words.length === 2);
  for (const snapshot of [row.last0,row.last1]) {
    check(snapshot.length === 4);
    for (const limb of snapshot) amount(limb);
  }
  const liquidity = amount(words[0]) + (amount(words[1]) << 64n);
  check(liquidity > 0n);
  // A full reduction rounds down. Do not mix this amount into a claim.
  const lo = sqrtAtTick(lower), hi = sqrtAtTick(upper);
  const inside = price < lo ? lo : price > hi ? hi : price;
  const principal = [amount(row.principal0),amount(row.principal1)];
  check(principal[0] === liquidity * Q96 * (hi-inside) / (hi*inside) &&
        principal[1] === liquidity * (inside-lo) / Q96);
  const income = [amount(row.income0),amount(row.income1)];
  return {id,lower,upper,liquidity,principal,income,
    estimate:income.map((n,i) => payout(n,fees[i]))};
}

// All amounts are atoms. Only atoms on the same ledger can be added.
export function summarizePositions(rows, market, spacing) {
  check(Array.isArray(rows) && rows.length <= LIMIT && [10,60,200].includes(spacing));
  const price = joinSqrt(market.sqrt), tick = market.tick;
  // At a leftward crossing tick can be one below the exact boundary.
  check(Number.isInteger(tick) && tick >= -887272 && tick < 887272 &&
    sqrtAtTick(tick) <= price && price <= sqrtAtTick(tick+1) && price < sqrtAtTick(887272));
  const fees = [nat(market.fee0,1_000_000_000n),nat(market.fee1,1_000_000_000n)];
  const result = {rows:[],fees,principal:[0n,0n],income:[0n,0n],
    estimate:fees.map(f => payout(0n,f))};
  let previous = 0n;
  for (const raw of rows) {
    check(amount(raw.id) > previous);
    previous = raw.id;
    const row = rowAmounts(raw,price,spacing,fees);
    result.rows.push(row);
    for (const i of [0,1]) {
      result.principal[i] += row.principal[i];
      result.income[i] += row.income[i];
      for (const key of ['gross','fee','wallet','available']) {
        result.estimate[i][key] += row.estimate[i][key];
      }
    }
  }
  return result;
}

function verifyBatch(batch,rows) {
  check(batch.code === 0 && batch.rows.length === rows.length);
  let a = 0n, b = 0n;
  for (const [i,row] of rows.entries()) {
    const item = batch.rows[i];
    check(item.id === row.id && item.amount0 === row.income0 && item.amount1 === row.income1);
    a += amount(row.income0);
    b += amount(row.income1);
  }
  check(batch.total0 === a && batch.total1 === b);
}

async function pages(pool, owner, progress, signal) {
  const rows = [];
  let after = 0n, total;
  do {
    const page = await pool('position_page',true,after,PAGE);
    total ??= page.total;
    check(Number.isInteger(total) && total >= 0 && total <= LIMIT && total === page.total &&
      page.rows.length === Math.min(PAGE,total-rows.length));
    const ids = await pool('positions',owner,after,PAGE);
    check(ids.length === page.rows.length);
    for (const [i,row] of page.rows.entries()) {
      check(amount(row.id) > after && row.id === ids[i]);
      after = row.id;
    }
    if (ids.length) verifyBatch(await pool('batch_income',ids),page.rows);
    rows.push(...page.rows);
    progress?.({examined:rows.length,total});
    signal.throwIfAborted();
  } while (rows.length < total);
  if (total && total % PAGE === 0) check((await pool('positions',owner,after,1)).length === 0);
  return rows;
}

function binding(wire,name) {
  const method = wire[name];
  if (method?.methodName !== name || method.mode !== 'query') {
    throw new IncomeError('interface','Use the reviewed registry V5 and pool C14 query bindings.');
  }
  return method;
}

export function createIncomeReader({registry:raw,registryWire,poolWire,query}) {
  const registry = principal(raw);
  const lookup = binding(registryWire,'pool_by_creation');
  let task;
  function cancel() {
    task?.abort(new IncomeError('cancelled','This income scan was cancelled.'));
  }

  async function collect(owner,creation,progress,signal) {
    // Refuse an unsupported generation before sending it any pool queries.
    async function read(id,name,arg) {
      signal.throwIfAborted();
      const reply = await query(new Uint8Array(id),name,arg);
      signal.throwIfAborted();
      if (name === 'pool_by_creation') {
        const entry = lookup.decodeResponse(reply)?.some;
        if (!entry || entry.creation !== creation ||
            !entry.hash || entry.hash.length !== 32 ||
            !entry.hash.every((v,i) => v === parseInt(C14.slice(2*i,2*i+2),16))) {
          throw new IncomeError('generation','Check the original pool creation number and reviewed C14 release.');
        }
      }
      return reply;
    }
    const call = (id,wire) => async (name,...args) => {
      const m = binding(wire,name);
      return m.decodeResponse(await read(id,name,m.encodeRequest(args)));
    };
    const directory = call(registry,registryWire);
    async function version() {
      const v = await directory('growth_capacity');
      check(v.pool_limit === 128 && amount(v.records) > 0n);
      return v.records;
    }
    const records = await version();
    const direct = createDiscovery({registry,registryWire,poolWire,query:read});
    const {entry,phase,market,retired,revision} = await direct.lookup({creation});
    check(amount(revision) > 0n && [0,1,2].includes(market.mode));
    const pool = call(entry.id,poolWire);
    const rows = await pages(pool,owner,progress,signal);
    const summary = summarizePositions(rows,market,entry.spacing);

    // Empty pages alone cannot establish the signed-in account. Closing all
    // lanes gives us caller, policy and revision without reading any receipts.
    const end = (await pool('owner_activity',[0n,0n,0n],1,true))?.some;
    if (!same(end?.owner,owner)) {
      throw new IncomeError('identity','The active account differs from the selected owner. Reconnect and refresh.');
    }
    check(same(end.pool,entry.id) && same(end.registry,registry) && end.creation === creation &&
      same(end.ledger0,entry.ledger0) && same(end.ledger1,entry.ledger1) &&
      end.records === revision && end.mode === market.mode && end.retired === retired &&
      typeof end.paused === 'boolean' && typeof end.can_exit === 'boolean' &&
      end.examined === 0 && end.next.length === 0 && end.rows.length === 0);
    // These are current balances across all of this owner's operations at
    // this pool. An empty earnings total can coexist with a held payment.
    const {available0,available1,reserved0,reserved1} = end.balances;
    const balances = {available:[amount(available0),amount(available1)],
      reserved:[amount(reserved0),amount(reserved1)],pendingFunding:end.pending_funding};
    check(await version() === records);
    return {owner,registry:new Uint8Array(registry),pool:new Uint8Array(entry.id),
      ledgers:[new Uint8Array(entry.ledger0),new Uint8Array(entry.ledger1)],
      creation,phase,retired,revision,records,tick:market.tick,mode:market.mode,
      paused:end.paused,canExit:end.can_exit,balances,...summary};
  }

  async function scan(account,creation,options={}) {
    cancel();
    const owner = principal(account);
    if (typeof creation !== 'bigint' || creation < 1n || creation > U64) {
      throw new IncomeError('generation','Choose a positive registry creation number.');
    }
    const current = new AbortController();
    task = current;
    const {signal} = current;
    try {
      const cancelled = new Promise((_,reject) =>
        signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
      const view = await Promise.race([collect(owner,creation,options.onProgress,signal),cancelled]);
      signal.throwIfAborted();
      return view;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof IncomeError) throw error;
      throw new IncomeError('incomplete','Could not verify every position. Refresh the selected pool before acting.',{cause:error});
    } finally {
      if (task === current) task = undefined;
    }
  }
  return Object.freeze({scan,cancel});
}
