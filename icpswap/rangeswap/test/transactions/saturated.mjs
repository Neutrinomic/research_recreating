// Local unseeded C12 -> C13 KEEP. Set RANGESWAP_CONTINUED_ROWS=32766.
// The final ordinary withdrawal remains held across KEEP. Resolve a later
// lost renewal reply first, since Takt must drain before the upgrade.
import assert from 'node:assert/strict';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {pocket} from '../../services/upgrades/pocket.mjs';
import {alice, bob, deadline, intent, named, waitFor} from '../rehearse.mjs';
import {seed as prefix} from '../continued.mjs';
import {shutdown} from './keep.mjs';
import {ledgerEvidence} from './matrix.mjs';
import {bytes, reader, some} from './populate.mjs';
export {args} from '../chunked.mjs';

const boundary = 32768;
const end = boundary + 10;
const legacy = end - 1;
const amount = 4000n;
const max = (1n << 64n) - 1n;
const oversized = 0xffffffff;

async function renew(pic, desk, token, id, expected) {
  const room = await desk('renewal_capacity', true);
  assert.deepEqual([room.reason, room.next, room.available], ['ready', id, amount]);
  const q = {id, amount, zero_for_one: true, ledger: bytes(token.id), epoch: room.epoch,
    fee0: room.fee0, fee1: room.fee1, expires: (BigInt(Math.floor(await pic.getTime())) + 180000n) * 1000000n};
  assert.equal((await desk('renew_withdrawal', q)).code, 0);
  return renewalStatus(pic, desk, id, expected);
}

async function renewalStatus(pic, desk, id, expected) {
  for (let turn = 0; turn < 80; turn++) {
    const op = await desk('renewal_status', true, id);
    if (op.output.state === expected) return op;
    await pic.tick(2);
  }
  assert.fail('renewal did not reach expected state ' + expected);
}

export async function seed(ctx) {
  assert.equal(process.env.RANGESWAP_CONTINUED_ROWS, String(boundary - 2));
  assert.equal(ctx.baseline.wire.transaction_archive, undefined);
  const {pic, canisterId: pool, baseline, sender} = ctx;
  const island = pocket(ctx);
  const {before, fees, mint, last, ledgers} = await prefix(ctx);
  const [left, right] = ledgers;
  const desk = reader(ctx, baseline, alice), admin = reader(ctx, baseline);
  const peers = ledgers.map(token => {
    const peer = pic.createActor(idlFactory, token.id);
    peer.setPrincipal(sender);
    return peer;
  });
  assert.equal(await island.pause(pool.toText(), false), true);
  assert.equal(await admin('set_mode', 0), true);
  const receiver = named('continued-1');
  const give = {...mint, op: 6, id: BigInt(last + 1), position: 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, other: bytes(receiver)};
  assert.equal(await desk('liquidity', give), 0);
  const withdrawal = intent(last + 2, 5, amount, {...fees, zero_for_one: false});
  await peers[1].set_fee(right.fee + 1n);
  assert.equal(await desk('submit', withdrawal), 0);
  const first = await waitFor(pic, desk, withdrawal.id, r => r.output.state === 7);
  await peers[1].set_fee(right.fee);
  assert.equal((await admin('operator_health')).admissions, boundary);
  // Use terminal IDs to consume only the eight protected token0 attempts.
  for (let i = 0; i < 8; i++) {
    await peers[0].set_fault(1);
    const q = intent(max - 15n + BigInt(i), 5, amount, fees);
    assert.equal(await desk('submit', q), 0);
    assert.equal((await waitFor(pic, desk, q.id)).output.state, 5);
  }
  await peers[0].set_fee(left.fee + 1n);
  await renew(pic, desk, left, 1n, 5);
  await peers[0].set_fee(left.fee);
  await pic.advanceTime(901000);
  await pic.tick(2);
  await peers[0].set_fault(2);
  await renew(pic, desk, left, 2n, 3);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 1n), false);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 2n), true);
  // The callback accepts evidence before Takt applies the receipt.
  const second = await renewalStatus(pic, desk, 2n, 4);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 2n), false);
  await shutdown({pic, admin}, false);
  const h = await admin('operator_health'), balance = await desk('balances');
  assert.deepEqual([h.admissions, h.pending_operations], [end, 1]);
  assert.deepEqual([h.workflow_pending, h.logical_calls, h.physical_calls], [0, 0, 0]);
  assert.deepEqual([balance.high, balance.reserved0, balance.reserved1], [max - 8n, 0n, amount]);
  assert.equal(await left.balance(alice), amount - left.fee);
  assert.equal(await right.balance(alice), 0n);
  const tip = (await admin('debug_log', some(1), null, 1)).ok;
  const approve = {...give, op: 5, id: before.rows[1].balance.high + 1n,
    other: bytes(bob), expires: await deadline(pic)};
  return {ledgers, first, second, balance, receiver, approve, height: h.records, hash: tip.tip.some};
}

function physical(sequence) {
  if (sequence < boundary) return sequence;
  if (sequence <= legacy) return sequence + 1;
  // Fresh LP approval, then the much older withdrawal.
  return [end + 1, boundary][sequence - legacy - 1];
}

async function drain(read, initial, ledgers, pool) {
  const ack = rows => read('delete_synced_data', initial.pool, initial.creation, rows);
  const total = end + 1, high = total - 100;
  const pending = limit => read('get_pending_sync_data', some(limit));
  const archive = after => read('transaction_archive', after, some(oversized));
  const first = (await archive(0)).rows.slice(0, 2);
  // Follow the pending index right up to a full final page. Validate every
  // ordinal and physical row, including those from concurrent ingress rounds.
  for (let after = 0; after < high;) {
    const count = Math.min(100, high - after);
    const page = await pending(count);
    assert.equal(page.state.acknowledged, after);
    assert.equal(page.rows.length, count);
    for (const row of page.rows) {
      after++;
      assert.equal(row.sequence, after);
      assert.equal(row.transaction, physical(after));
      assert.equal(row.record.market, null);
    }
    assert.equal(await ack(page.rows), true);
  }
  const recent = await archive(high);
  assert.deepEqual(await pending(oversized), recent);
  assert.deepEqual(await read('read_transactions', some(high), null), recent);
  assert.deepEqual([recent.rows.length, recent.state.pending], [100, 100]);
  for (const [i, row] of recent.rows.entries()) {
    assert.equal(row.sequence, high + i + 1);
    assert.equal(row.transaction, physical(row.sequence));
    assert.equal(row.record.market !== null, row.transaction === end + 1);
  }
  const tail = recent.rows.slice(-12).map(row => row.record);
  for (const [i, row] of tail.slice(0, 8).entries()) {
    assert.deepEqual([row.id, row.route, row.output.state, row.output.kept],
      [max - 15n + BigInt(i), 5, 5, amount]);
  }
  assert.deepEqual(tail.slice(8).map(r => [r.route, r.output.state]), [[7, 5], [7, 4], [6, 0], [5, 4]]);
  assert.deepEqual(tail.slice(8, 10).map(r => r.id), [1n, 2n]);
  assert.equal(tail[10].liquidity.some.op, 5);
  assert.ok(tail[10].liquidity.some.commit.some);
  assert.equal(tail[11].output.fee_refusals, 1);
  await ledgerEvidence({ledgers, pool}, [...first, ...recent.rows]);
  const bad = recent.rows.slice();
  bad[99] = {...bad[99], transaction: end};
  assert.equal(await ack(bad), false);
  assert.deepEqual(await pending(100), recent);
  assert.equal(await ack(recent.rows), true);
  assert.equal(await ack(recent.rows), true);
  const empty = await pending(100);
  assert.deepEqual([empty.state.acknowledged, empty.state.pending, empty.rows], [total, 0, []]);
  assert.deepEqual((await archive(high)).rows, recent.rows);
  assert.deepEqual((await archive(total)).rows, []);
  assert.deepEqual((await archive(oversized)).rows, []);
}

export async function verify(ctx) {
  const {ledgers, first, second, balance, receiver, approve, height, hash} = ctx.state;
  const {canisterId: pool, baseline, current} = ctx;
  const desk = reader(ctx, baseline, alice), owner = reader(ctx, baseline, receiver);
  const read = reader(ctx, current);
  const checkpoint = await read('transaction_checkpoint');
  assert.equal(checkpoint.height, height);
  assert.deepEqual([...checkpoint.hash], [...hash]);
  assert.deepEqual(await desk('operation', first.id), first);
  assert.deepEqual(await desk('renewal_status', true, 2n), second);
  assert.deepEqual(await desk('balances'), balance);
  const initial = await read('get_swap_record_state');
  assert.deepEqual([initial.legacy_end, initial.legacy_total, initial.visible, initial.completed,
    initial.pending, initial.scanned, initial.acknowledged], [end, legacy, 0, legacy, legacy, 0, 0]);
  const scan = limit => read('prepare_transaction_index', limit);
  assert.deepEqual(await scan(0), initial);
  assert.deepEqual({...await scan(oversized)}, {...initial, scanned: 100, visible: 100});
  assert.equal(await read('set_mode', 0), true);
  assert.equal(await desk('reconcile_renewal_at', true, 2n, 2n), false);
  assert.equal(await owner('liquidity', approve), 0);
  assert.equal(await owner('liquidity', approve), 0);
  const hidden = after => read('transaction_archive', after, null);
  assert.deepEqual((await hidden(100)).rows, []);
  let scanned = 100;
  while (scanned < boundary) {
    const step = Math.min(100, boundary - scanned);
    const state = await scan(step === 100 ? oversized : step);
    scanned += step;
    assert.deepEqual([state.scanned, state.visible, state.completed, state.pending],
      [scanned, Math.min(scanned, boundary - 1), end, end]);
  }
  // The original withdrawal was scanned as unsettled. Resume it using
  // the old client only after the new LP operation has committed.
  assert.equal(await desk('resume', first.id), true);
  const paid = await waitFor(ctx.pic, desk, first.id);
  assert.equal(paid.output.block.some, 2n);
  assert.equal(await desk('resume', first.id), false);
  assert.deepEqual((await hidden(boundary - 1)).rows, []);
  const done = await scan(oversized);
  assert.deepEqual([done.scanned, done.visible, done.completed, done.pending], [end, end + 1, end + 1, end + 1]);
  assert.deepEqual(await scan(oversized), done);
  const records = (await read('operator_health')).records;
  await drain(read, initial, ledgers, pool);
  assert.equal((await read('operator_health')).records, records);
  assert.deepEqual(await read('transaction_checkpoint'), checkpoint);
  const b = await desk('balances');
  assert.deepEqual([b.high, b.available0, b.available1, b.reserved0, b.reserved1], [max - 8n, 0n, 0n, 0n, 0n]);
  for (const token of ledgers) {
    assert.equal(await token.balance(pool), 96000n);
    assert.equal(await token.balance(alice), amount - token.fee);
    assert.equal((await token.history()).log_length, 3n);
  }
  return 'C12 retained 32,778 rows including a fee hold and reconciled renewal. Indexed at most 100 per call. Verified 32,779 distinct acknowledgements, including a new LP action and a delayed payout at transaction 32,768.';
}
