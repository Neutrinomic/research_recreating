import {check, principal, project, small, U64, word} from './receipt.mjs';

export class ActivityChanged extends Error {
  constructor() {
    super('Pool activity changed. Discard these pages and refresh from the beginning.');
    this.name = 'ActivityChanged';
  }
}

function snapshot(page, parties) {
  for (const key of ['owner','pool','registry','ledger0','ledger1']) {
    check(principal(page[key]) === parties[key], 'Wallet, pool or ledger mismatch');
  }
  check(page.creation === parties.creation, 'Pool creation mismatch');
  const {records, balances, pending_funding:pending, mode, can_exit:canExit, paused, retired} = page;
  check(word(records) && small(pending,65535) && small(mode,2));
  check([canExit,paused,retired].every(flag => typeof flag === 'boolean'));
  check(mode !== 2 || !canExit);
  const available = [word(balances.available0), word(balances.available1)];
  const held = [word(balances.reserved0), word(balances.reserved1)];
  const high = word(balances.high);
  const key = [records,high,...available,...held,pending,mode,canExit,paused,retired].join('/');
  return {key, high, available, held, pending, policy:{mode,canExit,paused,retired}};
}

function validateNext(page, state, last, limit, pendingOnly) {
  const {next, rows, examined} = page;
  check(small(examined,limit) && rows.length <= examined && (pendingOnly || rows.length === examined));
  check(Array.isArray(next));
  if (!next.length) {
    check(!state || examined > 0, 'Truncated activity');
    return [];
  }
  check(next.length === 3 && examined === limit && next.some(Boolean), 'Invalid continuation');
  const caps = next.map(word);
  check(caps.every((n,i) => n <= last[i]) && (!state || caps.some((n,i) => n < state.caps[i])),
    'Non-advancing continuation');
  return caps;
}

// A reader belongs to one signed wallet on one network. Its private cursor
// captures only continuation checks, never authority or an update request.
export function ownerActivity({owner, pool, registry, creation, ledgers, wire, query}) {
  check(Array.isArray(ledgers) && ledgers.length === 2 && word(creation), 'Invalid pool identity');
  const [who,where,service,ledger0,ledger1] = [owner,pool,registry,...ledgers]
    .map(p => principal(p.toUint8Array()));
  check(new Set([where,service,ledger0,ledger1]).size === 4 && who !== where, 'Invalid pool identity');
  const parties = {owner:who,pool:where,registry:service,creation,ledger0,ledger1};
  const method = wire.owner_activity;
  check(method?.mode === 'query' && method.methodName === 'owner_activity' && typeof query === 'function',
    'This pool needs the owner activity query');
  const cursors = new WeakMap();
  let active = true;
  function connected() {
    check(active, 'Wallet or network disconnected');
  }
  async function page({cursor=null, limit=16, pendingOnly=false}={}) {
    connected();
    check(small(limit,32) && limit && typeof pendingOnly === 'boolean', 'Invalid page options');
    const state = cursor === null ? null : cursors.get(cursor);
    check(cursor === null || state?.pendingOnly === pendingOnly, 'Unknown cursor or changed filter');
    const result = await query('owner_activity', state ? [...state.caps] : [], limit, pendingOnly);
    connected();
    check(result?.some, 'Owner activity unavailable. Verify the signed wallet and pool.');
    const data = result.some;
    const {key,high,available,held,pending,policy} = snapshot(data,parties);
    if (state && key !== state.key) throw new ActivityChanged();
    check(Array.isArray(data.rows) && data.rows.length <= limit);
    const last = state ? [...state.caps] : [high,U64,U64];
    const sums = state ? [...state.sums] : [0n,0n];
    let incoming = state?.incoming ?? 0;
    let before = state?.before ?? 0x100000000;
    const seen = [false,false,false];
    const rows = data.rows.map(item => {
      const row = project(item,parties,policy);
      const {id,lane,transaction,settled} = row;
      check(transaction < before && BigInt(transaction) <= data.records, 'Invalid transaction order');
      check(id <= last[lane] && (!pendingOnly || !settled), 'Wrong lane, request or filter');
      if (!seen[lane] && !pendingOnly && (state || lane === 0)) {
        check(id === last[lane], 'Missing activity head');
      }
      before = transaction;
      seen[lane] = true;
      last[lane] = id - 1n;
      if (row.decision === 'funding') incoming++;
      for (const leg of row.legs) sums[leg.ledger === ledger0 ? 0 : 1] += leg.reserved;
      return row;
    });
    const caps = validateNext(data,state,last,limit,pendingOnly);
    if (!pendingOnly) {
      // An untouched lane with a known head cannot silently shrink.
      for (let i=0;i<3;i++) if (!seen[i] && (state || i === 0)) {
        check((caps[i] ?? 0n) === last[i], 'Missing activity lane');
      }
    }
    check(incoming <= pending && sums.every((value,i) => value <= held[i]), 'Excess open amounts');
    const next = caps.length ? Object.freeze({}) : null;
    if (next) {
      cursors.set(next,{caps,pendingOnly,key,sums,incoming,before});
    } else {
      check(incoming === pending && sums.every((value,i) => value === held[i]), 'Missing open amounts');
    }
    return {...parties, records:data.records, policy, high, pendingFunding:pending,
      assets:[ledger0,ledger1].map((ledger,i) => ({ledger,available:available[i],reserved:held[i]})),
      examined:data.examined, pendingOnly, rows, next, complete:next === null};
  }
  return {page, invalidate() { active = false; }};
}
