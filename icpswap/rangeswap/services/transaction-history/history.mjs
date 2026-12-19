// Trusted local operator view. All reads are synchronous local receiver
// reads. Never call sync(), prepare(), a ledger or a transport from here.
import {Principal} from '@icp-sdk/core/principal';

const PRIVATE = '[Private RangeSwap history]';
const redacted = () => PRIVATE;
const inspect = Symbol.for('nodejs.util.inspect.custom');

// Prevent accidental default JSON and Node console disclosure, including
// when a nested row or leg is logged separately. The host still controls
// access to explicit fields and their rendering.
function protect(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) protect(child);
  Object.defineProperties(value, {toJSON: {value: redacted}, [inspect]: {value: redacted}});
  return Object.freeze(value);
}

const count = n => Number.isSafeInteger(n) && n >= 0;
const amount = n => typeof n === 'bigint' && n >= 0n && n < (1n << 64n);
function requireValue(ok) {
  if (!ok) throw Error('Inconsistent local history');
}
function principal(value) {
  const p = typeof value === 'string' ? Principal.fromText(value)
    : Principal.fromUint8Array(Uint8Array.from(value?.toUint8Array?.() ?? value));
  requireValue(p.toUint8Array().length > 0);
  return p.toText();
}

const actions = {
  local: ['Local copy only', 'Run receiver.sync() once to check the retained pool history.'],
  stale: ['Progress may have changed', 'Discard the old observation and check this receiver again.'],
  reconcile: ['Reconcile acknowledgement',
    'Verify the pool and journal. Retry receiver.sync() to compare the saved page and repeat the exact acknowledgement. Never resend a ledger payment.'],
  paused: ['Dispatch paused',
    'Wait for dispatch to resume. Retry receiver.sync() on this journal to confirm any saved page.'],
  prepare: ['Historical index incomplete',
    'Call receiver.prepare() once to scan up to 100 older slots, then resume receiver.sync().'],
  copying: ['Copying retained history',
    'Continue receiver.sync() from this journal even if another consumer cleared the pending list.'],
  poll: ['Page acknowledged',
    'Run receiver.sync() again. The pool counters were sampled before this acknowledgement.'],
  caught_up: ['Caught up at last read',
    'Poll later. Unsettled transfers can complete after this read. Check open obligations for unresolved payments.'],
  inspect: ['Review source and journal',
    'Verify the pool, creation, ledger pair and local checkpoint before continuing. Preserve this journal and rebuild a separate copy from retained history if needed.'],
  unavailable: ['History unavailable',
    'Check controller identity, archive key, directory permissions and journal integrity. Preserve the existing journal.'],
  invalid: ['Check the search',
    'Use a valid principal, a positive position or transaction ID, a saved cursor and a limit of 1 to 100.'],
};

function result(code, fields = {}) {
  const [title, next] = actions[code];
  return protect({code, title, next, ...fields});
}

function localStatus(receiver) {
  const {saved, confirmed} = receiver.status();
  requireValue(count(saved) && count(confirmed) && saved >= confirmed && saved - confirmed <= 100);
  return {saved, confirmed, awaitingConfirmation: saved - confirmed};
}

function progress(receiver, last) {
  const local = localStatus(receiver);
  const {saved, confirmed, awaitingConfirmation} = local;
  if (!last || saved !== last.saved || confirmed !== last.confirmed) {
    return result(awaitingConfirmation ? 'reconcile' : last ? 'stale' : 'local', {local, source: null});
  }
  const {completed, visible, acknowledged, pending, unscanned, paused} = last.source ?? {};
  if (![completed, visible, acknowledged, pending, unscanned].every(count) ||
      typeof paused !== 'boolean' || visible > completed || visible < saved ||
      acknowledged > visible || pending + acknowledged !== completed ||
      !unscanned && visible !== completed || paused !== (last.outcome === 'paused')) {
    return result('inspect', {local, source: null});
  }

  // This is the pool's global sample. It cannot say which individual
  // records were acknowledged, or what another consumer has copied.
  const source = {completed, visible, acknowledged, pending, unscanned, paused,
    timing: 'Pool counters at read, before any acknowledgement',
    explanation: 'Pending counts settled records awaiting export acknowledgement. It excludes unresolved ledger payments.'};
  const fields = {local, source, remainingAtRead: completed - saved};
  if (paused) return result('paused', fields);
  if (awaitingConfirmation) return result('reconcile', fields);
  if (last.outcome === 'confirmed') return result(visible > saved ? 'copying' : 'poll', fields);
  if (last.outcome === 'prepare' && unscanned) return result('prepare', fields);
  if (last.outcome === 'caught_up' && saved === completed && !unscanned && !pending)
    return result('caught_up', fields);
  return result('inspect', fields);
}

const token = side => 'Token ' + side;
const routes = ['Pool balance swap', 'Staged swap', 'Allowance swap', 'Staged deposit',
  'Allowance deposit', 'Withdrawal', 'Liquidity', 'Renewed withdrawal'];
const decisions = {2: 'Filled', 3: 'Refunded', 4: 'Funding refused', 5: 'Deposited', 6: 'Withdrawal paid'};
const operations = [null, 'Open position', 'Increase liquidity', 'Claim fees', 'Reduce liquidity',
  'Approve position transfer', 'Transfer position', 'Place order', 'Cancel order', 'Automatic order exit'];
const orderStates = ['None', 'Resting', 'Selected', 'Filled', 'Cancelled', 'Executing', 'Failed', 'Disabled'];

function payment(leg, index, lp) {
  const {asset, state, gross, fee, net, kept, fee_refusals: refusals} = leg;
  const funding = index === 0;
  if (state === 0) {
    requireValue(!gross && !net && !kept && leg.block === null);
    return null;
  }
  requireValue([0, 1].includes(asset) && [gross, fee, net, kept].every(amount) &&
    gross > 0n && count(refusals) && [4, 5, 6].includes(state));
  const role = funding ? 'Funding' : lp ? 'Position payout' : index === 1 ? 'Output' : 'Refund';
  const base = {role, asset, token: token(asset), gross, quotedFee: fee, feeRefusals: refusals};
  if (state === 4) {
    const block = leg.block?.some;
    requireValue(amount(block) && gross > fee && net === gross - fee && kept === 0n);
    return {...base, status: 'Paid', block, chargedFee: fee, net, kept,
      detail: net + ' net, ' + fee + ' ledger fee, block ' + block};
  }
  requireValue(leg.block === null && net === 0n && kept === (funding ? 0n : gross));
  const unpaid = {...base, block: null, chargedFee: 0n, net, kept};
  if (funding) {
    requireValue(state === 5);
    return {...unpaid, status: 'Funding refused',
      detail: 'No pool credit. Check the original wallet or staging balance.'};
  }
  requireValue(state !== 6 || gross <= fee);
  const reason = state === 6 ? 'At or below the ledger fee'
    : refusals ? 'Returned after a fee refusal' : 'Transfer refused';
  return {...unpaid, status: 'Kept in pool',
    detail: reason + '. ' + gross + ' credited to pool balance at settlement. No fee charged.'};
}

function quantity(limbs) {
  requireValue(limbs.length === 2 && limbs.every(amount));
  return limbs[0] + (limbs[1] << 64n);
}

function position(lp) {
  const snapshot = lp.commit?.some;
  requireValue(amount(lp.position) && lp.position > 0n && operations[lp.op] && lp.automatic === (lp.op === 9));
  const account = [5, 6].includes(lp.op) ? principal(lp.other) : null;
  const revoked = lp.op === 5 && account === Principal.anonymous().toText();
  const operation = revoked ? 'Revoke position approval' : operations[lp.op];
  const order = lp.order ? {id: lp.order, status: orderStates[lp.order_state] ?? 'Unknown'} : null;
  return {id: lp.position, operation, automatic: lp.automatic, order,
    delegate: lp.op === 5 && !revoked ? account : null, recipient: lp.op === 6 ? account : null,
    ownerAtDecision: snapshot ? principal(snapshot.owner) : null,
    detail: snapshot ? {
      lower: snapshot.lower, upper: snapshot.upper, before: quantity(snapshot.before),
      after: quantity(snapshot.after), approvalVersion: snapshot.approval_version,
      principal: [snapshot.principal0, snapshot.principal1],
      income: [snapshot.income0, snapshot.income1],
      orderLimit: order ? snapshot.limit : null,
      orderInput: snapshot.order_input?.some
        ? [snapshot.order_input.some.amount0, snapshot.order_input.some.amount1] : null,
    } : null,
    notice: snapshot ? null : 'Position owner, size and amount breakdown were not recorded at decision.'};
}

function historyRow(row, confirmed) {
  const {sequence, transaction, record: r} = row;
  requireValue(count(sequence) && sequence && count(transaction) && transaction &&
    amount(r.id) && r.id && routes[r.route] && (r.route === 6) === (r.decision === 7));
  const actor = principal(r.owner);
  const lp = r.route === 6 ? position(r.liquidity.some) : null;
  const operation = lp?.operation ?? routes[r.route];
  const payments = [r.funding, r.output, r.refund].map((leg, i) => payment(leg, i, lp)).filter(Boolean);
  const side = r.zero_for_one ? 0 : 1;
  const market = r.market?.some;
  const swap = [2, 3].includes(r.decision) ? {
    input: token(side), output: token(1 - side), requested: r.requested, used: r.used,
    unspent: r.residual, grossOutput: r.gross, swapFee: r.fee, minimumGross: r.minimum,
    delivery: r.route === 0 ? 'Pool balance' : 'See payment legs',
  } : null;
  const decision = lp ? 'Position operation committed'
    : r.decision === 6 && r.output.kept ? 'Withdrawal kept in pool'
    : r.decision === 3 && r.refund.kept ? 'Refund kept in pool' : decisions[r.decision];
  requireValue(decision);
  return {sequence, transaction, request: r.id, namespace: r.route === 7 ? 'Renewal on ' + token(side) : 'Ordinary',
    actor, actorRole: lp?.automatic ? 'Position beneficiary' : 'Caller',
    ownerAtDecision: lp ? lp.ownerAtDecision : actor, position: lp,
    operation, decision, createdNs: r.created, swap, payments,
    acknowledgement: sequence <= confirmed ? 'Confirmed by this receiver' : 'Saved, awaiting confirmation',
    marketTick: market?.tick ?? null,
    marketNotice: market ? null : 'Decision price was not recorded. Do not substitute the current price.'};
}

function page(receiver, {after = 0, limit = 25, actor, owner, position: id} = {}) {
  const {saved, confirmed} = localStatus(receiver);
  if (!count(after) || after > saved || !count(limit) || limit < 1 || limit > 100 ||
      id !== undefined && (!amount(id) || id === 0n)) return result('invalid');
  let who, holder;
  try {
    who = actor === undefined ? null : principal(actor);
    holder = owner === undefined ? null : principal(owner);
  } catch { return result('invalid'); }
  const rows = receiver.page(after, limit);
  requireValue(rows.length === Math.min(limit, saved - after));
  const selected = [];
  let unknownOwners = 0;
  for (const [i, row] of rows.entries()) {
    requireValue(row.sequence === after + i + 1);
    const item = historyRow(row, confirmed);
    if (who && item.actor !== who || id !== undefined && item.position?.id !== id) continue;
    if (holder && !item.ownerAtDecision) unknownOwners++;
    if (holder && item.ownerAtDecision !== holder) continue;
    selected.push(item);
  }
  const next = after + rows.length;
  return protect({code: 'page', rows: selected, unknownOwners,
    nextAfter: next < saved ? next : null, scanned: rows.length, saved});
}

function safe(read) {
  try { return read(); } catch { return result('unavailable'); }
}

export function transactionHistory(receiver) {
  return Object.freeze({
    progress: last => safe(() => progress(receiver, last)),
    page: options => safe(() => page(receiver, options)),
    lookup: transaction => safe(() => {
      if (!count(transaction) || transaction === 0) return result('invalid');
      const {confirmed, saved} = localStatus(receiver);
      const row = receiver.lookup(transaction);
      if (!row) return protect({code: 'missing', next: 'Check the original pool and transaction ID. Sync retained history and check open obligations if settlement is pending.'});
      requireValue(row.transaction === transaction && row.sequence <= saved);
      return protect({code: 'found', row: historyRow(row, confirmed)});
    }),
  });
}
