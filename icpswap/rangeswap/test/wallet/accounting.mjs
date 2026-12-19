export const route = Object.freeze({
  direct: 0, stagedSwap: 1, pullSwap: 2, stagedDeposit: 3, pullDeposit: 4, withdraw: 5,
});

const U64 = (1n << 64n) - 1n;
const minimum = (a, b) => a < b ? a : b;
const maximum = (a, b) => a > b ? a : b;
const staged = r => r === route.stagedSwap || r === route.stagedDeposit;
const pull = r => r === route.pullSwap || r === route.pullDeposit;
const validGrant = (t, expires) => t.allowanceExpires === null || t.allowanceExpires >= expires
  ? t.allowance : 0n;

export function nat(n, bound = null) {
  if (typeof n !== 'bigint' || n < 0n || (bound !== null && n > bound)) {
    throw new RangeError('Expected unsigned BigInt within bounds');
  }
  return n;
}

// Gross in this account is already set aside for delivery. Dust is free credit.
export function payout(gross, fee) {
  nat(gross); nat(fee);
  return gross > fee
    ? {gross, fee, wallet: gross - fee, available: 0n}
    : {gross, fee: 0n, wallet: 0n, available: gross};
}

// A maximum is a funding bound, independent of the current swap liquidity.
// An existing allowance and a freshly purchased one can have different maxima.
export function maxInput(r, token, expires) {
  if (!Object.values(route).includes(r)) throw new RangeError('Unknown route');
  const {wallet, available, fee, allowance, allowanceExpires} = token;
  for (const n of [wallet, available, token.staged, fee, allowance, expires]) nat(n);
  if (allowanceExpires !== null) nat(allowanceExpires, U64);
  let amount = available;
  if (staged(r)) {
    amount = token.staged + maximum(0n, wallet - fee) - (r === route.stagedSwap ? fee : 0n);
  }
  if (pull(r)) {
    if (!token.canApprove) return 0n;
    const grant = minimum(wallet, validGrant(token, expires));
    amount = maximum(grant - fee, wallet - 2n * fee);
  }
  const cap = r === route.withdraw ? U64 : 1_000_000_000_000n;
  amount = minimum(cap, amount);
  return r === route.direct || amount > fee ? amount : 0n;
}

export function funding(r, token, amount, expires) {
  if (!nat(amount) || amount > maxInput(r, token, expires) || (r !== route.direct && amount <= token.fee)) {
    throw new RangeError('Amount outside funding bounds');
  }
  const {fee, allowance} = token;
  const gross = amount + (r === route.stagedSwap || pull(r) ? fee : 0n);
  const topUp = staged(r) ? maximum(0n, gross - token.staged) : 0n;
  const approve = pull(r) && validGrant(token, expires) < gross;
  const upfrontFee = approve || topUp > 0n ? fee : 0n;
  return {
    action: approve ? 'approve' : topUp ? 'stage' : null,
    upfrontFee, topUp, approve: approve ? gross : 0n,
    sweepOrPull: staged(r) || pull(r) ? gross : 0n,
    walletCost: topUp + upfrontFee + (pull(r) ? gross : 0n),
    remainingGrant: pull(r) ? (approve ? 0n : allowance - gross) : allowance,
    credit: r === route.stagedDeposit ? amount - fee : r === route.pullDeposit ? amount : 0n,
    requiredAvailable: staged(r) || pull(r) ? 0n : amount,
  };
}

export function swapPreview(q, opts, outputFee, direct) {
  const {amount, partial = false, slippageBps = 0n, allowZeroMinimum = false} = opts;
  if (typeof partial !== 'boolean') throw new TypeError('Expected a partial-fill choice');
  nat(amount, U64); nat(outputFee); nat(slippageBps, 10_000n);
  if (!nat(q.gross, U64) || !nat(q.used, amount) || nat(q.fee) > q.used || q.residual !== amount - q.used) {
    throw new RangeError('Unavailable or inconsistent quote');
  }
  if (q.used !== amount && !partial) throw new RangeError('Full fill unavailable. Maximum input ' + q.used);
  const min = opts.minimum === undefined ? q.gross * (10_000n - slippageBps) / 10_000n : nat(opts.minimum, q.gross);
  if (min === 0n && allowZeroMinimum !== true) throw new RangeError('Zero minimum requires explicit consent');
  const deliver = gross => direct ? {gross, wallet: 0n, fee: 0n, available: gross} : payout(gross, outputFee);
  return {
    used: q.used, swapFeeIncluded: q.fee, residual: q.residual, expected: deliver(q.gross),
    minimum: min, atMinimum: deliver(min), dustPossible: !direct && min <= outputFee,
  };
}

const decisions = ['absent', 'funding', 'filled', 'refunded', 'refused', 'deposited', 'withdrawal', 'liquidity'];
const states = ['none', 'reserved', 'sent', 'unknown', 'paid', 'released', 'dust', 'feeHold', 'disputed'];

// Ledger block and execution zero are valid. A fee shown on an unsettled
// leg is the authorized fee, not an observed debit.
function receiptLeg(leg, name, ledger, index, destination) {
  const state = states[leg.state];
  const block = leg.block?.some ?? null;
  const execution = leg.execution?.some ?? null;
  const incoming = index === 0;
  if (!state || (state === 'paid') !== (block !== null)
      || (state === 'paid' && leg.gross <= leg.fee)) throw new Error('Invalid receipt');
  let next = null;
  if (state === 'unknown') next = 'reconcile';
  if (state === 'reserved') next = !incoming && execution === null ? 'resume' : 'poll';
  if (state === 'sent') next = 'poll';
  if (state === 'feeHold') next = 'verifyOriginalFee';
  if (state === 'disputed') next = 'investigate';
  return {
    ...(state === 'feeHold' && !incoming && execution === null
      ? {choices: ['verifyOriginalFee', 'reviewFeeReturn']} : {}),
    name, index, ledger, state, block, execution, destination, next, gross: leg.gross, agreedFee: leg.fee,
    chargedFee: state === 'paid' ? leg.fee : 0n,
    confirmedNet: state === 'paid' ? leg.gross - leg.fee : 0n,
    reserved: !incoming && next !== null ? leg.gross : 0n,
    releasedCredit: !incoming && (state === 'released' || state === 'dust') ? leg.gross : 0n,
  };
}

export function receipt(status, {pool, owner, ledger0, ledger1}) {
  const decision = decisions[status.decision];
  if (!status.id && decision === 'absent') return null;
  const lp = status.route === 6 && decision === 'liquidity';
  if (!decision || !status.id || (!lp && !Object.values(route).includes(status.route))) throw new Error('Unknown operation');
  const [input, output] = status.zero_for_one ? [ledger0, ledger1] : [ledger1, ledger0];
  const withdraw = status.route === route.withdraw;
  const destination = {owner, subaccount: [...status.subaccount]};
  const legs = [
    receiptLeg(status.funding, 'funding', input, 0, {owner: pool, subaccount: []}),
    receiptLeg(status.output, lp ? 'token0' : withdraw ? 'withdrawal' : 'output',
      lp ? ledger0 : withdraw ? input : output, 1, destination),
    receiptLeg(status.refund, lp ? 'token1' : 'refund', lp ? ledger1 : input, 2,
      lp ? destination : {owner, subaccount: []}),
  ].filter(leg => leg.state !== 'none');
  if (status.settled && legs.some(l => l.next !== null)) throw new Error('Unresolved leg marked settled');
  return {
    id: status.id, route: status.route, decision, pool, owner, input, output, legs,
    settled: status.settled, requested: status.requested, minimum: status.minimum,
    used: status.used, gross: status.gross, swapFeeIncluded: status.fee,
    availableCredit: status.route === route.direct ? status.gross
      : decision === 'deposited' ? legs[0].confirmedNet : 0n,
  };
}
// Machine-readable suggestions are informational. Never auto-submit, pay,
// approve or retry based on a diagnostic, including a transport failure.
const guidance = new Map([
  ['accepted','status'], ['conflict','inspectOperation'], ['retired','readHistory'],
  ['busy','checkCapacity'], ['insufficient','reviewBalance'], ['policy','checkPoolTerms'],
  ['slippage','preview'], ['not_found','checkPosition'], ['math','reviewAmounts'],
  ['locked','checkOrder'], ['expired','preview'], ['expiry_too_far','reviewExpiry'],
  ['stale_fee','refreshFees'], ['amount_at_or_below_fee','reviewAmountAndFee'],
  ['invalid_amount','reviewAmounts'], ['invalid_subaccount','checkDestination'],
  ['invalid_route','checkRoute'], ['invalid_request_id','readHistory'],
  ['unauthenticated','connectWallet'], ['unconfigured','checkPoolTerms'],
  ['invalid_terms','reviewTerms'], ['refused','inspectOperation'],
]);

export function admissionResult(reply) {
  if (!Number.isInteger(reply?.code) || reply.code < 0 || reply.code > 255
      || typeof reply.reason !== 'string' || (reply.code === 0) !== (reply.reason === 'accepted')) {
    throw new Error('Unrecognized response. Inspect the owner history before acting.');
  }
  for (const key of ['fee0','fee1','high','now']) nat(reply[key], U64);
  return Object.freeze({...reply, next: guidance.get(reply.reason) ?? 'inspectOperation'});
}
