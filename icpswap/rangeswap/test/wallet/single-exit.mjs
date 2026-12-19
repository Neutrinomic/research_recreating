// A withdrawal needs both cached fee fields, but only one live ledger.
// The embedding wallet binds call and ledger to authenticated, fixed actors.
import {Principal} from '@icp-sdk/core/principal';
import {admissionResult, nat, route} from './accounting.mjs';
import {ownerHistory} from './history.mjs';

const U64 = (1n << 64n) - 1n;
const text = raw => Principal.fromUint8Array(raw).toText();
const amount = v => nat(v, U64);

export function singleAssetExit({owner, pool, registry, creation, input, call, ledger, now}) {
  const history = ownerHistory({owner, pool, call});
  const target = pool.toText(), bank = input.toText(), issuer = registry.toText();
  if (!amount(creation) || registry.isAnonymous() || input.isAnonymous() || pool.isAnonymous()
      || new Set([target, bank, issuer]).size !== 3) throw new Error('Invalid original pool binding');
  let generation = 0, current;

  function invalidate() {
    current = undefined;
    return ++generation;
  }
  async function snapshot({id, gross, expires}, v) {
    if (!amount(id) || !amount(gross)) throw new RangeError('Expected positive request ID and gross');
    const [page, terms, m, b] = await Promise.all([
      history.page(U64, 1), call('pool_terms'), call('metadata'), call('balances'),
    ]);
    const asset = [page.ledger0, page.ledger1].indexOf(bank);
    if (asset < 0 || text(m.ledger0) !== page.ledger0 || text(m.ledger1) !== page.ledger1
        || text(terms.registry) !== issuer || terms.creation !== creation || !amount(terms.epoch)) {
      throw new Error('Original pool or ledger changed');
    }
    if (!terms.can_exit || ![0, 1].includes(m.mode)) throw new Error('Exit restricted');
    const available = amount(asset ? b.available1 : b.available0);
    const reserved = amount(asset ? b.reserved1 : b.reserved0);
    if (b.high !== page.high || id <= b.high || terms.next_request !== b.high + 1n) {
      throw new Error('Request number changed. Inspect owner history.');
    }
    if (gross > available || (!terms.remaining && (reserved || gross !== available))) {
      throw new RangeError('Check available credit, pending payouts and exit capacity');
    }
    const fee0 = amount(m.fee0), fee1 = amount(m.fee1), cached = asset ? fee1 : fee0;
    const fee = amount(await ledger(Principal.fromText(bank)).icrc1_fee());
    if (gross <= fee) throw new RangeError('Gross must exceed the current ledger fee');
    const refresh = fee !== cached;
    const retryAt = refresh ? amount(await call('fee_refresh_after')) : 0n;
    const reviewedAt = amount(await now());
    if (generation !== v) throw new Error('Wallet selection changed');
    if (amount(expires) <= reviewedAt || expires - reviewedAt > 3_600_000_000_000n) {
      throw new RangeError('Review expiry must be within one hour');
    }
    return Object.freeze({action: refresh ? 'refreshAssetFee' : 'withdraw', reviewedAt,
      pool: target, registry: issuer, creation, retired: terms.retired, epoch: terms.epoch,
      owner: page.owner, ledger: bank, ledger0: page.ledger0, ledger1: page.ledger1,
      asset, available, reserved, high: page.high, id, expires, fee0, fee1, cached, fee,
      retryAt, gross, net: refresh ? null : gross - fee, destination: page.owner});
  }
  async function review(request) {
    const v = invalidate();
    const plan = await snapshot(request, v);
    if (generation !== v) throw new Error('Wallet selection changed');
    current = plan;
    return plan;
  }
  async function confirm(plan) {
    if (!plan || plan !== current) throw new Error('Stale withdrawal review');
    const v = invalidate();
    const fresh = await snapshot(plan, v);
    if (generation !== v || fresh.reviewedAt < plan.reviewedAt ||
        Object.keys(plan).some(k => k !== 'reviewedAt' && fresh[k] !== plan[k])) {
      throw new Error('Withdrawal details changed. Review again.');
    }
    if (plan.action === 'refreshAssetFee') {
      if (fresh.reviewedAt < plan.retryAt) throw new Error('Fee refresh is cooling down');
      const accepted = await call('request_asset_fee_refresh', plan.asset);
      return {accepted: accepted === true, next: 'review', pool: target, ledger: bank};
    }
    const result = await call('submit_detailed', {id: plan.id, route: route.withdraw,
      zero_for_one: plan.asset === 0, amount: plan.gross, minimum: 0n, partial: false,
      fee0: plan.fee0, fee1: plan.fee1, expires: plan.expires, subaccount: []});
    return admissionResult(result);
  }
  return {review, confirm, invalidate, lookup: history.lookup};
}
