import {Principal} from '@icp-sdk/core/principal';
import {nat, receipt} from './accounting.mjs';

const U64 = (1n << 64n) - 1n;
const text = bytes => Principal.fromUint8Array(bytes).toText();
const routes = ['Swap available balance', 'Swap staged tokens', 'Swap by allowance',
  'Deposit staged tokens', 'Deposit by allowance', 'Withdraw available balance'];
const liquidity = [null, 'Open position', 'Increase liquidity', 'Claim fees', 'Remove liquidity',
  'Approve position transfer', 'Transfer position', 'Place order',
  'Cancel order and withdraw liquidity', 'Automatic order exit'];
const actions = {
  poll: 'Check the operation again',
  reconcile: 'Reconcile the original transfer against ledger evidence',
  resume: 'Resume this operation when payouts are enabled',
  verifyOriginalFee: 'Resume if the agreed fee is restored, or review returning the full credit to the pool before a new withdrawal',
  investigate: 'Investigate the conflicting ledger evidence before taking action',
};

function describe(row, parties) {
  const {status, op, position, order, automatic} = row;
  const lp = status.route === 6;
  const other = row.other === null ? null : text(row.other.some);
  const limit = row.limit?.some ?? null;
  if (lp !== (status.decision === 7) || lp !== (op !== 0) || lp !== (position > 0n)
      || automatic !== (op === 9) || (op >= 7 && !order) || (op === 6 && !other)
      || (op === 7) !== (limit !== null) || (other && op !== 5 && op !== 6)) {
    throw new Error('Inconsistent operation details');
  }
  const label = op === 5 && !other ? 'Revoke position approval'
    : lp ? liquidity[op] : routes[status.route];
  if (!label) throw new Error('Unknown operation type');
  const details = receipt(status, parties);
  return {
    ...details, label, created: row.created, op, position, order, orderState: row.order_state,
    other, limit, automatic,
    legs: details.legs.map(leg => ({...leg, nextAction: leg.next ? actions[leg.next] : null})),
  };
}

// Bind a generated caller to one signed owner and one pool. Drop this reader
// when switching accounts or networks. These helpers issue queries only.
export function ownerHistory({owner, pool, call}) {
  if (owner.isAnonymous() || owner.toText() === pool.toText()) {
    throw new Error('Connect a distinct signed wallet');
  }
  async function page(after = 0n, limit = 16) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new RangeError('Invalid page size');
    const data = await call('operation_page', nat(after, U64), limit);
    const parties = {owner: text(data.owner), pool: text(data.pool),
      ledger0: text(data.ledger0), ledger1: text(data.ledger1)};
    if (parties.owner !== owner.toText() || parties.pool !== pool.toText()
        || parties.ledger0 === parties.ledger1) throw new Error('Wallet or pool mismatch');
    const high = nat(data.high, U64);
    const next = data.next?.some ?? null;
    let cursor = after;
    const rows = data.rows.map(row => {
      const id = nat(row.status.id, high);
      if (id <= cursor) throw new Error('History is out of order');
      cursor = id;
      return describe(row, parties);
    });
    if (rows.length > limit || (cursor < high && rows.length !== limit)
        || next !== (cursor < high ? cursor : null)) throw new Error('Invalid continuation');
    return {...parties, high, next, rows};
  }

  async function lookup(id) {
    if (!nat(id, U64)) throw new RangeError('Expected a positive request number');
    const {high, rows} = await page(id - 1n, 1);
    // Admission can skip request numbers. A later receipt is never evidence
    // for the missing number, even when both operations have identical terms.
    return rows[0]?.id === id ? {state: 'found', id, high, entry: rows[0]}
      : {state: 'missing', id, high};
  }
  return {page, lookup};
}
