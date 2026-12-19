// Fresh, activated pool. Financial checks run independently of the export.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory, init} from '../../peers/ledger/idl.mjs';
import {alice, bob, deadline, install, intent, named, waitFor} from '../rehearse.mjs';
import {pulse} from '../automation.mjs';
export {args} from '../chunked.mjs';

const bytes = p => p.toUint8Array();
const account = (owner, sub) => ({owner, subaccount: sub ? [sub] : []});
const guest = Principal.anonymous(), factory = named('matrix-registry');
const agent = named('matrix-delegate'), carol = named('matrix-beneficiary');
const owners = [alice, bob, agent, carol];

async function ledger(ctx, fee) {
  const wasm = await readFile(new URL('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm', import.meta.url));
  const id = await install(ctx, wasm, IDL.encode(init({IDL}), [fee]));
  const as = who => {
    const actor = ctx.pic.createActor(idlFactory, id);
    actor.setPrincipal(who);
    return actor;
  };
  const admin = as(ctx.sender);
  assert.equal(await admin.icrc1_fee(), fee);
  return {id, fee, admin, as,
    balance: (who, sub) => admin.icrc1_balance_of(account(who, sub)),
    history: () => admin.icrc3_get_blocks([{start: 0n, length: 100n}]),
  };
}

async function open(ctx) {
  const {pic, canisterId: pool, baseline, sender} = ctx;
  const ledgers = [await ledger(ctx, 2n), await ledger(ctx, 3n)];
  if (ledgers[0].id.toText() > ledgers[1].id.toText()) ledgers.reverse();
  const [left, right] = ledgers;
  const as = who => (...args) => ctx.callAs(who, baseline, ...args);
  const desk = as(alice), admin = as(sender), creation = 1n;
  const terms = {expires: await deadline(pic), fee0: left.fee, fee1: right.fee};
  assert.equal(await admin('authorize_registry', bytes(factory)), true);
  assert.equal(await as(factory)('activate_pool', creation, bytes(alice), bytes(left.id), bytes(right.id),
    left.fee, right.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  assert.equal(await admin('set_mode', 0), true);
  for (const token of ledgers) assert.equal(await token.balance(pool), 0n);
  return {pic, pool, ledgers, left, right, as, desk, admin, creation, terms,
    admitted: [], completed: [], originals: new Map()};
}

async function fund(f, who, side, net, route) {
  const t = f.ledgers[side], owner = account(who);
  const gross = net + t.fee;
  const zero_for_one = side === 0;
  if (route === 3 || route === 1) {
    const sub = Uint8Array.from(await f.as(who)('staging_subaccount'));
    const staged = account(f.pool, sub);
    if (route === 3) {
      // Mint to the owner's staging account. The pool sweep itself will be block zero.
      await t.admin.mint(staged, gross);
    } else {
      await t.admin.mint(owner, gross + t.fee);
      const sent = await t.as(who).icrc1_transfer({to: staged, amount: gross, from_subaccount: [],
        memo: [], fee: [t.fee], created_at_time: []});
      assert.equal(typeof sent.Ok, 'bigint');
    }
    assert.equal(await t.balance(f.pool, sub), gross);
  } else {
    await t.admin.mint(owner, gross + t.fee);
    const approval = await t.as(who).icrc2_approve({spender: account(f.pool), amount: gross,
      expected_allowance: [0n], expires_at: [f.terms.expires], from_subaccount: [],
      memo: [], fee: [t.fee], created_at_time: []});
    assert.equal(typeof approval.Ok, 'bigint');
  }
  return {zero_for_one, ...f.terms};
}

async function snapshot(desk) {
  const m = await desk('metadata'), p = await desk('pool_terms');
  return {market: {tick: m.tick, sqrt: m.sqrt, active: p.active, tier: p.fee_ppm, spacing: p.spacing},
    inventory: [m.inventory0, m.inventory1], protocol: [p.protocol0, p.protocol1]};
}

async function conserved(f) {
  const m = await f.desk('metadata');
  const accounts = await Promise.all(owners.map(who => f.as(who)('balances')));
  for (const [i, token] of f.ledgers.entries()) {
    const expected = accounts.reduce((sum, a) => sum + a['available' + i] + a['reserved' + i],
      m['inventory' + i]);
    assert.equal(await token.balance(f.pool), expected);
  }
}

// Each decision has a known admission slot, even while some earlier rows
// have no completion sequence. Record the observed market before any
// intervening trade moves it or any order burns its position.
export async function flow(ctx, observe = async () => {}) {
  const f = await open(ctx);
  const {pic, desk, as, left, right, terms} = f;
  const trader = as(bob);
  const next = new Map(owners.map(who => [who, 1n]));
  const instruction = (op, change) => ({
    ...terms, op, position: op === 1 ? 0n : 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, minimum0: 0n, minimum1: 0n, liquidity: [],
    limit: 0, order: 0n, other: bytes(guest), subaccount: [], ...change,
  });
  const complete = async row => {
    const {call, request: q, method} = row;
    row.status = await waitFor(pic, call, q.id);
    if (method) {
      const before = await desk('metadata');
      assert.equal(await call(method, q), 0);
      assert.deepEqual(await desk('metadata'), before);
    }
    f.completed.push(row);
    await observe(f, row);
    return row;
  };
  const send = async (who, fields, held) => {
    const call = as(who), id = next.get(who);
    const request = {...fields, id};
    const method = fields.op === 9 ? null : fields.op ? 'liquidity' : 'submit';
    const before = await snapshot(desk);
    const prior = fields.position ? await desk('position', fields.position) : null;
    const transaction = f.admitted.length + 1;
    if (method) assert.equal(await call(method, request), 0, 'admission ' + transaction);
    else await pulse(pic);
    next.set(who, id + 1n);
    const status = await waitFor(pic, call, id, held);
    const after = await snapshot(desk);
    const entry = (await call('operation_page', id - 1n, 1)).rows[0];
    assert.deepEqual(entry.status, status);
    const position = fields.op ? await desk('position', entry.position) : null;
    const row = {transaction, owner: bytes(who), call, request, method, before, prior, after, entry, position, status};
    f.admitted.push(row);
    if (fields.op === 7) f.originals.set(entry.order, row);
    if (!held) return complete(row);
    assert.equal(status.settled, false);
    await observe(f, null);
    return row;
  };
  const swap = async (route, side, amount, partial = false, bound, held) => {
    const quote = await trader('quote', side === 0, amount);
    assert.ok(quote.gross > 0n);
    if (route) await fund(f, bob, side, amount, route);
    const minimum = bound ?? quote.gross;
    const request = intent(0, route, amount, {...terms, zero_for_one: side === 0, minimum, partial});
    const row = await send(bob, request, held);
    const op = row.status;
    if (bound > quote.gross) {
      assert.deepEqual([op.decision, op.used, op.gross, op.output.state, op.refund.gross], [3, 0n, 0n, 0, amount]);
    } else {
      assert.deepEqual([op.decision, op.used, op.gross, op.fee, op.tick],
        [2, quote.used, quote.gross, quote.fee, quote.tick]);
      assert.equal(quote.used < amount, partial);
    }
    return row;
  };

  await observe(f, null);
  const staged = await send(alice, intent(0, 3, 20000n + left.fee, await fund(f, alice, 0, 20000n, 3)));
  assert.equal(staged.status.funding.block.some, 0n);
  await send(alice, intent(0, 4, 20000n, await fund(f, alice, 1, 20000n, 4)));
  await right.admin.set_fault(2);
  const mint = await send(alice, instruction(1, {lower: -60, upper: 60, desired0: 1500n,
    desired1: 2500n, liquidity: [500775n]}), s => s.refund.state === 3);
  assert.equal(mint.status.refund.gross, 1000n);
  const increase = await send(alice, instruction(2, {desired0: 1500n, desired1: 1500n + right.fee,
    liquidity: [500775n]}));
  assert.deepEqual([increase.status.refund.state, increase.status.refund.gross], [6, right.fee]);
  assert.deepEqual(increase.position.liquidity, [1001550n, 0n]);
  for (const i of [0, 1]) await send(bob, intent(0, 4, 20000n, await fund(f, bob, i, 20000n, 4)));
  await swap(0, 0, 1000n);
  assert.notDeepEqual((await snapshot(desk)).market, mint.after.market);
  assert.equal(await desk('reconcile_at', mint.request.id, 2, 2n), true);
  await complete(mint);
  await conserved(f);

  const old = await trader('balances');
  const direct = (await swap(0, 0, 7000n, true)).status;
  const moved = await trader('balances');
  assert.deepEqual([old.available0 - moved.available0, moved.available1 - old.available1],
    [direct.used, direct.gross]);
  await swap(1, 1, 1000n);
  const missing = (await left.history()).log_length;
  await left.admin.set_fault(2);
  const delayed = await swap(2, 1, 8000n, true, undefined, s => s.output.state === 3 && s.refund.state === 4);
  assert.equal(delayed.status.refund.gross, delayed.request.amount - delayed.status.used);
  await swap(0, 0, 1000n);
  assert.notDeepEqual((await snapshot(desk)).market.sqrt, delayed.after.market.sqrt);
  assert.equal(await trader('reconcile_at', delayed.request.id, 1, missing - 1n), false);
  assert.equal(await trader('reconcile_at', delayed.request.id, 1, missing), true);
  assert.equal(await trader('reconcile_at', delayed.request.id, 1, missing), false);
  await complete(delayed);
  const refund = await swap(2, 0, 1000n, false, 2000n);
  assert.equal(refund.status.refund.state, 4);
  const max = await trader('quote', true, 20000n);
  await right.admin.set_fault(1);
  const released = await swap(2, 0, max.used + left.fee, true);
  assert.deepEqual([released.status.output.state, released.status.refund.state,
    released.status.refund.gross], [5, 6, left.fee]);
  await conserved(f);

  const sub = Uint8Array.from({length: 32}, () => 37);
  await left.admin.set_fee(left.fee + 1n);
  const hold = await send(bob, intent(0, 5, 1000n, {...terms, subaccount: [...sub]}),
    s => s.output.state === 7);
  assert.equal(await trader('resume', hold.request.id), false);
  await left.admin.set_fee(left.fee);
  assert.equal(await trader('resume', hold.request.id), true);
  await complete(hold);
  assert.equal(await left.balance(bob, sub), 1000n - left.fee);
  await right.admin.set_fault(1);
  const denied = await send(bob, intent(0, 4, 1000n, await fund(f, bob, 1, 1000n, 4)));
  assert.deepEqual([denied.status.decision, denied.status.funding.state], [4, 5]);

  // Restore an interior price so a full close has two principal payments.
  await swap(0, 1, 3000n);
  const approval = await send(alice, instruction(5, {other: bytes(agent)}));
  const transfer = await send(agent, instruction(6, {other: bytes(carol), order: approval.position.approval_version}));
  assert.deepEqual([transfer.prior.owner, transfer.position.owner], [bytes(alice), bytes(carol)]);
  assert.ok(transfer.position.income0 > 0n && transfer.position.income1 > 0n);
  const claim = await send(carol, instruction(3, {minimum0: transfer.position.income0,
    minimum1: transfer.position.income1, subaccount: [...sub]}));
  assert.deepEqual([claim.status.output.gross, claim.status.refund.gross],
    [transfer.position.income0, transfer.position.income1]);
  const half = await send(carol, instruction(4, {liquidity: [500775n],
    minimum0: claim.position.principal0 / 2n, minimum1: claim.position.principal1 / 2n}));
  assert.deepEqual(half.position.liquidity, [500775n, 0n]);
  assert.deepEqual([half.status.output.gross, half.status.refund.gross],
    [claim.position.principal0 / 2n, claim.position.principal1 / 2n]);
  const close = await send(carol, instruction(4, {liquidity: half.position.liquidity}));
  assert.deepEqual([close.position.id, close.status.output.state, close.status.refund.state], [0n, 4, 4]);
  await conserved(f);

  for (const position of [2n, 3n]) {
    await send(alice, instruction(1, {lower: 60, upper: 180, desired0: 3000n}));
    const order = await send(alice, instruction(7, {position, limit: 120}));
    if (position === 2n) {
      const canceled = await send(alice, instruction(8, {position, order: order.entry.order}));
      assert.deepEqual([canceled.entry.order_state, canceled.status.output.state], [4, 4]);
      continue;
    }
    await swap(0, 1, 3047n);
    await pulse(pic);
    const generation = await desk('active_worker');
    assert.ok(generation > 0n);
    const worker = await send(alice, instruction(9, {position, order: order.entry.order, liquidity: [generation]}));
    assert.deepEqual([worker.entry.automatic, worker.entry.order_state, worker.status.refund.gross],
      [true, 3, 3044n]);
    assert.equal(await desk('active_worker'), 0n);
  }
  const live = await send(alice, instruction(1, {lower: 60, upper: 180, desired1: 3000n}));
  assert.equal(live.position.id, 4n);
  await conserved(f);
  assert.equal(f.completed.length, f.admitted.length);
  assert.equal((await f.admin('operator_health')).admissions, f.admitted.length);
  return f;
}

// Financial control on the frozen predecessor, without an export API.
export async function seed(ctx) {
  const f = await flow(ctx);
  return f.completed.length + ' settled operations in one activated pool.';
}
