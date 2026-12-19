import assert from 'node:assert/strict';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {alice, bob, ledger, setup, waitFor} from '../rehearse.mjs';
import {wallet} from './wallet.mjs';
import {formatAmount} from './prices.mjs';
import {maxInput, route} from './accounting.mjs';
export {args} from '../chunked.mjs';

export async function seed(ctx) {
  const {pic, canisterId, token0, token1, admin, as, desk, expires} = await setup(ctx);
  // The simulator supplies only the timestamp. Monetary inputs stay integer.
  const now = async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n;
  const poolTerms = Boolean(ctx.baseline.wire.pool_terms);
  const strictQuotes = Boolean(ctx.baseline.wire.quote_for_all);
  const connect = (owner, call = as(owner)) => wallet({owner, pool: canisterId, call, now, poolTerms, strictQuotes,
    ledger(id) {
      const actor = pic.createActor(idlFactory, id);
      actor.setPrincipal(owner);
      return actor;
    },
  });
  const a = connect(alice), b = connect(bob);
  await assert.rejects(connect(bob, desk).read(), /Wallet mismatch/);
  await token0.mint(alice, 20_000n);
  const initial = await a.read();
  assert.equal(initial.tokens[0].symbol, initial.tokens[1].symbol);
  assert.notEqual(initial.ledger0, initial.ledger1);
  assert.equal(initial.ledger0, token0.id.toText());
  assert.equal(initial.tokens[0].decimals, 8);
  assert.equal(maxInput(route.pullSwap, initial.tokens[0], expires), 19_996n);
  const request = (id, r, amount, options = {}) => ({id, route: r, input: token0.id, expires,
    amount: formatAmount(amount, 8), ...options});

  // Approval and revocation have their own fees and no swap side effects.
  const pull = request(1n, route.pullDeposit, 100n);
  const approve = await a.preview(pull);
  assert.equal(approve.budget.approve, 102n);
  assert.equal(approve.budget.walletCost, 104n);
  assert.equal(await a.fund(approve), 0n);
  await assert.rejects(a.fund(approve), /Already funded/);
  const granted = await a.read();
  assert.equal(granted.tokens[0].allowance, 102n);
  const preapproved = await a.preview(pull);
  assert.equal(preapproved.budget.walletCost, 102n);
  assert.equal(preapproved.budget.action, null);
  await assert.rejects(a.revoke(granted, token0.id), /Refresh/);
  assert.equal(await a.revoke(preapproved.view, token0.id), 1n);
  await assert.rejects(a.submit(preapproved), /Stale/);
  assert.equal((await a.read()).tokens[0].allowance, 0n);
  assert.equal(await a.status(1n), null);

  await token0.changeFee(4n);
  await assert.rejects(a.preview(pull), e => e.code === 'stale_fee' && e.next === 'refreshFees'
    && e.fees[0].current === 4n && e.fees[0].cached === 2n);
  if (ctx.baseline.wire.request_fee_refresh) {
    const update = await a.refreshFees();
    assert.ok(update.accepted && update.current && update.next === 'preview');
    assert.equal((await a.preview(pull)).intent.fee0, 4n);
  }
  await token0.changeFee(2n);
  if (ctx.baseline.wire.request_fee_refresh) assert.equal(await admin('refresh_fees'), true);
  const staged = await a.preview(request(1n, route.stagedDeposit, 100n));
  assert.equal(staged.budget.credit, 98n);
  assert.equal(staged.budget.topUp, 100n);
  await a.fund(staged);
  const funded = await a.read();
  assert.equal(funded.tokens[0].staged, 100n);
  assert.equal(funded.tokens[0].available, 0n);
  assert.equal(await a.submit(staged), 0);
  await waitFor(pic, desk, 1n);
  assert.equal((await a.status(1n)).availableCredit, 98n);

  const deposit = await a.preview(request(2n, route.pullDeposit, 100n));
  await a.fund(deposit);
  assert.equal(await a.submit(deposit), 0);
  await waitFor(pic, desk, 2n);
  assert.equal((await a.status(2n)).availableCredit, 100n);
  assert.equal((await a.read()).tokens[0].available, 198n);
  await admin('set_mode', 1);
  await assert.rejects(a.preview(request(3n, route.direct, 100n)), /policy/);
  const subaccount = Array(32).fill(17);
  const withdraw = await a.preview(request(3n, route.withdraw, 198n, {subaccount}));
  assert.equal(withdraw.withdrawal.wallet, 196n);
  assert.equal(await a.submit(withdraw), 0);
  await waitFor(pic, desk, 3n);
  assert.equal(await token0.balance(alice, Uint8Array.from(subaccount)), 196n);
  assert.deepEqual((await a.status(3n)).legs[0].destination, {owner: alice.toText(), subaccount});
  await admin('set_mode', 0);

  const swap = request(4n, route.pullSwap, 4000n);
  await assert.rejects(a.preview(swap), /Maximum input 3015/);
  const plan = await a.preview({...swap, partial: true});
  assert.equal(plan.swap.minimum, 2995n);
  assert.equal(plan.swap.expected.wallet, 2992n);
  assert.equal(plan.refund.wallet, 983n);
  assert.equal(plan.swap.swapFeeIncluded, 10n);
  assert.equal(plan.budget.walletCost, 4004n);
  await a.fund(plan);
  await token1.fault(2);
  assert.equal(await a.submit(plan), 0);
  await waitFor(pic, desk, 4n, s => s.output.state === 3 && s.refund.state === 4);
  const blocked = await connect(alice).status(4n);
  assert.equal(await b.status(4n), null);
  assert.equal(blocked.decision, 'filled');
  assert.equal(blocked.settled, false);
  assert.deepEqual(blocked.legs.map(l => l.confirmedNet), [4000n, 0n, 983n]);
  assert.equal(blocked.legs[1].next, 'reconcile');
  assert.equal(blocked.legs[1].reserved, 2995n);
  assert.equal(blocked.legs[1].ledger, token1.id.toText());
  assert.equal(blocked.legs[1].block, null);
  assert.equal(await token1.balance(alice), 2992n);
  assert.equal(await desk('reconcile', blocked.id, blocked.legs[1].index), true);
  await waitFor(pic, desk, 4n);
  const done = await a.status(4n);
  assert.equal(done.legs[1].block, 0n);
  assert.equal(done.legs[1].reserved, 0n);
  assert.deepEqual(done.legs.map(l => l.confirmedNet), [4000n, 2992n, 983n]);
  assert.equal(done.settled, true);
  assert.deepEqual((await a.history(1n, 2)).map(op => op.id), [2n, 3n]);
  assert.deepEqual(await a.history(3n), [done]);
  assert.deepEqual(await b.history(), []);
  await assert.rejects(a.submit(plan), /Stale/);
  assert.equal((await token1.history()).log_length, 1n);

  // Only top up the missing part of the staging account. After a reverse
  // direct swap the output is available in the pool and no wallet leg exists.
  const second = await setup(ctx, {fresh: true});
  const wallet2 = wallet({owner: alice, pool: second.canisterId, call: second.desk, now, poolTerms, strictQuotes,
    ledger(id) {
      const actor = pic.createActor(idlFactory, id);
      actor.setPrincipal(alice);
      return actor;
    },
  });
  await second.token0.mint(alice, 2000n);
  await second.token0.stage(alice, 40n);
  const pay = await wallet2.preview(request(1n, route.stagedSwap, 1000n, {input: second.token0.id}));
  assert.equal(pay.budget.topUp, 962n);
  assert.equal(pay.budget.walletCost, 964n);
  assert.throws(() => { pay.intent.amount = 2n; }, TypeError);
  await assert.rejects(wallet2.fund({...pay}), /changed/);
  await wallet2.fund(pay);
  assert.equal(await wallet2.submit(pay), 0);
  await waitFor(pic, second.desk, 1n);
  assert.equal(await second.token0.balance(alice), 994n);
  assert.equal(await second.token1.balance(alice), 993n);
  const token = {input: second.token1.id};
  const deposit1 = await wallet2.preview(request(2n, route.pullDeposit, 900n, token));
  await wallet2.fund(deposit1);
  assert.equal(await wallet2.submit(deposit1), 0);
  await waitFor(pic, second.desk, 2n);
  const first = await wallet2.preview(request(3n, route.direct, 900n, token));
  const direct = await wallet2.preview(request(3n, route.direct, 899n, token));
  await assert.rejects(wallet2.submit(first), /Stale/);
  assert.equal(direct.intent.zero_for_one, false);
  assert.equal(direct.swap.expected.wallet, 0n);
  if (ctx.baseline.wire.submit_detailed) {
    const decision = await wallet2.submitDetailed(direct);
    assert.deepEqual([decision.code,decision.reason,decision.next,decision.high],[0,'accepted','status',3n]);
  } else assert.equal(await wallet2.submit(direct), 0);
  const booked = await wallet2.status(3n);
  assert.deepEqual(booked.legs, []);
  assert.equal(booked.availableCredit, direct.swap.expected.available);
  assert.equal((await wallet2.read()).tokens[0].available, booked.availableCredit);
  assert.equal(await second.token0.balance(alice), 994n);

  if (ctx.baseline.wire.mistransfer_balance) {
    const other = await ledger(ctx, canisterId, 2n);
    await other.mint(alice, 102n);
    await other.stage(alice, 100n);
    assert.equal(await admin('trust_foreign', other.id.toUint8Array(), true), true);
    const recovery = await a.previewRecovery(other.id, 1n, expires);
    assert.equal(recovery.net, 98n);
    assert.equal((await a.recover(recovery)).state, 3);
    assert.equal(await other.balance(alice), 98n);
  }
}
