// Fresh unseeded image, RANGESWAP_CONTINUED_ROWS=32767. Preserve the real
// prefix and use the final ordinary row to transfer the owner's only LP.
import assert from 'node:assert/strict';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {alice, intent, waitFor} from '../rehearse.mjs';
import {seed as prefix} from '../continued.mjs';
import {pocket} from '../../services/upgrades/pocket.mjs';
import {ledgerEvidence} from './matrix.mjs';
export {args} from '../chunked.mjs';

const MAX = (1n << 64n) - 1n;
const amount = 4000n;

async function settled(pic, desk, id, state) {
  for (let turn = 0; turn < 80; turn++) {
    const op = await desk('renewal_status', true, id);
    if (op.output.state === state) return op;
    await pic.tick(2);
  }
  assert.fail('renewal ' + id + ' did not reach leg state ' + state);
}

export async function seed(ctx) {
  assert.equal(process.env.RANGESWAP_CONTINUED_ROWS, '32767');
  const {baseline, canisterId: pool, pic, sender} = ctx;
  assert.ok(baseline.wire.transaction_archive);
  const {before, fees, mint, last, ledgers} = await prefix(ctx);
  const desk = (...args) => ctx.callAs(alice, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const [left, right] = ledgers;
  const peer = pic.createActor(idlFactory, left.id);
  peer.setPrincipal(sender);
  assert.equal(await pocket(ctx).pause(pool.toText(), false), true);
  assert.equal(await admin('set_mode', 0), true);
  const give = {...mint, op: 6, id: BigInt(last + 1), position: 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, other: before.rows[1].pos.owner};
  assert.equal(await desk('liquidity', give), 0);
  assert.equal((await admin('get_swap_record_state')).completed, 32768);
  for (let i = 0; i < 8; i++) {
    await peer.set_fault(1);
    const q = intent(MAX - 15n + BigInt(i), 5, amount, fees);
    assert.equal(await desk('submit', q), 0);
    assert.equal((await waitFor(pic, desk, q.id)).output.state, 5);
  }
  assert.equal(await desk('submit', intent(MAX - 7n, 5, amount, fees)), 4);
  const tail = () => admin('read_transactions', {some: 32768}, null);
  const protectedRows = await tail();
  assert.equal(protectedRows.rows.length, 8);
  for (const [i, {record: r}] of protectedRows.rows.entries()) {
    assert.deepEqual([r.id, r.route, r.output.state, r.output.kept, r.output.net, r.output.block],
      [MAX - 15n + BigInt(i), 5, 5, amount, 0n, null]);
  }
  const renew = async id => {
    const room = await desk('renewal_capacity', true);
    assert.deepEqual([room.reason, room.next, room.available], ['ready', id, amount]);
    const terms = {id, amount, zero_for_one: true, ledger: left.id.toUint8Array(), epoch: room.epoch,
      fee0: left.fee, fee1: right.fee, expires: (BigInt(Math.floor(await pic.getTime())) + 180000n) * 1000000n};
    assert.equal((await desk('renew_withdrawal', terms)).code, 0);
    assert.equal((await desk('renew_withdrawal', terms)).code, 0);
    return terms;
  };
  await peer.set_fee(left.fee + 1n);
  const first = await renew(1n);
  await settled(pic, desk, 1n, 5);
  const denied = await tail();
  assert.equal(denied.rows.length, 9);
  assert.deepEqual(denied.rows.slice(0, 8), protectedRows.rows);
  await peer.set_fee(left.fee);
  await pic.advanceTime(901000);
  await pic.tick(2);
  await peer.set_fault(2);
  const second = await renew(2n);
  await settled(pic, desk, 2n, 3);
  assert.deepEqual(await tail(), denied);
  assert.equal(await left.balance(alice), amount - left.fee);
  assert.equal((await desk('balances')).reserved0, amount);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 1n), false);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 2n), true);
  await settled(pic, desk, 2n, 4);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 2n), false);
  const page = await tail();
  assert.deepEqual(page.rows.slice(0, 9), denied.rows);
  assert.equal(page.rows.length, 10);
  assert.deepEqual([page.state.completed, page.state.visible, page.state.pending], [32778, 32778, 32778]);
  const initial = (await admin('transaction_archive', 0, {some: 2})).rows;
  for (const [i, q] of [first, second].entries()) {
    const event = page.rows[8 + i], r = event.record;
    assert.deepEqual([event.sequence, event.transaction], [32777 + i, 32777 + i]);
    assert.deepEqual([r.owner, r.route, r.id, r.zero_for_one, r.requested, r.expires, r.decision],
      [alice.toUint8Array(), 7, q.id, true, amount, q.expires, 6]);
    assert.deepEqual([r.funding.state, r.output.asset, r.output.gross, r.output.fee, r.refund.state],
      [0, 0, amount, left.fee, 0]);
    assert.deepEqual([r.output.state, r.output.fee_refusals, r.output.kept, r.output.net],
      i ? [4, 0, 0n, amount - left.fee] : [5, 1, amount, 0n]);
    assert.equal(r.output.block?.some, i ? 2n : undefined);
    assert.equal(r.liquidity, null);
    assert.deepEqual(r.market.some.sqrt, before.meta.sqrt);
    assert.deepEqual([initial[i].record.id, initial[i].record.route], [q.id, 4]);
    assert.equal((await desk('operation', q.id)).route, 4);
  }
  const b = await desk('balances');
  assert.deepEqual([b.high, b.available0, b.available1, b.reserved0, b.reserved1],
    [MAX - 8n, 0n, amount, 0n, 0n]);
  assert.equal(await left.balance(pool), 96000n);
  assert.equal(await right.balance(pool), 100000n);
  await ledgerEvidence({pool, ledgers}, [...initial, ...page.rows]);
  return '32,778 terminal rows, including two independent renewal IDs and one verified lost payment.';
}
