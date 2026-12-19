import {Principal} from '@icp-sdk/core/principal';
import {isDeepStrictEqual as same} from 'node:util';
import {admissionResult, nat, route} from '../../test/wallet/accounting.mjs';
import {fundingWallet} from '../../test/wallet/funding.mjs';
import {bindJournal} from '../../test/wallet/funding-journal.mjs';
export {openFundingJournal} from '../../test/wallet/funding-journal.mjs';
export {pair, formatAmount} from '../../test/wallet/prices.mjs';
export {route};

const text = bytes => Principal.fromUint8Array(bytes).toText();
const u64 = (1n << 64n) - 1n;
const pull = [route.pullSwap, route.pullDeposit];
const stage = [route.stagedSwap, route.stagedDeposit];
const check = (condition, message) => { if (!condition) throw new Error(message); };
const account = owner => ({owner, subaccount: []});

// Resolve from a trusted deployment record, never from a proposed transaction.
// All reads are scoped to this network by the host. The generated registry and
// pool readers take the pinned principal as their first argument.
function pin({network, registry, pool, creation, pair, poolHash}, input) {
  const tokens = [pair.ledger0.toText(), pair.ledger1.toText()];
  const i = tokens.indexOf(input.toText());
  check(i >= 0, 'Ledger outside this pool');
  const ids = [...tokens, registry.toText(), pool.toText()];
  check(typeof network === 'string' && network.trim() && nat(creation, u64) > 0n
      && new Set(ids).size === 4 && ids.every(id => !['2vxsx-fae','aaaaa-aa'].includes(id))
      && tokens[0] < tokens[1] && /^[a-f0-9]{64}$/.test(poolHash), 'Invalid deployment pins');
  return Object.freeze({network, registry: ids[2], pool: ids[3], creation, poolHash,
    ledger0: tokens[0], ledger1: tokens[1], tier: pair.feePpm, spacing: pair.spacing,
    input: tokens[i], index: i});
}

async function identity(options, p) {
  const {registryCall, registry, pool, call, pair} = options;
  const entry = (await registryCall(registry, 'pool_by_creation', p.creation))?.some;
  const current = (await registryCall(registry, 'get_pool', pair.ledger0.toUint8Array(),
    pair.ledger1.toUint8Array(), p.tier))?.some;
  check(entry?.phase === 3 && same(current, entry) && entry.creation === p.creation
    && text(entry.id) === p.pool && text(entry.ledger0) === p.ledger0 && text(entry.ledger1) === p.ledger1
    && entry.tier === p.tier && entry.spacing === p.spacing
    && Buffer.from(entry.hash).toString('hex') === p.poolHash, 'Inactive or different registry creation');
  const meta = await call(pool, 'metadata');
  const terms = await call(pool, 'pool_terms');
  check(text(meta.ledger0) === p.ledger0 && text(meta.ledger1) === p.ledger1
    && text(terms.registry) === p.registry && terms.creation === p.creation && terms.retired === false
    && text(terms.creator) === text(entry.creator) && terms.fee_ppm === p.tier && terms.spacing === p.spacing,
    'Original pool identity changed');
  return {creator: text(entry.creator), epoch: terms.epoch, mode: meta.mode, canDeposit: terms.can_deposit,
    fee0: nat(meta.fee0, u64), fee1: nat(meta.fee1, u64)};
}

// Operator observation only. The ledger label is never persisted as a market
// setting. A subsequent change of route needs a new, owner-specific preview.
export async function reviewStandard(options, input) {
  const p = pin(options, input);
  const first = await identity(options, p);
  const ledger = options.ledger(Principal.fromText(p.input));
  const standards = await ledger.icrc1_supported_standards();
  check(Array.isArray(standards) && standards.every(s => typeof s?.name === 'string'
    && typeof s.url === 'string'), 'Malformed supported standards');
  const names = Object.freeze(standards.map(s => s.name));
  check(names.includes('ICRC-1'), 'Missing ICRC-1 staging support');
  const fee = nat(await ledger.icrc1_fee(), u64);
  const decimals = await ledger.icrc1_decimals();
  check(Number.isInteger(decimals) && decimals >= 0 && decimals <= 255
      && 10n ** BigInt(decimals) === options.pair['scale' + p.index], 'Ledger decimals changed');
  const registered = (await options.registryCall(options.registry, 'token_fee', input.toUint8Array()))?.some;
  check(same(first, await identity(options, p)) && same(p, pin(options, input)), 'Market changed during review');
  const cached = first['fee' + p.index];
  const feesMatch = fee === cached && fee === registered;
  const supportsPull = names.includes('ICRC-2');
  return Object.freeze({...p, ...first, names, fee, registered, cached, feesMatch, decimals,
    supportsPull, routes: Object.freeze(supportsPull ? [...stage, ...pull] : [...stage]),
    mutationRequired: false});
}

// A single signer and private funding journal cover the original pool across
// reconnects. A second journal scope guards the separate pool admission call.
export function standardWallet(options) {
  const pins = Object.freeze({...options, pair: Object.freeze({...options.pair})});
  const {network, owner, pool, pair, ledger, journal, now, call, session, readVerifiedBlock} = pins;
  const scope = {network, owner: owner.toText(), pool: pool.toText()};
  const locked = bindJournal(journal, {...scope, method: 'submit_detailed'});
  let current, busy = false, confirming;
  const signed = () => {
    const active = session();
    check(active.network === network && active.owner.toText() === scope.owner, 'Wallet or network changed');
  };
  const page = async after => {
    signed();
    const result = await call(pool, 'operation_page', after, 1);
    signed();
    check(text(result.pool) === scope.pool && text(result.owner) === scope.owner
      && text(result.ledger0) === pair.ledger0.toText() && text(result.ledger1) === pair.ledger1.toText(),
      'Owner history identity mismatch');
    return result;
  };
  async function observe(input) {
    signed();
    const review = await reviewStandard(pins, input);
    const capacity = await call(pool, 'admission_capacity');
    const history = await page(0n);
    const grant = review.supportsPull
      ? await ledger(input).icrc2_allowance({account: account(owner), spender: account(pool)}) : null;
    signed();
    if (review.supportsPull) {
      check(Array.isArray(grant?.expires_at) && grant.expires_at.length <= 1, 'Invalid allowance expiry');
      nat(grant.allowance);
      if (grant.expires_at.length) nat(grant.expires_at[0], u64);
    }
    return Object.freeze({...review, owner: scope.owner, spender: scope.pool, spenderSubaccount: null,
      allowance: grant?.allowance ?? null, allowanceExpires: grant?.expires_at[0] ?? null,
      pending: capacity.pending, high: history.high});
  }
  function ready(view) {
    check(view.feesMatch, 'Ledger, registry or pool fee changed');
    check(view.canDeposit && view.pending === 0, 'Restricted pool or unresolved inbound funding');
    check(!locked.pending() && !wallet.pendingFunding(), 'Resolve the previous uncertain call first');
  }
  // Existing wallet code performs this clock read after its own pre-sign
  // checks. Compare the original reviewed grant, fee and identity again.
  async function clock() {
    if (confirming) {
      const fresh = await observe(Principal.fromText(confirming.market.input));
      ready(fresh);
      check(same(fresh, confirming.market), 'Standard, allowance or pool terms changed');
    }
    const timestamp = await now();
    signed();
    return timestamp;
  }
  const wallet = fundingWallet({network, owner, pool, journal, readVerifiedBlock, now: clock,
    expectedPair: pins.pair,
    ledger(id) {
      signed();
      const actor = ledger(id);
      return new Proxy({}, {get(_, key) {
        return (...args) => { signed(); return actor[key](...args); };
      }});
    },
    async call(method, ...args) {
      signed();
      if (method !== 'submit_detailed') return call(pool, method, ...args);
      const [intent] = args;
      check(confirming?.plan.intent === intent && confirming.action === 'submit', 'Missing signed request');
      locked.reserve(confirming.revision, {...scope, id: intent.id, intent, market: confirming.market,
        gross: confirming.plan.budget.sweepOrPull});
      const result = admissionResult(await call(pool, method, intent));
      locked.finish(intent.id, {state: result.code ? 'refused' : 'admitted', block: null});
      return result;
    },
  });
  async function inspect(input) {
    const market = await observe(input);
    const view = await wallet.read();
    signed();
    return Object.freeze({market, view, walletPending: wallet.pendingFunding(), submissionPending: locked.pending()});
  }
  async function preview(request) {
    check(!busy, 'Busy wallet');
    busy = true;
    current = null;
    try {
      const args = {...request, input: Principal.fromText(request.input.toText())};
      const market = await observe(args.input);
      ready(market);
      check(market.routes.includes(args.route), 'Choose a supported funding route');
      check(!locked.get(args.id), 'Request already submitted');
      const revision = locked.revision();
      const plan = await wallet.preview(args);
      const token = plan.view.tokens[market.index];
      check(plan.input === market.input && plan.spender === market.pool && plan.view.high === market.high
        && market.epoch === plan.view.policy.epoch && plan.intent.fee0 === market.fee0 && plan.intent.fee1 === market.fee1
        && token.canApprove === market.supportsPull && token.allowance === (market.allowance ?? 0n)
        && token.allowanceExpires === market.allowanceExpires, 'Funding changed during preview');
      const earlier = wallet.fundingStatus(plan.intent.id);
      if (earlier) check(earlier.state === 'confirmed' && same(earlier.intent, plan.intent)
        && !plan.budget.action, 'Existing wallet instruction must keep its original terms');
      const action = plan.budget.action ?? 'submit';
      current = Object.freeze({market, action, plan, revision});
      return current;
    } finally { busy = false; }
  }
  async function confirm(proposal, action) {
    check(!busy && proposal && proposal === current, 'Stale or unknown preview');
    current = null;
    check(proposal.action === action, 'Explicit consent required for the displayed action');
    busy = true;
    confirming = proposal;
    try {
      signed();
      if (action === 'submit') return await wallet.submitDetailed(proposal.plan);
      const block = await wallet.fund(proposal.plan);
      return {action, block, next: 'preview'};
    } finally { busy = false; confirming = null; }
  }
  // A matching original owner row proves that the ID was consumed. This
  // closes only the admission marker, never the ledger transfer itself.
  async function inspectSubmission() {
    signed();
    const row = locked.pending();
    if (!row) return null;
    const {id, intent, market} = row;
    const original = pin(pins, intent.zero_for_one ? pair.ledger0 : pair.ledger1);
    check(Object.entries(original).every(([k, v]) => market[k] === v), 'Deployment pins changed');
    const terms = await call(pool, 'pool_terms');
    check(text(terms.registry) === original.registry && terms.creation === original.creation,
      'Original creation changed');
    const history = await page(id - 1n);
    const s = history.rows[0]?.status;
    if (s?.id !== id) return {state: 'uncertain', id, intent};
    check(s.requested === intent.amount && s.minimum === intent.minimum
      && s.route === intent.route && s.zero_for_one === intent.zero_for_one && s.partial === intent.partial
      && s.expires === intent.expires && s.subaccount.length === 0 && s.funding.gross === row.gross
      && s.funding.fee === market.fee, 'Conflicting owner operation');
    locked.finish(id, {state: 'admitted', block: null});
    return {state: 'admitted', id, status: s};
  }
  return Object.freeze({inspect, preview, confirm, inspectSubmission,
    pendingSubmission: () => { signed(); return locked.pending(); },
    fundingStatus: id => { signed(); return wallet.fundingStatus(id); },
    reconcileFunding: (id, index) => { signed(); return wallet.reconcileFunding(id, index); },
    status: async id => { await page(0n); return wallet.status(id); }});
}
