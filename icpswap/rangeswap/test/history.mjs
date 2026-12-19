import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {market, pulse, started} from './automation.mjs';
import {alice, bob, waitFor} from './rehearse.mjs';
import {ownerHistory} from './wallet/history.mjs';
export {args} from './chunked.mjs';

async function automatic(f) {
  const {pool, desk, taker, as, pic, right} = f;
  const maker = ownerHistory({owner: alice, pool, call: desk});
  const buyer = ownerHistory({owner: bob, pool, call: taker});
  const guest = await as(Principal.anonymous())('operation_page', 0n, 32);
  assert.deepEqual([guest.high, guest.next, guest.rows], [0n, null, []]);
  const initial = await desk('operation_page', 0n, 2);
  assert.deepEqual([initial.high, initial.next, initial.rows.length], [3n, {some: 2n}, 2]);
  for (const {status} of initial.rows) assert.deepEqual(status, await desk('operation', status.id));
  assert.deepEqual((await maker.page(2n)).rows.map(r => [r.id, r.op, r.order, r.limit]), [[3n, 7, 1n, 120]]);
  assert.equal((await maker.lookup(2n)).entry.label, 'Open position');
  assert.equal((await buyer.lookup(2n)).entry.route, 0);
  assert.equal((await maker.lookup(4n)).state, 'missing');

  await started(f);
  await right.fault(2);
  await pulse(pic);
  const pending = await waitFor(pic, desk, 4n, s => s.refund.state === 3);
  assert.equal((await buyer.lookup(4n)).state, 'missing');
  const page = await desk('operation_page', 3n, 1);
  assert.deepEqual(page.rows[0].status, pending);
  const {entry} = await maker.lookup(4n);
  assert.deepEqual([entry.op, entry.position, entry.order, entry.orderState, entry.automatic, entry.settled],
    [9, 1n, 1n, 3, true, false]);
  assert.equal(entry.label, 'Automatic order exit');
  assert.deepEqual(entry.legs.map(l => [l.name, l.index, l.ledger, l.next, l.reserved]),
    [['token1', 2, right.id.toText(), 'reconcile', 3044n]]);
  const paid = 3044n - right.fee;
  assert.equal(await right.balance(alice), paid);
  assert.equal(await desk('reconcile', entry.id, entry.legs[0].index), true);
  await waitFor(pic, desk, 4n);
  const confirmed = (await maker.lookup(4n)).entry;
  assert.deepEqual([confirmed.automatic, confirmed.settled, confirmed.legs[0].next,
    confirmed.legs[0].confirmedNet], [true, true, null, paid]);
  assert.equal(await right.balance(alice), paid);
}

async function manual({pool, desk, admin, pic, command}) {
  const history = ownerHistory({owner: alice, pool, call: desk});
  assert.equal(await admin('set_mode', 1), true);
  // Skip IDs 4 and 5, then cross the page boundary with alternating approvals
  // on the selected position. Its active order alone never means an auto-exit.
  for (let id = 6; id <= 35; id++) {
    const other = (id % 2 ? Principal.anonymous() : bob).toUint8Array();
    assert.equal(await desk('liquidity', command(id, 5, {other})), 0);
  }
  assert.equal(await desk('liquidity', command(36, 8, {order: 1n})), 0);
  await waitFor(pic, desk, 36n);
  const before = await desk('metadata');
  const first = await history.page(0n, 32);
  assert.deepEqual([first.high, first.next, first.rows.length], [36n, 34n, 32]);
  assert.equal((await desk('operation_page', 0n, 255)).rows.length, 32);
  assert.deepEqual((await desk('operation_page', 0n, 0)).rows, []);
  assert.deepEqual((await history.page((1n << 64n) - 1n)).rows, []);
  assert.equal((await history.lookup(4n)).state, 'missing');
  assert.equal((await history.lookup(6n)).entry.other, bob.toText());
  const last = await history.page(first.next);
  assert.deepEqual(last.rows.map(r => [r.id, r.op, r.label, r.automatic]), [
    [35n, 5, 'Revoke position approval', false],
    [36n, 8, 'Cancel order and withdraw liquidity', false],
  ]);
  assert.equal(last.next, null);
  assert.deepEqual(await desk('metadata'), before);
}

export async function seed(ctx) {
  await automatic(await market(ctx, false));
  await manual(await market(ctx));
}
