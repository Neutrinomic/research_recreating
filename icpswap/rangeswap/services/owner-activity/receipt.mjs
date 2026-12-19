// Decode only the pool's caller-bound rows. Recovery suggestions name
// methods for review, never a request to submit or replay a transfer.
import {Principal} from '@icp-sdk/core/principal';
import {nat, receipt} from '../../test/wallet/accounting.mjs';

export const U64 = (1n << 64n) - 1n;
export const word = n => nat(n, U64);
export function check(value, why = 'Inconsistent pool receipt') {
  if (!value) throw new Error(why);
}
export function principal(bytes) {
  check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 29, 'Missing principal');
  const p = Principal.fromUint8Array(bytes);
  check(!p.isAnonymous(), 'Anonymous principal');
  return p.toText();
}
export const small = (x, max) => Number.isSafeInteger(x) && x >= 0 && x <= max;
const routes = ['Swap available balance', 'Swap staged tokens', 'Swap by allowance',
  'Deposit staged tokens', 'Deposit by allowance', 'Withdraw available balance', null,
  'Renew full withdrawal'];
const commands = [null, 'Open position', 'Increase liquidity', 'Claim fees', 'Remove liquidity',
  'Approve position transfer', 'Transfer position', 'Place order', 'Cancel order and withdraw',
  'Automatic order exit'];
const decisions = [[2], [1,2,3,4], [1,2,3,4], [1,4,5], [1,4,5], [6], [7], [6]];
const open = state => [1,2,3,7,8].includes(state);

function validateLeg(leg, incoming) {
  const {state, gross, fee, block, execution} = leg;
  check(small(state,8) && (block !== null) === (state === 4));
  if (block !== null) word(block.some);
  if (execution !== null) word(execution.some);
  word(gross);
  word(fee);
  if (state === 0) return check(!gross && !fee && execution === null);
  check(gross > 0n && (gross <= fee) === (state === 6));
  if (incoming) check(state !== 6 && state !== 7);
  if (state === 2 || state === 3) check(execution !== null);
}

function validateStatus(s) {
  const {route, decision, funding, output, refund, subaccount} = s;
  check(small(route,7) && decisions[route].includes(decision));
  check(typeof s.zero_for_one === 'boolean' && typeof s.partial === 'boolean');
  for (const n of [s.requested, s.minimum, s.expires, s.gross, s.used, s.fee]) word(n);
  check(subaccount.length === 0 || (subaccount.length === 32 && [5,6].includes(route)
    && [...subaccount].every(b => small(b,255))));
  validateLeg(funding,true);
  validateLeg(output,false);
  validateLeg(refund,false);
  const funded = route >= 1 && route <= 4;
  check(funded === !!funding.state);
  if (funded) {
    check(funding.gross === s.requested + (route === 3 ? 0n : funding.fee));
    check(decision === 1 ? open(funding.state) : funding.state === (decision === 4 ? 5 : 4));
  }
  if (route === 5 || route === 7) {
    check(output.gross === s.requested && output.gross > output.fee && !refund.state);
    if (route === 7) check(output.state !== 7 && !s.partial && s.minimum === 0n);
  } else if (decision === 2) {
    check(s.used > 0n && s.used <= s.requested && s.fee <= s.used && s.gross >= s.minimum);
    check(output.gross === (route === 0 ? 0n : s.gross));
    check(refund.gross === (route === 0 ? 0n : s.requested - s.used));
  } else if (decision === 3) {
    check(!output.state && refund.gross === s.requested);
  } else if (route !== 6) {
    check(!output.state && !refund.state);
  }
  check(s.settled === ![funding,output,refund].some(l => open(l.state)));
}

function guidance(leg, renewal, policy) {
  const {next} = leg;
  if (!next) return null;
  if (next === 'reconcile') return {
    method: renewal ? 'reconcile_renewal_at' : 'reconcile_at',
    text: 'Outcome unknown. Find the original ledger block and verify it before reconciling. Do not send again.',
  };
  if (next === 'investigate') return {text:'Conflicting ledger evidence. Keep the reservation and contact support.'};
  if (next === 'poll') return {text:'Check this transfer again. Do not send again.'};
  if (!policy.canExit || policy.paused) return {text:'Transfers are restricted. Check pool status before retrying.'};
  if (next === 'resume') return {
    method: renewal ? 'resume_renewal' : 'resume',
    text:'Review the existing reservation before resuming the original request.',
  };
  check(next === 'verifyOriginalFee' && !renewal);
  return leg.execution === null
    ? {method:'resume', alternative:'return_refused',
       text:'Check whether the agreed fee is restored. You may instead review returning the full credit to your pool balance.'}
    : {text:'Fee refused. Wait for the current attempt to finish.'};
}

export function project(item, parties, policy) {
  const {transaction, operation:o} = item;
  const {status:s, op, position, order, automatic} = o;
  check(small(transaction,0xffffffff) && transaction && word(s.id));
  validateStatus(s);
  const renewal = s.route === 7;
  const lp = s.route === 6;
  const other = o.other === null ? null : principal(o.other.some);
  const limit = o.limit === null ? null : o.limit.some;
  check(small(op,9) && lp === !!op && lp === !!word(position) && automatic === (op === 9));
  check(small(o.order_state,255) && (op < 7 || order > 0n));
  check(!other || op === 5 || op === 6);
  check(op !== 6 || other !== null);
  check((op === 7) === (limit !== null) && (limit === null || Number.isInteger(limit)));
  if (!lp) check(!order && !o.order_state);
  // A renewal's outgoing accounting is identical to a withdrawal. Restore
  // its route and disjoint request key before exposing any receipt.
  const base = receipt(renewal ? {...s,route:5} : s, parties);
  const lane = renewal ? (s.zero_for_one ? 1 : 2) : 0;
  const label = op === 5 && !other ? 'Revoke position approval' : (lp ? commands[op] : routes[s.route]);
  const legs = base.legs.map(leg => {
    const advice = guidance(leg,renewal,policy);
    const nextActor = !advice ? null : leg.next === 'investigate' ? 'support'
      : leg.next === 'poll' || leg.execution !== null && leg.next === 'verifyOriginalFee' ? 'pool'
      : advice.method ? 'owner' : 'operator';
    // Never present a generic fee-return choice while the pool is paused.
    const {choices, ...details} = leg;
    return {...details, nextActor, guidance:advice,
      ...(choices && advice?.alternative ? {choices} : {})};
  });
  // In a withdrawal the same asset leaves the pool. LP payouts are
  // identified individually by the two legs and have no swap direction.
  const input = lp ? null : base.input;
  const output = lp || s.route === 3 || s.route === 4 ? null : s.decision === 6 ? input : base.output;
  return {...base, input, output, route:s.route, label, lane, transaction, zeroForOne:s.zero_for_one,
    request: renewal ? {kind:'renewal',id:s.id,ledger:base.input,zeroForOne:s.zero_for_one}
      : {kind:'ordinary',id:s.id},
    created:word(o.created), expires:s.expires, partial:s.partial,
    op, position, order:word(order), orderState:o.order_state, automatic, other, limit, legs};
}
