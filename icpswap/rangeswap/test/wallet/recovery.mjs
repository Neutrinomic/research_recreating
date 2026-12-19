// A wallet instance and its generated call adapter belong to one owner and
// one original pool. Invalidate before changing accounts, networks or pools.
import {Principal} from '@icp-sdk/core/principal';
import {nat} from './accounting.mjs';
import {ownerHistory} from './history.mjs';

const U64 = (1n << 64n) - 1n;
const states = ['none', 'sent', 'unknown', 'paid', 'refused', 'disputed'];
const bytes = text => Principal.fromText(text).toUint8Array();
const same = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((v, i) => v === b[i]));
function positive(n) {
  if (!nat(n, U64)) throw new RangeError('Expected a positive request ID');
  return n;
}
function resultCode(value) {
  if (!Number.isInteger(value?.code) || value.code < 0 || value.code > 8) {
    throw new Error('Invalid pool response. Check status on the original pool.');
  }
  return value.code;
}
function requireSuccess(value) {
  if (resultCode(value)) throw Object.assign(new Error('Pool declined recovery'), {code:value.code});
}
function principal(p) {
  if (p.isAnonymous() || !p.toUint8Array().length) throw new Error('Invalid principal');
  return p.toText();
}

export function recoveryWallet({owner, pool, call, now}) {
  const who = principal(owner), original = principal(pool);
  const history = ownerHistory({owner, pool, call});
  const raw = bytes(who);
  const staging = Object.freeze([raw.length, ...raw, ...Array(31 - raw.length).fill(0)]);
  let generation = 0, current;

  function invalidate() {
    current = undefined;
    return ++generation;
  }
  function check(v) {
    if (v !== generation) throw new Error('Stale wallet selection. Check the original pool.');
  }
  function approve(plan, action) {
    if (!plan || plan !== current || plan.action !== action) throw new Error('Stale or changed review');
    return invalidate(); // consume before the first await
  }
  function unchanged(plan, fresh) {
    if (Object.keys(plan).some(k => !same(plan[k], fresh[k]))) {
      throw new Error('Recovery changed. Review again.');
    }
  }
  function reviewed(v, data) {
    check(v);
    current = Object.freeze(data);
    return current;
  }

  // A pair can be recreated elsewhere. The ledger IDs alone cannot bind
  // a review to an old pool. An empty history page also identifies its caller.
  async function context(v) {
    const page = await history.page(U64, 1);
    check(v);
    const sub = await call('staging_subaccount');
    if (!same(staging, [...sub])) throw new Error('Wallet staging mismatch');
    const terms = await call('pool_terms');
    check(v);
    if (!terms.epoch) throw new Error('Pool is unconfigured');
    return {owner:who, pool:original, ledger0:page.ledger0, ledger1:page.ledger1,
      creation:nat(terms.creation, U64), epoch:nat(terms.epoch, U64),
      retired:terms.retired, canExit:terms.can_exit};
  }

  async function readReturn(v, ledger) {
    if (ledger === original || bytes(ledger).at(-1) !== 1) throw new Error('Invalid ledger');
    const ctx = await context(v);
    const paired = ledger === ctx.ledger0 || ledger === ctx.ledger1;
    const r = await call(paired ? 'staged_return_status' : 'mistransfer_status', bytes(ledger));
    check(v);
    requireSuccess(r);
    const state = states[r.state], block = r.block?.some ?? null;
    const id = nat(r.id, U64), gross = nat(r.gross, U64), fee = nat(r.fee, U64);
    if (!state || (state === 'none') !== (id === 0n) || (state === 'paid') !== (block !== null)
        || (id && gross <= fee)) throw new Error('Invalid recovery status');
    if (block !== null) nat(block, U64);
    return Object.freeze({...ctx, ledger, paired, staging, destination:who, id, state, gross, fee,
      expires:nat(r.expires, U64), block, confirmedNet:state === 'paid' ? gross - fee : 0n});
  }
  function returnStatus(ledger) {
    return readReturn(generation, principal(ledger));
  }
  async function validTime(v, expires) {
    const time = nat(await now(), U64);
    check(v);
    if (nat(expires, U64) <= time || expires - time > 3_600_000_000_000n) {
      throw new RangeError('Expiry must be within one hour');
    }
  }
  async function proposal(v, ledger, id, expires) {
    positive(id);
    await validTime(v, expires);
    const last = await readReturn(v, ledger);
    if (!last.canExit) throw new Error('Pool policy restricts this return');
    if (id <= last.id || !['none', 'paid', 'refused'].includes(last.state)) {
      throw new Error('Check the previous recovery on the original pool');
    }
    check(v);
    const r = await call(last.paired ? 'staged_return_balance' : 'mistransfer_balance', bytes(ledger));
    check(v);
    requireSuccess(r);
    const gross = nat(r.balance, U64), fee = nat(r.fee, U64);
    if (gross <= fee) throw new Error('Staged balance does not cover the fee');
    // Balance and fee reads cross canister boundaries. Check the original
    // pool and policy again after those reads finish.
    unchanged(await context(v), last);
    await validTime(v, expires);
    const {state:previousState, id:previousId, block:previousBlock, confirmedNet, ...ctx} = last;
    return {...ctx, action:'return', previousId, previousState, previousBlock, id, gross, fee,
      net:gross - fee, expires, method:last.paired ? 'return_staged' : 'withdraw_mistransfer'};
  }
  async function reviewReturn(ledger, id, expires) {
    const v = invalidate();
    return reviewed(v, await proposal(v, principal(ledger), id, expires));
  }
  async function confirmReturn(plan) {
    const v = approve(plan, 'return');
    const {ledger, id, gross, fee, expires} = plan;
    unchanged(plan, await proposal(v, ledger, id, expires));
    check(v);
    const reply = await call(plan.method, bytes(ledger), id, gross, fee, expires);
    check(v);
    const code = resultCode(reply);
    if (!code && reply.id !== id) throw new Error('Unexpected return ID. Inspect the original pool.');
    const status = await readReturn(v, ledger);
    if (!code && status.id !== id) throw new Error('Return status changed. Inspect the original pool.');
    return Object.freeze({code, status});
  }

  async function legStatus(id, index) {
    const v = generation;
    if (![0,1,2].includes(index)) throw new RangeError('Select a funding, output or refund leg');
    const found = await history.lookup(positive(id));
    check(v);
    const row = found.entry;
    const leg = row?.legs.find(l => l.index === index);
    if (!leg) return null;
    const sub = leg.destination.subaccount;
    if (![0,32].includes(sub.length) || sub.some(b => !Number.isInteger(b) || b < 0 || b > 255)) {
      throw new Error('Invalid destination subaccount');
    }
    nat(leg.gross, U64);
    nat(leg.agreedFee, U64);
    if (leg.block !== null) nat(leg.block, U64);
    return Object.freeze({owner:who, pool:original, id, index, route:row.route, name:leg.name,
      ledger:leg.ledger, state:leg.state, block:leg.block, execution:leg.execution,
      gross:leg.gross, fee:leg.agreedFee, confirmedNet:leg.confirmedNet,
      destination:leg.destination.owner, subaccount:Object.freeze([...sub])});
  }

  async function evidence(v, ledger, id, index, hint) {
    positive(id);
    if (hint !== undefined) nat(hint, U64); // zero is a valid block
    const ordinary = index !== undefined;
    let status;
    if (ordinary) {
      const ctx = await context(v);
      const leg = await legStatus(id, index);
      if (!leg || ![ctx.ledger0, ctx.ledger1].includes(leg.ledger)) throw new Error('No matching leg');
      status = {...ctx, ...leg};
    } else {
      status = await readReturn(v, ledger);
      if (status.id !== id) throw new Error('No matching return');
    }
    check(v);
    let method;
    if (status.state === 'paid') {
      if (status.paired) throw new Error('Pair return is already paid');
      hint ??= status.block;
      if (hint !== status.block) throw new Error('Wrong paid block');
      method = ordinary ? 'verify_receipt' : 'verify_mistransfer_receipt';
    } else {
      if (status.state !== 'unknown' && !(status.state === 'sent' && !ordinary)) {
        throw new Error('No unresolved transfer to reconcile');
      }
      if (status.paired) {
        if (hint === undefined) throw new Error('A staged return needs a block index');
        method = 'reconcile_staged_return_at';
      } else {
        method = ordinary ? 'reconcile' : 'reconcile_mistransfer';
        if (hint !== undefined) method += '_at';
      }
    }
    return {...status, action:'evidence', method, hint};
  }
  async function reviewReturnEvidence(ledger, id, block) {
    const v = invalidate();
    return reviewed(v, await evidence(v, principal(ledger), id, undefined, block));
  }
  async function reviewLegEvidence(id, index, block) {
    const v = invalidate();
    return reviewed(v, await evidence(v, undefined, id, index, block));
  }
  async function confirmEvidence(plan) {
    const v = approve(plan, 'evidence');
    const {ledger, id, index, hint, method} = plan;
    unchanged(plan, await evidence(v, ledger, id, index, hint));
    check(v);
    const ordinary = index !== undefined;
    const args = ordinary ? [id, index] : [bytes(ledger), id];
    if (hint !== undefined) args.push(hint);
    const accepted = await call(method, ...args);
    check(v);
    if (typeof accepted !== 'boolean') throw new Error('Unexpected evidence response');
    // Resolution can precede the worker recording payment. Only a paid status
    // names a confirmed block. A false result never permits redispatch.
    const status = ordinary ? await legStatus(id, index) : await readReturn(v, ledger);
    if (status?.id !== id) throw new Error('Evidence status changed. Inspect the original pool.');
    return Object.freeze({accepted, status});
  }

  return {invalidate, reviewReturn, confirmReturn, returnStatus, legStatus,
    reviewReturnEvidence, reviewLegEvidence, confirmEvidence};
}
