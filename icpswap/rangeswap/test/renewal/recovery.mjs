// Populated C11 KEEP. Both assets start with eight definitively refused
// protected exits, 4,000 unused per ledger and no representable next ID.
import assert from 'node:assert/strict';
import {alice, bob} from '../../test/rehearse.mjs';
import {pocket} from '../../services/upgrades/pocket.mjs';
import {trapped} from './terminal.mjs';
export {args, seed} from './terminal.mjs';

const MAX = (1n << 64n) - 1n;
const GROSS = 4000n;
const user = (ctx, image, who = alice) => (...args) => ctx.callAs(who, image, ...args);
const clock = async pic => BigInt(Math.floor(await pic.getTime())) * 1000000n;
const request = async (pic, room, zero_for_one) => ({
  id: room.next, zero_for_one, ledger: room.ledger, amount: room.available,
  fee0: room.fee0, fee1: room.fee1, epoch: room.epoch, expires: await clock(pic) + 180000000000n,
});
async function poll(pic, desk, terms, state) {
  let op;
  for (let i = 0; i < 80; i++) {
    op = await desk('renewal_status', terms.zero_for_one, terms.id);
    if (op.output.state === state) break;
    await pic.tick(2);
  }
  assert.deepEqual([op.route, op.id, op.zero_for_one, op.requested, op.output.gross,
    op.decision, op.output.fee, op.output.state, op.settled],
    [7, terms.id, terms.zero_for_one, GROSS, GROSS, 6, terms.zero_for_one ? terms.fee0 : terms.fee1,
      state, state !== 3]);
  return op;
}

async function replay(desk, terms) {
  const before = await desk('metadata');
  assert.equal((await desk('renew_withdrawal', terms)).code, 0);
  assert.equal((await desk('renew_withdrawal', {...terms, amount: GROSS - 1n})).code, 2);
  assert.deepEqual(await desk('metadata'), before);
}

async function denied(desk, terms, reason = 'stale_exit_terms') {
  const before = await desk('metadata');
  const result = await desk('renew_withdrawal', terms);
  assert.notEqual(result.code, 0);
  assert.equal(result.reason, reason);
  assert.equal((await desk('renewal_status', terms.zero_for_one, terms.id)).id, 0n);
  assert.deepEqual(await desk('metadata'), before);
}

async function kept(ctx, call) {
  const {saved} = ctx.state;
  assert.equal((await call('balances')).high, MAX);
  assert.deepEqual(await call('operation_page', MAX - 16n, 16), saved.history);
  assert.deepEqual(await call('operation_page', 0n, 16), saved.first);
  assert.deepEqual((await call('operation_page', MAX, 1)).rows, []);
  assert.deepEqual(await call('position', 1n), saved.position);
  const r = await call('admission_capacity');
  assert.deepEqual([r.exit_attempts0, r.exit_attempts1, r.pending, r.ordinary_remaining], [0, 0, 0, 0]);
}

async function settledLog(admin, slot, terms, tag) {
  const {ok: page} = await admin('debug_log', {some: 4}, null, 4);
  assert.deepEqual(page.entries.map(e => e.tag), ['withdrawal_renewed', 'assigned', 'send_recorded', tag]);
  const paid = tag === 'receipt_recorded';
  for (const e of page.entries) {
    assert.deepEqual([e.slot.some, e.request.some, e.route.some, e.leg.some,
      e.decision_at_revision.some, e.leg_state_at_revision.some, e.settled_at_revision.some],
      [slot, terms.id, 7, 1, 6, paid ? 4 : 5, true]);
  }
  assert.equal(page.entries.at(-1).ledger_block?.some, paid ? 2n : undefined);
}

async function guards(ctx, desk, admin) {
  const {pic, current} = ctx;
  const capacity = () => desk('renewal_capacity', true);
  const paused = await capacity();
  assert.equal(paused.reason, 'policy_denied');
  await denied(desk, await request(pic, paused, true), paused.reason);
  assert.equal(await admin('set_mode', 1), true);
  assert.equal((await capacity()).reason, 'ready');
  assert.equal(await admin('set_access', alice.toUint8Array(), 1), true);
  const blocked = await capacity();
  assert.equal(blocked.reason, 'policy_denied');
  await denied(desk, await request(pic, blocked, true), blocked.reason);
  assert.equal(await admin('set_access', alice.toUint8Array(), 0), true);
  const ready = await capacity(), terms = await request(pic, ready, true);
  assert.deepEqual([ready.reason, ready.protected_remaining, ready.available, ready.reserved,
    ready.pending, ready.positions, ready.next], ['ready', 8, GROSS, 0n, 0, 0, 1n]);
  assert.equal(ready.shared_remaining, 65536);
  await denied(user(ctx, current, bob), terms, 'not_exhausted');
  await denied(desk, {...terms, amount: GROSS - 1n});
  await denied(desk, {...terms, ledger: ctx.state.ledgers[1].id.toUint8Array()});
  await denied(desk, {...terms, expires: await clock(pic) + 360000000000n}, 'invalid_terms');
  await denied(desk, {...terms, epoch: terms.epoch + 1n});
  await denied(desk, {...terms, fee0: terms.fee0 + 1n});
  assert.deepEqual(await capacity(), ready);
  return ready.shared_remaining;
}

// The first renewal receives a real BadFee from the peer. Keep the agreed
// terms on that row. Fresh requests have to use the refreshed fee.
async function refusedThenPaid(ctx, desk, admin, shared) {
  const {pic, state, canisterId} = ctx;
  const [actor] = state.actors, [ledger] = state.ledgers;
  const rows = [];
  for (let i = 0; i < 10; i++) {
    const room = await desk('renewal_capacity', true);
    const terms = await request(pic, room, true);
    assert.deepEqual([room.reason, room.next, room.available, room.reserved, room.protected_remaining,
      room.shared_remaining, room.fee0], ['ready', BigInt(i + 1), GROSS, 0n, Math.max(8 - i, 0),
      shared - Math.max(0, i - 8), ledger.fee + (i ? 1n : 0n)]);
    if (!i) await actor.set_fee(ledger.fee + 1n);
    else if (i < 9) await actor.set_fault(1);
    if (i === 1) await denied(desk, {...terms, fee0: ledger.fee});
    const records = (await desk('metadata')).records;
    const result = await desk('renew_withdrawal', terms);
    assert.deepEqual([result.code, result.id], [0, terms.id], result.reason);
    const paid = i === 9;
    const op = await poll(pic, desk, terms, paid ? 4 : 5);
    assert.equal((await desk('metadata')).records, records + 4n);
    await settledLog(admin, state.saved.room.admissions + i, terms,
      paid ? 'receipt_recorded' : i ? 'transfer_refused' : 'fee_refused');
    if (paid) assert.equal(op.output.block.some, 2n);
    else assert.equal(op.output.block, null);
    rows.push({op, terms});
    await replay(desk, terms);
    assert.equal(await desk('resume_renewal', true, terms.id), false);
    const b = await desk('balances');
    assert.deepEqual([b.high, b.available0, b.available1, b.reserved0, b.reserved1],
      [MAX, paid ? 0n : GROSS, GROSS, 0n, 0n]);
    assert.equal(await ledger.balance(alice), paid ? GROSS - room.fee0 : 0n);
    assert.equal(await ledger.balance(canisterId), paid ? 96000n : 100000n);
    assert.equal((await ledger.history()).log_length, paid ? 3n : 2n);
    if (paid) {
      assert.equal(await desk('verify_renewal_receipt', true, terms.id, 2n), true);
      assert.equal(await desk('reconcile_renewal_at', true, terms.id, 2n), false);
      break;
    }
    if (!i) assert.equal(await admin('refresh_fees'), true);
    const cooling = await desk('renewal_capacity', true);
    assert.equal(cooling.reason, 'cooldown');
    assert.ok(cooling.retry_at > await clock(pic));
    await denied(desk, await request(pic, cooling, true), 'cooldown');
    await pic.advanceTime(901000);
    await pic.tick(2);
  }
  return rows;
}

// The other asset owns an independent counter. Its first ID already names
// both an old ordinary deposit and a token0 renewal. No caller may reuse a
// receipt from those operations to settle this lost response.
async function uncertain(ctx, desk, admin, shared) {
  const {pic, state, canisterId, current} = ctx;
  const room = await desk('renewal_capacity', false);
  assert.deepEqual([room.reason, room.next, room.protected_remaining, room.shared_remaining],
    ['ready', 1n, 8, shared - 2]);
  const terms = await request(pic, room, false);
  const actor = state.actors[1], ledger = state.ledgers[1];
  await actor.set_fault(2);
  const result = await desk('renew_withdrawal', terms);
  assert.deepEqual([result.code, result.id], [0, 1n]);
  const held = await poll(pic, desk, terms, 3);
  assert.equal(held.output.block, null);
  const balance = await desk('balances');
  assert.deepEqual([balance.available1, balance.reserved1, balance.high], [0n, GROSS, MAX]);
  const open = await admin('open_obligations', 0, 16);
  assert.equal(open.length, 1);
  assert.deepEqual([open[0].cursor, open[0].owner, open[0].id, open[0].output],
    [32795, alice.toUint8Array(), 1n, held.output]);
  // Legacy #1 was the accepted deposit. Its receipt remains on the
  // funding leg and never authorizes payment of either renewal #1.
  const first = state.saved.first.rows[0].status;
  assert.deepEqual(await desk('operation', 1n), first);
  assert.deepEqual([first.route, first.funding.block.some], [4, 1n]);
  assert.equal(await desk('verify_receipt', 1n, 0, 1n), true);
  assert.equal(await desk('reconcile_at', 1n, 1, 2n), false);
  assert.equal((await desk('renewal_status', true, 1n)).output.state, 5);
  assert.equal(await ledger.balance(alice), GROSS - room.fee1);
  assert.equal(await ledger.balance(canisterId), 96000n);
  const chain = await ledger.history();
  assert.equal(chain.log_length, 3n);
  await replay(desk, terms);
  const other = user(ctx, current, bob);
  assert.equal((await other('renewal_status', false, 1n)).id, 0n);
  assert.equal(await other('reconcile_renewal_at', false, 1n, 2n), false);
  assert.equal(await desk('reconcile_renewal_at', true, 1n, 2n), false);
  assert.equal(await desk('reconcile_renewal_at', false, 1n, 1n), false);
  await pic.advanceTime(901000);
  await pic.tick(2);
  assert.equal(await desk('resume_renewal', false, 1n), false);
  await denied(desk, {...terms, id: 2n, expires: await clock(pic) + 180000000000n}, 'pending_obligation');
  assert.deepEqual(await desk('renewal_status', false, 1n), held);
  assert.deepEqual(await desk('balances'), balance);
  assert.equal(await desk('verify_renewal_receipt', false, 1n, 2n), true);
  assert.deepEqual(await desk('balances'), balance);
  assert.equal(await desk('reconcile_renewal_at', false, 1n, 2n), true);
  const paid = await poll(pic, desk, terms, 4);
  assert.equal(paid.output.block.some, 2n);
  await settledLog(admin, state.saved.room.admissions + 10, terms, 'receipt_recorded');
  assert.equal(await desk('reconcile_renewal_at', false, 1n, 2n), false);
  assert.equal(await desk('verify_renewal_receipt', false, 1n, 2n), true);
  assert.deepEqual(await ledger.history(), chain);
  return {op: paid, terms};
}

export async function verify(ctx) {
  const {baseline, current, canisterId, state} = ctx;
  const desk = user(ctx, current), old = user(ctx, baseline);
  const admin = (...args) => ctx.call(current, ...args);
  assert.equal((await pocket(ctx).status(canisterId.toText())).digest, current.wasmSha256);
  assert.equal(current.wire.configure, undefined);
  assert.equal(baseline.wire.renew_withdrawal, undefined);
  for (const image of [baseline, current]) {
    const after = await trapped(ctx, image, state.ledgers);
    assert.ok(after.room.record_limit >= state.saved.room.record_limit);
    assert.deepEqual({...after.room, record_limit: state.saved.room.record_limit}, {...state.saved.room});
    assert.deepEqual({...after, room: state.saved.room}, state.saved);
  }
  const shared = await guards(ctx, desk, admin);
  const rows = await refusedThenPaid(ctx, desk, admin, shared);
  await kept(ctx, old);
  rows.push(await uncertain(ctx, desk, admin, shared));
  for (const {op, terms} of rows) {
    await replay(desk, terms);
    assert.deepEqual(await desk('renewal_status', terms.zero_for_one, terms.id), op);
  }
  for (const previous of state.requests) assert.equal(await old('submit', previous), 0);
  for (const read of [old, desk]) {
    await kept(ctx, read);
    const b = await read('balances');
    assert.deepEqual([b.available0, b.available1, b.reserved0, b.reserved1], [0n, 0n, 0n, 0n]);
  }
  const meta = await old('metadata');
  assert.deepEqual(meta, await desk('metadata'));
  for (const [i, token] of state.ledgers.entries()) {
    const room = await desk('renewal_capacity', !i);
    assert.deepEqual([room.reason, room.next, room.attempts, room.protected_remaining,
      room.shared_remaining, room.available, room.reserved, room.pending],
      ['below_fee', i ? 2n : 11n, 0, i ? 7 : 0, shared - 2, 0n, 0n, 0]);
    const chain = await token.history();
    assert.equal(chain.log_length, 3n);
    assert.deepEqual(chain.blocks.slice(0, 2), state.saved.peers[i].chain.blocks);
    assert.equal(await token.balance(alice), GROSS - meta['fee' + i]);
    assert.equal(await token.balance(canisterId), meta['inventory' + i]);
  }
  const h = await admin('operator_health');
  assert.deepEqual([h.admissions, h.records, h.users, h.pending_operations,
    h.workflow_pending, h.logical_calls, h.physical_calls],
    [32795, meta.records, 32, 0, 0, 0, 0]);
  assert.deepEqual(await admin('open_obligations', 0, 16), []);
  state.renewals = rows;
  return 'Restored 32,784 requests with u64::MAX and both original exit budgets exhausted. '
    + 'Nine renewed refusals, two shared slots, two payments on separate ledgers at block 2. '
    + 'One lost reply reconciled. Preserved original history and high. '
    + h.admissions + ' admissions and ' + h.records + ' records.';
}
