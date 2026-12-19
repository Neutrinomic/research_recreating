// Controller-recorded provider fixtures, with a real installed spot order.
import assert from 'node:assert/strict';

const UNIT = 100_000_000n;
const SECOND = 1_000_000_000n;

export async function oracle({call, query, advance, users: {alice, bo, admin}}) {
  const state = () => query(bo, 'oracle_state');
  const account = () => query(alice, 'state', 0);
  const post = (name, ...args) => call(admin, 'oracle_' + name, 1n, ...args);
  const ok = async (...args) => assert.equal(await post(...args), 0);
  const submit = async (id, price, count) => {
    for (let source = 0; source < count; source++) await ok('report', id, source, price);
  };
  // PocketIC time advances in ms. A later update can land a few ns short
  // of a boundary. Native tests exercise the exact 8, 16 and 30 s cutoffs.
  const cross = seconds => advance(seconds + 0.125);
  const initial = await state();
  assert.deepEqual([initial.epoch, initial.fetch, initial.mark], [1n, 0n, 100n * UNIT]);
  assert.equal(initial.sample.available, false);
  await assert.rejects(call(alice, 'oracle_begin', 1n, 1n), /controller required/);
  assert.equal(await post('begin', 0n), 5);

  // P-03. The trade was submitted after dispatch, before the first arrival.
  await ok('begin', 1n);
  await ok('begin', 1n);
  await advance(1);
  assert.equal(await call(alice, 'place', 0, 0n, 123n, 0, UNIT, 101n * UNIT), 0);
  await advance(1);
  assert.equal(await post('report', 1n, 8, 100n * UNIT), 5);
  await submit(1n, 100n * UNIT, 5);
  const first = await state();
  assert.equal(first.accepted, 1n);
  assert.equal(first.sample.reason, 1);
  assert.equal(first.sample.survivors, 5);
  assert.equal(first.mark_source, 1);
  assert.ok(first.dispatched_ns < first.observed_ns);
  assert.ok(first.observed_ns <= first.applied_ns);
  assert.equal((await account()).orders[0].status, 1);

  // P-01. Additional diagnostics and duplicate arrivals cannot release it.
  await ok('report', 1n, 5, 120n * UNIT);
  await ok('report', 1n, 5, 120n * UNIT);
  assert.equal(await post('report', 1n, 5, 99n * UNIT), 10);
  const late = await query(bo, 'oracle_fetch', 1n, 1n);
  assert.deepEqual([late.replies, late.decision, late.late], [63, 31, 1]);
  assert.equal((await state()).applied_ns, first.applied_ns);
  assert.equal((await account()).trades.length, 0);
  await advance(1);
  await ok('begin', 2n);
  await submit(2n, 100n * UNIT, 3);
  assert.equal(await post('sweep', 2n), 3);
  await cross(8);
  await ok('sweep', 2n);
  await ok('sweep', 2n);
  const second = await state();
  assert.equal(second.sample.reason, 3);
  assert.equal(second.accepted, 2n);
  assert.equal((await account()).orders[0].status, 3);
  assert.equal((await account()).trades.length, 1);
  await advance(1);
  await ok('begin', 3n);
  await submit(3n, 102n * UNIT, 2);
  await cross(8);
  await ok('sweep', 3n);
  assert.equal((await state()).sample.outcome, 4);
  assert.equal((await state()).mark_fetch, 2n);

  // P-02. Early corroboration preserves the original pending clock.
  await ok('begin', 4n);
  await submit(4n, 103n * UNIT, 5);
  const pending = await state();
  assert.deepEqual([pending.mark, pending.pending_price, pending.sample.outcome],
    [100n * UNIT, 103n * UNIT, 3]);
  await advance(29);
  await ok('begin', 5n);
  await submit(5n, 103n * UNIT, 5);
  assert.equal((await state()).pending_since_ns, pending.pending_since_ns);
  await cross(1);
  await ok('begin', 6n);
  const confirmed = 103n * UNIT + UNIT / 10n;
  await submit(6n, confirmed, 5);
  const after = await state();
  assert.ok(after.observed_ns - pending.pending_since_ns >= 30n * SECOND);
  assert.equal(after.mark, confirmed);
  assert.equal((await state()).pending_price, 0n);

  // P-04. Use XRC's pricing minute and retain that timestamp on fallback.
  await advance(5);
  const priced = (await state()).now_ns / SECOND - 2n;
  await ok('anchor', 1n, 104n * UNIT, priced);
  await ok('begin', 7n);
  await cross(8);
  await ok('sweep', 7n);
  const fallback = await state();
  assert.deepEqual([fallback.mark, fallback.mark_source, fallback.observed_ns, fallback.fallbacks],
    [104n * UNIT, 2, priced * SECOND, 1n]);
  await ok('begin', 8n);
  await cross(8);
  await ok('sweep', 8n);
  assert.equal((await state()).sample.outcome, 5);
  await advance(181);
  await ok('begin', 9n);
  await cross(8);
  await ok('sweep', 9n);
  assert.equal((await state()).anchor_fresh, false);
  assert.equal((await state()).sample.outcome, 4);
  assert.equal((await query(bo, 'oracle_fetch', 1n, 7n)).available, false);

  // Unresolved fetches over 16 seconds and pre-roll callbacks cannot apply.
  await ok('begin', 10n);
  await submit(10n, 105n * UNIT, 3);
  await cross(16);
  await ok('sweep', 10n);
  assert.equal((await state()).sample.reason, 4);
  await ok('begin', 11n);
  await ok('roll');
  await ok('roll');
  assert.equal(await call(admin, 'oracle_begin', 2n, 1n), 0);
  assert.equal(await post('report', 1n, 0, 102n * UNIT), 2);
  assert.equal(await post('report', 11n, 0, 102n * UNIT), 2);
  const final = await state();
  assert.deepEqual([final.epoch, final.mark_epoch, final.mark, final.observed_ns, final.sample.replies],
    [2n, 1n, 104n * UNIT, priced * SECOND, 0]);
}
