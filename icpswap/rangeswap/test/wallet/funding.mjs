import {isDeepStrictEqual} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {nat, route} from './accounting.mjs';
import {bindJournal} from './funding-journal.mjs';
import {wallet} from './wallet.mjs';
export {openFundingJournal} from './funding-journal.mjs';

const U64 = (1n << 64n) - 1n;
const isFunding = r => [route.stagedDeposit, route.stagedSwap, route.pullDeposit, route.pullSwap].includes(r);
const isNat = value => typeof value === 'bigint' && value >= 0n;
const single = (obj, key) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === 1 && Object.hasOwn(obj, key);

// Only the first authenticated call can establish a refusal. A duplicate,
// malformed or lost reply keeps the original marker open.
function classify(reply, action) {
  if (single(reply, 'Ok') && isNat(reply.Ok)) return {state: 'confirmed', block: reply.Ok, source: 'reply'};
  if (single(reply, 'Err')) {
    const errors = {BadFee: 'expected_fee', InsufficientFunds: 'balance'};
    if (action === 'approve') errors.AllowanceChanged = 'current_allowance';
    for (const [name, field] of Object.entries(errors)) {
      if (single(reply.Err, name) && single(reply.Err[name], field) && isNat(reply.Err[name][field])) {
        return {state: 'refused', block: null, refusal: reply.Err, source: 'reply'};
      }
    }
  }
  throw new Error('Uncertain wallet funding. Inspect the original ledger transaction.');
}

function terms(identity, plan, ledger, action, arg) {
  const stage = action === 'stage';
  const dest = stage ? arg.to : arg.spender;
  const {intent, budget, view} = plan;
  const fee = arg.fee[0];
  const createdAt = nat(arg.created_at_time[0], U64);
  if (ledger !== plan.input || action !== budget.action || arg.from_subaccount.length
      || dest.owner.toText() !== identity.pool || arg.amount !== (stage ? budget.topUp : budget.approve)
      || !isDeepStrictEqual([...(dest.subaccount[0] ?? [])], stage ? view.staging : [])
      || createdAt < plan.quotedAt || createdAt >= intent.expires || fee !== budget.upfrontFee) {
    throw new Error('Wallet funding terms changed');
  }
  return {
    ...identity, id: intent.id, intent, ledger, action, amount: arg.amount, fee,
    walletDebit: stage ? arg.amount + fee : fee,
    destination: {owner: identity.pool, subaccount: [...(dest.subaccount[0] ?? [])]},
    createdAt, quotedAt: plan.quotedAt, memo: [...arg.memo[0]],
    expectedAllowance: stage ? null : arg.expected_allowance[0],
    expiresAt: stage ? null : arg.expires_at[0],
  };
}

function fields(value) {
  if (!single(value, 'Map') || !Array.isArray(value.Map)) throw new Error('Invalid ledger block');
  const map = new Map(value.Map);
  if (map.size !== value.Map.length) throw new Error('Ambiguous ledger block');
  return map;
}

function verify(row, index, proof) {
  // The trusted reader authenticates the block and its source. Verify the
  // operation, accounts and every signed field against this journal entry.
  if (proof?.network !== row.network || proof.ledger !== row.ledger || proof.id !== index) {
    throw new Error('Wrong funding receipt source or index');
  }
  const block = fields(proof.block);
  const tx = fields(block.get('tx'));
  const stage = row.action === 'stage';
  const account = (owner, sub = []) => ({Array: [
    {Blob: Principal.fromText(owner).toUint8Array()}, ...(sub.length ? [{Blob: Uint8Array.from(sub)}] : []),
  ]});
  const expected = new Map([
    ['op', {Text: stage ? 'xfer' : 'approve'}], ['from', account(row.owner)],
    [stage ? 'to' : 'spender', account(row.pool, row.destination.subaccount)],
    ['amt', {Nat: row.amount}], ['fee', {Nat: row.fee}],
    ['ts', {Nat: row.createdAt}], ['memo', {Blob: Uint8Array.from(row.memo)}],
  ]);
  if (!stage) {
    expected.set('expected_allowance', {Nat: row.expectedAllowance});
    expected.set('expires_at', {Nat: row.expiresAt});
  }
  if (!isDeepStrictEqual(block.get('btype'), {Text: stage ? '1xfer' : '2approve'})
      || block.has('fee') || !isDeepStrictEqual(tx, expected)) throw new Error('Funding receipt mismatch');
}

function status(row) {
  if (!row) return null;
  const next = {uncertain: 'verifyReceipt', confirmed: 'reviewPoolRequest', refused: 'previewNewRequest'};
  return {...row, next: next[row.state], actor: 'owner'};
}

// Pin one actor factory, network name and private database across reconnects.
// The journal commit is synchronous at the actual ledger dispatch boundary.
export function fundingWallet({network, journal, readVerifiedBlock, ledger, ...options}) {
  if (typeof network !== 'string' || !network.trim()) throw new Error('Pin a funding network');
  const identity = {network, owner: options.owner.toText(), pool: options.pool.toText()};
  const store = bindJournal(journal, identity);
  const previews = new WeakMap();
  let active;

  async function send(actor, method, id, arg) {
    const action = method === 'icrc1_transfer' ? 'stage' : 'approve';
    if (action === 'approve' && arg.amount === 0n) {
      // Revoke remains a separate consent flow. Never supersede a pending grant.
      store.revision();
      return actor[method](arg);
    }
    const plan = active;
    if (!plan || !previews.has(plan)) throw new Error('Missing funding preview');
    const row = terms(identity, plan, id, action, arg);
    store.reserve(previews.get(plan), row);
    const reply = await actor[method](arg);
    const result = classify(reply, action);
    store.finish(row.id, result);
    return reply;
  }

  const client = wallet({...options,
    call(method, ...args) {
      if ((method === 'submit' || method === 'submit_detailed') && isFunding(args[0].route)) store.revision();
      return options.call(method, ...args);
    },
    ledger(id) {
      const actor = ledger(id);
      return new Proxy({}, {get(_, key) {
        if (key === 'icrc1_transfer' || key === 'icrc2_approve') return arg => send(actor, key, id.toText(), arg);
        const method = actor[key];
        return typeof method === 'function' ? method.bind(actor) : method;
      }});
    },
  });
  async function preview(options) {
    const epoch = isFunding(options.route) ? store.revision() : null;
    const plan = await client.preview(options);
    if (epoch !== null) previews.set(plan, epoch);
    return plan;
  }
  async function fund(plan) {
    if (active || !previews.has(plan)) throw new Error('Missing or busy wallet funding preview');
    active = plan;
    try {
      return await client.fund(plan);
    } finally {
      active = null;
    }
  }
  async function reconcileFunding(id, block) {
    const row = store.get(nat(id, U64));
    if (!row) throw new Error('Missing funding request');
    nat(block);
    if (row.state === 'confirmed' && row.block === block) return status(row);
    if (row.state !== 'uncertain') throw new Error('Funding result conflict');
    if (!readVerifiedBlock) throw new Error('A trusted ledger receipt reader is required');
    const proof = await readVerifiedBlock(row.ledger, block);
    verify(row, block, proof);
    return status(store.finish(id, {state: 'confirmed', block, source: 'receipt'}));
  }
  return {...client, preview, fund, reconcileFunding,
    fundingStatus: id => status(store.get(nat(id, U64))),
    pendingFunding: () => status(store.pending()),
    fundingHistory(after = 0n, limit = 16) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new RangeError('Invalid funding page size');
      return store.history(nat(after, (1n << 63n) - 1n), limit).map(status);
    },
  };
}
