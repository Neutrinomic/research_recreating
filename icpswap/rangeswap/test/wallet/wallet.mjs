import {Principal} from '@icp-sdk/core/principal';
import {admissionResult, funding, nat, payout, receipt, route, swapPreview} from './accounting.mjs';
import {parseAmount, priceRatio} from './prices.mjs';

const principal = text => Principal.fromText(text);
const ledgerText = bytes => Principal.fromUint8Array(bytes).toText();
const account = (owner, sub) => ({owner: principal(owner), subaccount: sub ? [Uint8Array.from(sub)] : []});
const U64 = (1n << 64n) - 1n;

function freeze(data) {
  if (data && typeof data === 'object' && !Object.isFrozen(data)) {
    Object.values(data).forEach(freeze);
    Object.freeze(data);
  }
  return data;
}

function allowed({mode, policy}, r) {
  const canAct = policy ? (r === route.withdraw ? policy.can_exit : policy.can_deposit)
    : mode === 0 || (mode === 1 && r === route.withdraw);
  if (!canAct) throw new Error('Pool policy restricts this route');
  if (policy?.remaining === 0n && r !== route.withdraw) throw new Error('Pool admission limit reached');
}

function validateTime(expires, now) {
  if (nat(expires, U64) <= nat(now, U64) || expires > now + 3_600_000_000_000n) {
    throw new RangeError('Expiry must be within one hour');
  }
}

function signedResult(response) {
  if (typeof response?.Ok !== 'bigint') {
    throw new Error('Check ledger state before another request', {cause: response});
  }
  return response.Ok;
}

// Never infer readiness from a display symbol or an existing registry row.
export async function resolvePool(registryCall, pair) {
  const result = await registryCall('get_pool', pair.ledger0.toUint8Array(), pair.ledger1.toUint8Array(), pair.feePpm);
  if (result === null) return {state: 'absent'};
  const entry = result.some;
  const state = [null, null, 'activating', 'active', 'retiring', 'retired'][entry.phase];
  if (!state || ledgerText(entry.ledger0) !== pair.ledger0.toText() || ledgerText(entry.ledger1) !== pair.ledger1.toText()
      || entry.tier !== pair.feePpm || entry.spacing !== pair.spacing) throw new Error('Registry pair mismatch');
  return {state, pool: Principal.fromUint8Array(entry.id), creation: entry.creation, pair};
}

// The embedding app pins both actor factories to this wallet's identity.
// Invalidate the instance whenever the account, network or unsigned terms change.
export function wallet({owner, pool, call, ledger, now, poolTerms = true, strictQuotes = true, expectedPair}) {
  owner = owner.toText();
  pool = pool.toText();
  if (owner === pool || principal(owner).isAnonymous()) throw new Error('Connect a distinct signed wallet');
  const bytes = principal(owner).toUint8Array();
  const sub = Array(32).fill(0);
  [bytes.length, ...bytes].forEach((b, i) => { sub[i] = b; });
  const parties = m => ({owner, pool, ledger0: ledgerText(m.ledger0), ledger1: ledgerText(m.ledger1)});
  const funded = new WeakSet();
  let version = 0, current, latestView;

  function invalidate() {
    current = null;
    latestView = null;
    return ++version;
  }
  function check(v) {
    if (v !== version) throw new Error('Stale wallet selection or preview');
  }
  async function asset(id, cachedFee, available, reserved) {
    const l = ledger(principal(id));
    const [name, symbol, decimals, fee, wallet, staged, standards] = await Promise.all([
      l.icrc1_name(), l.icrc1_symbol(), l.icrc1_decimals(), l.icrc1_fee(),
      l.icrc1_balance_of(account(owner)), l.icrc1_balance_of(account(pool, sub)), l.icrc1_supported_standards(),
    ]);
    const canApprove = standards.some(s => s.name === 'ICRC-2');
    const grant = canApprove && await l.icrc2_allowance({account: account(owner), spender: account(pool)});
    return {
      id, name, symbol, decimals, fee, cachedFee, wallet, staged, available, reserved, canApprove,
      allowance: grant ? grant.allowance : 0n, allowanceExpires: grant ? grant.expires_at[0] ?? null : null,
    };
  }
  async function identify() {
    const [m, staging] = await Promise.all([call('metadata'), call('staging_subaccount')]);
    if (staging.length !== 32 || sub.some((byte, i) => byte !== staging[i])) throw new Error('Wallet mismatch');
    return m;
  }
  async function read() {
    const v = version;
    const [m, b, terms] = await Promise.all([identify(), call('balances'), poolTerms ? call('pool_terms') : null]);
    const ids = parties(m);
    if (ids.ledger0 === ids.ledger1) throw new Error('Unconfigured pool');
    if (expectedPair && (ids.ledger0 !== expectedPair.ledger0.toText() || ids.ledger1 !== expectedPair.ledger1.toText()
        || terms?.fee_ppm !== expectedPair.feePpm || terms?.spacing !== expectedPair.spacing)) {
      throw new Error('Pool identity changed');
    }
    const tokens = await Promise.all([
      asset(ids.ledger0, m.fee0, b.available0, b.reserved0),
      asset(ids.ledger1, m.fee1, b.available1, b.reserved1),
    ]);
    check(v);
    if (expectedPair && tokens.some((t, i) => 10n ** BigInt(t.decimals) !== expectedPair['scale' + i])) {
      throw new Error('Token decimals changed');
    }
    const policy = terms && {can_deposit: terms.can_deposit, can_exit: terms.can_exit, epoch: terms.epoch,
      retired: terms.retired, remaining: terms.remaining, feePpm: terms.fee_ppm, spacing: terms.spacing,
      active: [...terms.active], orders: terms.orders};
    const view = freeze({...ids, staging: sub, tokens, policy, high: b.high, mode: m.mode, tick: m.tick, sqrt: [...m.sqrt]});
    latestView = view;
    return view;
  }
  function tokenIndex(view, input) {
    const i = view.tokens.findIndex(t => t.id === input.toText());
    if (i === -1) throw new Error('Wrong ledger for this pool');
    return i;
  }

  function verifyFees(view) {
    const fees = view.tokens.filter(t => t.fee !== t.cachedFee)
      .map(t => ({ledger: t.id, cached: t.cachedFee, current: t.fee}));
    if (fees.length) throw Object.assign(new Error('Ledger fee changed. Refresh fees and review a new plan.'),
      {code: 'stale_fee', next: 'refreshFees', fees: freeze(fees)});
  }
  async function refreshFees() {
    const v = invalidate();
    await identify();
    check(v);
    const accepted = await call('request_fee_refresh');
    check(v);
    const view = await read();
    check(v);
    const current = view.tokens.every(t => t.fee === t.cachedFee);
    return freeze({accepted, current, view, next: current ? 'preview' : 'checkFeesLater'});
  }

  async function quote(zeroForOne, amount, partial) {
    if (partial || !strictQuotes) return call('quote', zeroForOne, amount);
    const result = await call('quote_for_all', zeroForOne, amount);
    if (result.code === 0 && result.quote?.some) return result.quote.some;
    const maximum = result.maximum?.some;
    const reason = maximum !== undefined ? 'capacity' : result.code === 6 ? 'policy'
      : result.code === 7 ? 'no_output' : 'invalid_amount';
    const message = maximum !== undefined ? 'Maximum input ' + maximum + ' atoms. Review a new amount or allow partial fills.'
      : reason === 'policy' ? 'Pool policy prevents this quote.' : 'No executable quote for this amount.';
    throw Object.assign(new Error(message), {code: reason, maximum, next: 'preview'});
  }

  async function preview(options) {
    const v = invalidate();
    const opts = {...options, subaccount: [...(options.subaccount ?? [])]};
    const {id, expires, route: r, partial = false, subaccount} = opts;
    const input = opts.input.toText();
    const view = await read();
    check(v);
    const i = tokenIndex(view, principal(input));
    const token = view.tokens[i], other = view.tokens[1 - i];
    const amount = parseAmount(opts.amount, token.decimals);
    if (!nat(id, U64) || id <= view.high) throw new RangeError('Use a new owner request ID');
    verifyFees(view);
    if (subaccount.length && (r !== route.withdraw || subaccount.length !== 32
        || subaccount.some(b => !Number.isInteger(b) || b < 0 || b > 255))) throw new RangeError('Invalid subaccount');
    if (r > route.pullSwap && (partial !== false || opts.minimum !== undefined || opts.slippageBps !== undefined)) {
      throw new Error('Swap controls on a non-swap route');
    }
    allowed(view, r);
    const budget = funding(r, token, amount, expires);
    const swap = r <= route.pullSwap
      ? swapPreview(await quote(!i, amount, partial), {...opts, amount}, other.fee, r === route.direct) : null;
    const quotedAt = await now();
    check(v);
    validateTime(expires, quotedAt);
    const intent = {id, route: r, amount, minimum: swap?.minimum ?? 0n, zero_for_one: !i, partial,
      fee0: view.tokens[0].fee, fee1: view.tokens[1].fee, expires, subaccount};
    const destination = r === route.direct || budget.credit > 0n ? 'pool balance' : owner;
    current = freeze({
      view, input, output: swap ? other.id : null, destination, subaccount, spender: pool,
      price: priceRatio(view.sqrt, view.tokens[0].decimals, view.tokens[1].decimals, !i),
      quotedAt, budget, intent, swap,
      refund: swap && r !== route.direct ? payout(swap.residual, token.fee) : null,
      withdrawal: r === route.withdraw ? payout(amount, token.fee) : null,
    });
    return current;
  }

  // Consume each permission before awaiting. A rejected or ambiguous wallet
  // call requires checking balances/allowance and explicit fresh consent.
  async function confirm(plan, method) {
    if (!current || plan !== current || !plan.intent) throw new Error('Stale or changed plan');
    if (method === 'fund' && funded.has(plan)) throw new Error('Already funded');
    const v = invalidate();
    const fresh = await read();
    check(v);
    const {intent, view, input, budget, quotedAt} = plan;
    const confirmedAt = await now();
    validateTime(intent.expires, confirmedAt);
    check(v);
    allowed(fresh, intent.route);
    verifyFees(fresh);
    if (fresh.policy?.epoch !== view.policy?.epoch) throw new Error('Pool policy changed');
    if (intent.id <= fresh.high || fresh.tokens.some((t, i) => t.id !== view.tokens[i].id
        || t.decimals !== view.tokens[i].decimals || t.fee !== view.tokens[i].fee || t.fee !== t.cachedFee)) {
      throw new Error('Request, ledger or fees changed');
    }
    const i = tokenIndex(fresh, principal(input));
    const token = fresh.tokens[i];
    const next = funding(intent.route, token, intent.amount, intent.expires);
    if (method === 'submit' || method === 'submit_detailed') {
      if (next.action || (budget.action && !funded.has(plan))) throw new Error('Funding required');
      const response = await call(method, intent);
      return method === 'submit' ? response : admissionResult(response);
    }
    if (!budget.action || next.action !== budget.action || next.topUp !== budget.topUp
        || next.approve !== budget.approve || token.allowance !== view.tokens[i].allowance) {
      throw new Error('Funding instructions changed');
    }
    if (confirmedAt < quotedAt) throw new Error('Clock moved before the quote. Review a new plan.');
    const l = ledger(principal(input));
    const common = {fee: [token.fee], from_subaccount: [], created_at_time: [confirmedAt],
      memo: [new TextEncoder().encode('rsx-wallet-' + intent.id)]};
    const result = budget.action === 'stage'
      ? await l.icrc1_transfer({...common, amount: budget.topUp, to: account(pool, sub)})
      : await l.icrc2_approve({...common, amount: budget.approve, spender: account(pool),
          expected_allowance: [token.allowance], expires_at: [intent.expires]});
    const block = signedResult(result);
    funded.add(plan);
    if (v === version) current = plan;
    return block;
  }

  // Revocation is independent of pool mode or cached fees. Re-read the
  // allowance with the user before invoking this separately charged approval.
  async function revoke(view, input) {
    if (!view || latestView !== view) throw new Error('Refresh the connected wallet first');
    const v = invalidate();
    const t = view.tokens[tokenIndex(view, input)];
    if (view.pool !== pool || view.owner !== owner || !t.canApprove || !t.allowance || t.wallet < t.fee) {
      throw new Error('No revocable allowance or insufficient fee balance');
    }
    const timestamp = nat(await now(), U64);
    check(v);
    return signedResult(await ledger(principal(t.id)).icrc2_approve({
      amount: 0n, spender: account(pool), expected_allowance: [t.allowance], expires_at: [],
      fee: [t.fee], from_subaccount: [], memo: [], created_at_time: [timestamp],
    }));
  }

  async function status(id) {
    const v = version;
    const [m, op] = await Promise.all([identify(), call('operation', nat(id, U64))]);
    check(v);
    if (op.id && op.id !== id) throw new Error('Wrong operation');
    return receipt(op, parties(m));
  }

  // A return restores existing credit inside this pool. It never issues a
  // ledger transfer. Do not revive a changed or unconfirmed refusal.
  async function refusal(id, index) {
    if (index !== 1 && index !== 2) throw new RangeError('Choose an outgoing leg');
    const op = await status(id);
    const leg = op?.legs.find(l => l.index === index);
    if (!leg || leg.state !== 'feeHold' || leg.execution !== null || leg.gross <= leg.agreedFee) {
      throw new Error('This leg has no definitive fee refusal');
    }
    return {action: 'returnRefused', owner, pool, id, index, ledger: leg.ledger,
      credit: leg.gross, agreedFee: leg.agreedFee, destination: 'pool balance'};
  }

  async function reviewFeeReturn(id, index) {
    const v = invalidate();
    const proposal = await refusal(id, index);
    check(v);
    current = freeze(proposal);
    return current;
  }

  async function returnRefused(plan) {
    if (!plan || plan !== current || plan.action !== 'returnRefused') throw new Error('Stale fee return');
    const v = invalidate();
    const fresh = await refusal(plan.id, plan.index);
    check(v);
    if (Object.keys(fresh).some(k => fresh[k] !== plan[k])) throw new Error('Changed fee return');
    const accepted = await call('return_refused', plan.id, plan.index);
    // Inspect the operation on either result. Never infer a wallet deposit.
    return freeze({accepted, next: 'status', id: plan.id, index: plan.index});
  }

  async function history(after = 0n, limit = 16) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new RangeError('Invalid page size');
    const v = version;
    const [m, ids] = await Promise.all([identify(), call('list_operations', nat(after, U64), limit)]);
    check(v);
    const ops = await Promise.all(ids.map(id => call('operation', id)));
    check(v);
    if (ops.some((op, i) => op.id !== ids[i] || op.id <= (ids[i - 1] ?? after))) throw new Error('Invalid page');
    return ops.map(op => receipt(op, parties(m)));
  }
  // The trusted-token balance probe itself consumes a quota slot.
  async function previewRecovery(input, id, expires) {
    const v = invalidate();
    const foreign = input.toText();
    const m = await identify();
    check(v);
    const {ledger0, ledger1} = parties(m);
    if ([ledger0, ledger1, pool].includes(foreign)) throw new Error('Not a foreign ledger');
    const bytes = principal(foreign).toUint8Array();
    const last = await call('mistransfer_status', bytes);
    if (last.code || [1, 2, 5].includes(last.state) || nat(id, U64) <= last.id) {
      throw new Error('Review previous recovery before submitting', {cause: last});
    }
    validateTime(expires, await now());
    check(v);
    const result = await call('mistransfer_balance', bytes);
    check(v);
    if (result.code !== 0) throw new Error('Cannot inspect this ledger', {cause: result});
    const {balance: gross, fee} = result;
    current = freeze({foreign, owner, pool, staging: sub, id, expires, gross, fee,
      net: gross > fee ? gross - fee : 0n, eligible: gross > fee && (m.mode === 0 || m.mode === 1)});
    return current;
  }
  async function recover(plan) {
    if (plan !== current || !plan?.eligible) throw new Error('Recovery unavailable or stale');
    const v = invalidate();
    const {foreign, id, gross, fee, expires} = plan;
    const m = await identify();
    if (m.mode !== 0 && m.mode !== 1) throw new Error('Pool policy restricts recovery');
    validateTime(expires, await now());
    check(v);
    return call('withdraw_mistransfer', principal(foreign).toUint8Array(), id, gross, fee, expires);
  }
  return {invalidate, read, preview, history, previewRecovery, recover, fund: plan => confirm(plan, 'fund'),
    refreshFees, reviewFeeReturn, returnRefused, submitDetailed: plan => confirm(plan, 'submit_detailed'),
    submit: plan => confirm(plan, 'submit'), revoke, status};
}
