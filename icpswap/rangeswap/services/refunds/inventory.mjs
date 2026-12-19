// The operator can inspect accounts and transfer status. The only update this
// module calls is a read of staging balances across the two pinned ledgers.
import {Principal} from '@icp-sdk/core/principal';
import {isDeepStrictEqual as same} from 'node:util';

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

export const text = value => typeof value === 'string' ? Principal.fromText(value).toText()
  : value?.toText ? value.toText() : Principal.fromUint8Array(Uint8Array.from(value)).toText();
export const bytes = id => Principal.fromText(text(id)).toUint8Array();
export function staging(owner) {
  const b = bytes(owner);
  check(b.length && text(owner) !== '2vxsx-fae', 'A signed owner is required');
  return [b.length, ...b, ...Array(31 - b.length).fill(0)];
}
export function pin({pool, registry, creation, ledgers}) {
  check(typeof creation === 'bigint' && creation > 0n && ledgers.length === 2, 'Invalid pool identity');
  const ids = [pool, registry, ...ledgers].map(text);
  check(new Set(ids).size === 4 && ids.every(x => bytes(x).length && x !== '2vxsx-fae'), 'Distinct principals required');
  return {pool:ids[0], registry:ids[1], creation, ledgers:ids.slice(2)};
}

const pair = (row, field) => [row[field + '0'], row[field + '1']];
const header = page => ({
  ...pin({...page, ledgers:pair(page, 'ledger')}), revision:page.revision,
  fees:pair(page, 'fee'), inventory:pair(page, 'inventory'), protocol:pair(page, 'protocol'),
  receiver:text(page.receiver), counts:[page.owner_count, page.operation_count, page.position_count],
});

function record(a, fees) {
  const available = a ? pair(a, 'available') : [0n, 0n];
  return {registered:Boolean(a), available, reserved:a ? pair(a,'reserved') : [0n,0n],
    high:a?.high ?? 0n, funding:a?.pending_funding ?? 0, canExit:a?.can_exit ?? false,
    dust:available.map((n,i) => n <= fees[i] ? n : 0n),
    pending:[], failed:[], positions:[], orders:[], late:null};
}

// Unavailable observations and owners who never opened an account must not
// disappear from the report. Scans are all-or-nothing at the local revision.
export async function inspectPool(identity, controller, {probeOwners = [], limit = 16, maxPages = 8192} = {}) {
  const target = pin(identity);
  check(Number.isInteger(limit) && limit >= 1 && limit <= 16, 'Invalid page size');
  check(Number.isInteger(maxPages) && maxPages > 0 && maxPages <= 131072, 'Invalid page budget');
  check(probeOwners.length <= 64, 'Probe at most 64 owners per scan');
  const owners = new Map(), requests = new Set(), positions = new Set();
  const totals = [0n, 0n, 0n];
  let h, offset = 0n, revision = 0n, section = 0;
  const read = async (rev, start) => {
    const page = (await controller('retirement_inventory',target.creation,rev,start,limit))?.some;
    check(page && page.can_clear === false && page.revision > 0n, 'Inactive, changed or stale retirement scan');
    const info = header(page);
    check(same(pin(info),target) && (!h || same(info,h)), 'Inventory identity or revision changed');
    h = info;
    return page;
  };
  for (let i = 0; ; ++i) {
    check(i < maxPages, 'Page budget exhausted, discard incomplete report');
    const p = await read(revision, offset);
    revision = h.revision;
    const entries = [p.owners,p.operations,p.positions];
    const count = entries.reduce((n, rows) => n + rows.length, 0);
    check(count <= limit, 'Oversized page');
    for (const [k, rows] of entries.entries()) {
      if (!rows.length) continue;
      check(section <= k, 'Out-of-order inventory section');
      section = k;
      totals[k] += BigInt(rows.length);
      check(totals[k] <= h.counts[k], 'Inconsistent inventory count');
      for (const row of rows) {
        const owner = text(row.owner);
        if (k === 0) {
          check(!owners.has(owner) && same([...row.staging], staging(owner)), 'Inconsistent staging owner');
          owners.set(owner, record(row,h.fees));
          continue;
        }
        const data = owners.get(owner);
        check(data, 'Missing owner');
        if (k === 2) {
          check(!positions.has(row.id), 'Duplicate position');
          positions.add(row.id);
          data.positions.push({id:row.id, liquidity:row.liquidity, owed:pair(row,'owed')});
          if (row.order) data.orders.push({position:row.id, id:row.order, state:row.state});
          continue;
        }
        const key = owner + '/' + row.id;
        check(!requests.has(key) && row.id > 0n && row.id <= data.high, 'Invalid owner request');
        requests.add(key);
        let open = 0;
        for (const role of ['funding','output','refund']) {
          const leg = row[role];
          check([0,1].includes(leg.asset) && [0,1,2,4,5,6,7,8].includes(leg.state), 'Unsupported inventory leg');
          const line = {id:row.id, route:row.route, role, asset:leg.asset, state:leg.state,
            gross:leg.gross, fee:leg.fee, block:leg.block?.some ?? null};
          if ([1,2,7,8].includes(leg.state)) {
            ++open;
            data.pending.push(line);
          }
          if (leg.state === 5) data.failed.push(line);
        }
        check(row.settled === (open === 0), 'Inconsistent settlement status');
      }
    }
    offset += BigInt(count);
    if (p.next === null) break;
    check(count > 0 && p.next?.some === offset, 'Inventory cursor gap');
  }
  check(same(totals,h.counts), 'Truncated inventory');
  for (const row of owners.values()) {
    check(row.funding === row.pending.filter(x => x.role === 'funding').length, 'Unexplained funding hold');
    const reserved = [0n,0n];
    for (const leg of row.pending) if (leg.role !== 'funding') reserved[leg.asset] += leg.gross;
    check(same(reserved,row.reserved), 'Unexplained owner reservation');
  }
  for (const owner of new Set(probeOwners.map(text))) {
    const sub = staging(owner);
    const x = (await controller('retirement_staging', target.creation, bytes(owner)))?.some;
    check(x && !x.can_clear && x.creation === target.creation && text(x.pool) === target.pool &&
      text(x.owner) === owner && same([...x.staging],sub) && same(pair(x,'ledger').map(text),target.ledgers),
      'Invalid staging observation');
    if (!owners.has(owner)) owners.set(owner,record(null,h.fees));
    owners.get(owner).late = {started:x.started, finished:x.finished,
      tokens:[x.token0,x.token1].map(t => t ? {balance:t.some.balance, fee:t.some.fee} : null)};
  }
  await read(revision,0n);
  return {...h, owners:Object.fromEntries(owners), canClear:false};
}

// Share this one-owner extract with that owner. Never forward the full report.
export function ownerSlip(report, owner) {
  const name = text(owner), item = report.owners[name];
  check(item?.registered && report.canClear === false, 'No original owner account');
  return structuredClone({...pin(report), owner:name, revision:report.revision, fees:report.fees,
    high:item.high, available:item.available, reserved:item.reserved,
    held:!item.canExit || item.funding > 0 || item.pending.length > 0 ||
      item.positions.length > 0 || item.orders.length > 0});
}

export function markdown(report) {
  const lines = ['# Retired pool ' + report.pool, '',
    'Creation ' + report.creation + ', revision ' + report.revision + '. Clearance disabled.',
    'Token amounts in atoms, ordered by ' + report.ledgers.join(' and ') + '.',
    'Inventory ' + report.inventory.join('/') + ' includes protocol ' + report.protocol.join('/') + '.',
    '', '| Owner | Available | Reserved | Dust | Pending | Refused history | LPs | Orders | Staging |',
    '|---|---|---|---|---|---|---|---|---|'];
  for (const [owner,r] of Object.entries(report.owners)) {
    const label = x => x.route === 6 ? 'LP payout' : x.route === 5 ? 'withdrawal' : x.role;
    const status = xs => xs.map(x => '#' + x.id + ' ' + label(x) + ' T' + x.asset + ' ' + x.gross +
      ' (' + ({1:'reserved',2:'sent or unknown',5:'released',7:'fee hold',8:'disputed'})[x.state] + ')').join(', ') || '—';
    const late = r.late ? r.late.tokens.map(t => t?.balance ?? 'unknown').join('/') : 'unobserved';
    lines.push('| ' + [owner + (!r.registered ? ' (staging only)' : !r.canExit ? ' (held)' : ''),
      r.available.join('/'),r.reserved.join('/'),r.dust.join('/'),status(r.pending),status(r.failed),
      r.positions.map(x=>x.id).join(', ') || '—',r.orders.map(x=>x.id).join(', ') || '—',late].join(' | ') + ' |');
  }
  lines.push('', 'Dust is already available. Refusals are historical. Missing staging observations prove nothing.');
  return lines.join('\n') + '\n';
}
