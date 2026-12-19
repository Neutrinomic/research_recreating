import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {formatAmount, parseAmount, pair, initialPrice, joinSqrt, priceRatio, range,
  mintCosts, sqrtAtTick, tickAtSqrt} from './prices.mjs';
import {admissionResult, funding, maxInput, route, swapPreview, payout, receipt} from './accounting.mjs';
import {wallet, resolvePool} from './wallet.mjs';

const id = n => Principal.fromUint8Array(Uint8Array.of(n, 1));
const [a, b] = [id(1), id(2)].sort((x, y) => x.toText() < y.toText() ? -1 : 1);
const owner = id(3), pool = id(4);
const token0 = {ledger: a, decimals: 8, symbol: 'SAME'}, token1 = {...token0, ledger: b};
const sorted = pair(token0, token1, 3000);
const atOne = [0n, 1n << 32n, 0n];

test('decimal input is exact beyond IEEE 754 integer precision and never rounded', () => {
  for (const n of [0n, 1n, 10n, 100000000n, (1n << 64n) - 1n]) {
    for (const d of [0, 8, 24, 255]) assert.equal(parseAmount(formatAmount(n, d), d), n);
  }
  assert.equal(parseAmount('1.00000001', 8), 100000001n);
  assert.equal(formatAmount(100300000n, 8), '1.003');
  for (const t of ['0.000000001', '1.000000000', ' 1', '-1', '+1', '1.', '.3', '1e3', '0x3', '1,000', 1]) {
    assert.throws(() => parseAmount(t, 8));
  }
  assert.throws(() => parseAmount('1', 256));
});

test('same symbols, opposite orientations and distinct tiers', () => {
  const alt = {...token1, decimals: 6};
  const p = pair(token0, alt, 3000), reverse = pair(alt, token0, 3000);
  assert.equal(p.key, [a.toText(), b.toText(), 3000].join('_'));
  assert.equal(p.key, reverse.key);
  assert.notEqual(p.key, pair(alt, token0, 10000).key);
  assert.deepEqual(initialPrice(p, '100'), {tick: 0, sqrt: atOne});
  assert.deepEqual(initialPrice(reverse, '0.01'), {tick: 0, sqrt: atOne});
  const price = initialPrice(p, '400');
  assert.equal(joinSqrt(price.sqrt), 2n << 96n);
  const x = priceRatio(price.sqrt, 8, 6, true), y = priceRatio(price.sqrt, 8, 6, false);
  assert.equal(x.numerator, 400n * x.denominator);
  assert.equal(y.numerator * x.numerator, y.denominator * x.denominator);
  assert.deepEqual(range(p, '50', '400'), range(reverse, '0.0025', '0.02'));
  assert.throws(() => pair(token0, token0, 3000));
  assert.throws(() => pair(token1, token0, 15));
  assert.throws(() => initialPrice(p, '0'));
  assert.throws(() => initialPrice(p, '1' + '0'.repeat(50)));
  assert.throws(() => joinSqrt([0n, 0n, 1n << 32n]));
});

test('registry lookup verifies the pair and tier and distinguishes missing from retired', async () => {
  const row = {ledger0: a.toUint8Array(), ledger1: b.toUint8Array(), id: pool.toUint8Array(),
    tier: 3000, spacing: 60, creation: 4n, phase: 3};
  const registry = async (...args) => {
    assert.deepEqual(args, ['get_pool', row.ledger0, row.ledger1, 3000]);
    return {some: row};
  };
  const current = await resolvePool(registry, pair(token1, token0, 3000));
  assert.equal(current.pool.toText(), pool.toText());
  assert.equal(current.state, 'active');
  row.phase = 5;
  assert.equal((await resolvePool(registry, sorted)).state, 'retired');
  assert.equal((await resolvePool(async () => null, sorted)).state, 'absent');
  row.tier = 500;
  await assert.rejects(resolvePool(registry, sorted), /mismatch/);
});

test('Q96 tick boundaries, inverse, strict maximum and outward range rounding', () => {
  assert.equal(sqrtAtTick(-887272), 4295128739n);
  assert.equal(sqrtAtTick(-60), 78990846045029531151608375686n);
  assert.equal(sqrtAtTick(60), 79466191966197645195421774833n);
  assert.equal(sqrtAtTick(887272), 1461446703485210103287273052203988822378723970342n);
  assert.throws(() => tickAtSqrt(sqrtAtTick(887272)));
  assert.throws(() => tickAtSqrt(sqrtAtTick(-887272) - 1n));
  for (let t = -887272; t < 887272; t += 2029) {
    assert.equal(tickAtSqrt(sqrtAtTick(t)), t);
    assert.equal(tickAtSqrt(sqrtAtTick(t + 1) - 1n), t);
  }
  const exact = (t, extra = 0n) => formatAmount(sqrtAtTick(t) ** 2n * 5n ** 192n + extra, 192);
  assert.deepEqual(range(sorted, exact(-61), exact(1)), {lower: -120, upper: 60});
  assert.deepEqual(range(sorted, exact(-60), exact(60)), {lower: -60, upper: 60});
  assert.deepEqual(range(sorted, exact(0), exact(60, 1n)), {lower: 0, upper: 120});
  assert.throws(() => range(sorted, exact(-887272), '1'), /Aligned/);
  assert.throws(() => range(sorted, '2', '1'));
});

test('A5 mint rounds pool costs up and identifies the distinct excess payment', () => {
  const {liquidity, debit, excess} = mintCosts(atOne, {lower: -60, upper: 60}, [3000n, 4000n]);
  assert.equal(liquidity, 1001550n);
  assert.deepEqual(debit, [3000n, 3000n]);
  assert.deepEqual(excess, [0n, 1000n]);
  assert.equal(payout(excess[1], 2n).wallet, 998n);
  assert.equal(mintCosts(atOne, {lower: 0, upper: 60}, [100n, 0n]).debit[1], 0n);
  assert.equal(mintCosts(atOne, {lower: -60, upper: 0}, [0n, 100n]).debit[0], 0n);
  assert.throws(() => mintCosts(atOne, {lower: -60, upper: 60}, [3n, 0n]));
});

const asset = {wallet: 104n, available: 70n, staged: 0n, allowance: 0n, canApprove: true, allowanceExpires: null, fee: 2n};
test('A2 staged sweeps and pull approval use separate budgets', () => {
  assert.equal(funding(route.stagedDeposit, asset, 100n, 1n).credit, 98n);
  assert.equal(funding(route.pullDeposit, asset, 100n, 1n).credit, 100n);
  assert.equal(funding(route.stagedSwap, asset, 100n, 1n).walletCost, 104n);
  assert.equal(funding(route.stagedSwap, {...asset, staged: 40n}, 100n, 1n).walletCost, 64n);
  assert.equal(funding(route.stagedSwap, {...asset, staged: 102n}, 100n, 1n).walletCost, 0n);
  const token = {...asset, allowance: 105n, allowanceExpires: 10n};
  assert.equal(funding(route.pullSwap, token, 100n, 10n).remainingGrant, 3n);
  assert.equal(funding(route.pullSwap, token, 100n, 11n).approve, 102n);
  assert.equal(maxInput(route.pullDeposit, {...asset, canApprove: false}, 1n), 0n);
  assert.throws(() => funding(route.withdraw, token, 2n, 1n));
});

test('maxima agree with enumerating every affordable amount in small wallets', () => {
  const values = [0n, 1n, 2n, 3n, 5n, 8n];
  for (const wallet of values) for (const fee of values) for (const staged of values) {
    for (const allowance of values) for (const r of Object.values(route)) {
      let best = 0n;
      const t = {...asset, available: wallet, wallet, fee, staged, allowance};
      for (let amount = 1n; amount <= 16n; ++amount) {
        if (amount <= fee && r !== route.direct) continue;
        let cost = amount;
        if (r === route.stagedSwap || r === route.stagedDeposit) {
          const missing = amount + (r === route.stagedSwap ? fee : 0n) - staged;
          cost = missing > 0n ? missing + fee : 0n;
        } else if (r === route.pullSwap || r === route.pullDeposit) {
          cost = amount + fee + (amount + fee > allowance ? fee : 0n);
        }
        if (cost <= wallet) best = amount;
      }
      assert.equal(maxInput(r, t, 10n), best);
      if (best) assert.ok(funding(r, t, best, 10n).walletCost <= wallet);
    }
  }
});

test('minimum, full-only, partial, dust and direct delivery choices', () => {
  const quote = {gross: 50n, used: 80n, fee: 1n, residual: 20n};
  const opts = {amount: 100n, partial: true, slippageBps: 100n};
  for (const allowZeroMinimum of [false,true]) {
    assert.throws(() => swapPreview({...quote,gross:0n}, {...opts, allowZeroMinimum},3n,false), /Unavailable/);
  }
  assert.equal(swapPreview(quote, opts, 3n, false).atMinimum.wallet, 46n);
  assert.equal(swapPreview(quote, opts, 3n, true).atMinimum.available, 49n);
  assert.throws(() => swapPreview(quote, {...opts, partial: false}, 3n, false), /Maximum input/);
  assert.throws(() => swapPreview(quote, {...opts, minimum: 0n}, 3n, false), /consent/);
  assert.throws(() => swapPreview(quote, {...opts, minimum: 51n}, 3n, false));
  assert.ok(swapPreview(quote, {...opts, minimum: 0n, allowZeroMinimum: true}, 3n, false).dustPossible);
  assert.deepEqual(payout(2n, 2n), {wallet: 0n, available: 2n, fee: 0n, gross: 2n});
});

test('delivery, fee holds, conflicts and dust remain distinct from spendable funds', () => {
  const op = {id: 1n, decision: 2, route: route.pullSwap, zero_for_one: true, subaccount: [],
    funding: {state: 4, gross: 102n, fee: 2n, block: {some: 0n}},
    refund: {state: 6, gross: 2n, fee: 2n}, settled: false};
  const parties = {pool, owner, ledger0: a, ledger1: b};
  const decode = (state, execution) => receipt({...op, output: {state, gross: 50n, fee: 3n, execution}}, parties);
  for (const [state, next] of [[1, 'resume'], [2, 'poll'], [3, 'reconcile'], [7, 'verifyOriginalFee'], [8, 'investigate']]) {
    const [funding, payout, dust] = decode(state).legs;
    assert.equal(funding.block, 0n);
    assert.equal(payout.next, next);
    assert.equal(payout.confirmedNet, 0n);
    assert.equal(payout.reserved, 50n);
    assert.equal(dust.releasedCredit, 2n);
  }
  assert.equal(decode(1, {some: 0n}).legs[1].next, 'poll');
  assert.equal(decode(5).legs[1].releasedCredit, 50n);
  assert.throws(() => decode(4), /Invalid receipt/);
});

test('trusted foreign balance needs fresh owner consent and cannot recover a pair token', async () => {
  const foreign = id(6);
  const calls = [];
  const call = async (method, ...args) => {
    switch (method) {
      case 'metadata': return {ledger0: a.toUint8Array(), ledger1: b.toUint8Array(), mode: 0};
      case 'staging_subaccount': return [2, 3, 1, ...Array(29).fill(0)];
      case 'mistransfer_balance': return {code: 0, balance: 102n, fee: 2n};
      case 'mistransfer_status': return {code: 0, id: 1n, state: 3};
      case 'withdraw_mistransfer': calls.push(args); return {state: 2, code: 0};
      default: throw new Error(method);
    }
  };
  const client = wallet({owner, pool, call, now: () => 1n});
  await assert.rejects(client.previewRecovery(a, 2n, 10n), /foreign/);
  await assert.rejects(client.previewRecovery(foreign, 1n, 10n), /previous/);
  const stale = await client.previewRecovery(foreign, 2n, 10n);
  client.invalidate();
  await assert.rejects(client.recover(stale), /stale/);
  const plan = await client.previewRecovery(foreign, 2n, 10n);
  assert.equal(plan.net, 100n);
  assert.equal((await client.recover(plan)).state, 2);
  await assert.rejects(client.recover(plan), /stale/);
  assert.deepEqual(calls, [[foreign.toUint8Array(), 2n, 102n, 2n, 10n]]);
});

test('late quotes and policy changes cannot authorize a different wallet action', async () => {
  let epoch = 5n, calls = 0;
  const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
  const ledger = () => ({
    icrc1_name: () => 'Token', icrc1_symbol: () => 'TEST', icrc1_decimals: () => 0,
    icrc1_fee: () => 2n, icrc1_balance_of: account => account.subaccount.length ? 0n : 1000n,
    icrc1_supported_standards: () => [{name: 'ICRC-2'}],
    icrc2_allowance: () => ({allowance: 0n, expires_at: []}),
    icrc2_approve: async () => { ++calls; return {Ok: 0n}; },
  });
  const call = async (method, _, amount) => {
    switch (method) {
      case 'metadata': return {ledger0: a.toUint8Array(), ledger1: b.toUint8Array(), mode: 0,
        fee0: 2n, fee1: 2n, tick: 0, sqrt: atOne};
      case 'pool_terms': return {epoch, active: [1n, 0n], can_deposit: true, can_exit: true, remaining: 5n};
      case 'balances': return {available0: 0n, available1: 0n, high: 0n};
      case 'staging_subaccount': return [2, 3, 1, ...Array(29).fill(0)];
      case 'quote_for_all':
        if (amount === 100n) {
          waiting.resolve();
          await resume.promise;
        }
        return {code: 0, quote: {some: {gross: amount - 1n, used: amount, residual: 0n, fee: 1n}}};
      default: throw new Error(method);
    }
  };
  const client = wallet({owner, pool, call, ledger, now: () => 1n});
  const terms = {id: 1n, route: route.pullSwap, input: a, amount: '100', expires: 100n};
  const old = client.preview(terms);
  await waiting.promise;
  const current = await client.preview({...terms, input: b, amount: '99'});
  resume.resolve();
  await assert.rejects(old, /Stale/);
  assert.equal(current.input, b.toText());
  ++epoch;
  await assert.rejects(client.fund(current), /policy changed/);
  assert.equal(calls, 0);
});

test('liquidity receipts bind leg 1 to token0 and leg 2 to token1 independently', () => {
  const operation = {id: 2n, decision: 7, route: 6, zero_for_one: true, settled: false,
    subaccount: Array(32).fill(9), funding: {state: 0},
    output: {state: 4, gross: 3000n, fee: 2n, block: {some: 5n}},
    refund: {state: 3, gross: 4000n, fee: 3n}};
  const {legs} = receipt(operation, {pool, owner, ledger0: a, ledger1: b});
  assert.deepEqual(legs.map(l => [l.ledger, l.confirmedNet, l.reserved]), [[a, 2998n, 0n], [b, 0n, 4000n]]);
  assert.deepEqual(legs[1].destination.subaccount, operation.subaccount);
});
test('admission guidance separates legacy code 1 causes and never implies a transfer', () => {
  const explain = (reason, code = 1) => admissionResult({code, reason, high: 6n, now: 1n, fee0: 3n, fee1: 4n});
  assert.equal(explain('expired').next, 'preview');
  assert.equal(explain('stale_fee').next, 'refreshFees');
  assert.equal(explain('amount_at_or_below_fee').next, 'reviewAmountAndFee');
  assert.equal(explain('conflict', 2).next, 'inspectOperation');
  assert.equal(explain('new-reason', 11).next, 'inspectOperation');
  assert.throws(() => explain('accepted'), /Inspect/);
  assert.throws(() => explain('expired', 0), /Inspect/);
});
