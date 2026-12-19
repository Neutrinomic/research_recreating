// Fresh PocketIC canister with Alice and Bo already funded through Takt.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';

const UNIT = 100_000_000n;
const guest = Principal.anonymous();

export async function activity({call, query, advance, users: {alice, bo, cy, admin}}) {
  const page = (who, before = 0n, limit = 64) => query(who, 'my_activity', before, limit);
  const trades = (mode = 0, round = 0n, before = 0n, limit = 64) =>
    query(guest, 'spot_trades', mode, round, before, limit);
  const health = (mode = 0) => query(guest, 'venue_health', mode);

  for (const [user, code] of [[guest, 1], [admin, 14]]) {
    const refusal = await page(user);
    assert.deepEqual([refusal.code, refusal.rows, refusal.newest, refusal.next_before], [code, [], 0n, 0n]);
  }
  assert.equal((await page(cy)).rows.length, 0);
  assert.equal((await page(alice, 0n, 0)).code, 5);
  assert.equal((await page(alice, 0n, 65)).code, 5);
  assert.equal((await page(alice, 99n)).code, 2);
  assert.equal((await health(2)).code, 2);
  assert.equal((await trades(1, 0n)).code, 2);
  assert.equal((await trades(0, 0n, 0n, 65)).code, 5);

  const first = await page(alice, 0n, 1);
  // Bo's grant occupies the latest sequence. A filter may remove the entire
  // window but cannot prevent paging back to Alice's earlier activity.
  assert.deepEqual([first.code, first.newest, first.oldest, first.rows, first.next_before],
    [0, 2n, 1n, [], 2n]);
  assert.equal(first.truncated, false);
  assert.equal(await call(cy, 'request_verification', 19n), 0);
  const ticket = (await query(cy, 'funding_status')).ticket;
  assert.equal(await call(admin, 'attest_simulated', ticket, 1234567n), 0);
  const earlier = await page(alice, first.next_before, 1);
  assert.deepEqual([earlier.newest, earlier.next_before, earlier.rows.map(r => [r.seq, r.method])],
    [4n, 0n, [[1n, 'claim_open']]]);
  assert.deepEqual((await page(cy)).rows.map(r => [r.key, r.method]), [[19n, 'request_verification']]);

  const order = [0, 0n, 19n, 0, UNIT, 100n * UNIT];
  assert.equal(await call(alice, 'place', ...order), 0);
  assert.equal(await call(alice, 'place', ...order), 0);
  assert.equal(await call(alice, 'deposit', 0, UNIT, 19n), 10);
  const staged = await page(alice);
  assert.equal(staged.newest, 5n, 'refusal and replay produce no extra history');
  assert.deepEqual(staged.rows.map(r => [r.seq, r.method]), [[5n, 'place'], [1n, 'claim_open']]);
  const [intent] = staged.rows;
  assert.deepEqual([intent.mode, intent.round, intent.key, intent.side, intent.amount, intent.price], order);
  assert.ok(intent.time_ns > 0n);
  assert.equal('who' in intent, false);
  assert.equal('payload' in intent, false);
  assert.equal((await trades()).rows.length, 0);

  await advance(1);
  assert.equal(await call(admin, 'tick_market', 0, 0n, 100n * UNIT), 0);
  const print = await trades();
  assert.deepEqual([print.code, print.newest, print.oldest, print.next_before, print.truncated],
    [0, 1n, 1n, 0n, false]);
  assert.deepEqual(Object.keys(print.rows[0]).sort(), ['gross', 'id', 'price', 'quantity']);
  assert.deepEqual([print.rows[0].id, print.rows[0].quantity, print.rows[0].price, print.rows[0].gross],
    [1n, UNIT, 100n * UNIT, 100n * UNIT]);
  assert.equal((await trades(0, 0n, 1n)).rows.length, 0);
  assert.deepEqual((await page(alice)).rows, staged.rows, 'operator tick is not a user command');
  assert.deepEqual((await page(bo)).rows.map(r => [r.seq, r.method]), [[2n, 'claim_open']]);

  const h = await health();
  assert.deepEqual([h.code, h.log_records, h.recording, h.volume, h.spot_fills, h.spot_fees],
    [0, 6n, true, 100n * UNIT, 1n, UNIT / 10n]);
  assert.ok(h.applied_ns >= h.observed_ns && h.observed_ns > 0n);
  assert.ok(h.log_records < h.log_limit && h.log_bytes < h.log_byte_limit);
  assert.equal(h.levels[1].threshold, 200n * UNIT);
  assert.equal(h.levels.length, 5);
  const ranked = await health(1);
  assert.deepEqual([ranked.mode, ranked.round, ranked.spot_fees, ranked.levels.length],
    [1, 1n, 0n, 1]);
  assert.equal((await trades(1, 1n)).rows.length, 0);

  // A full-size page fits the installed query budget. Matching rows can be
  // absent from all 64 records after filtering, with preceding history intact.
  for (let i = 1n; i <= 64n; ++i) {
    assert.equal(await call(bo, 'deposit', 0, UNIT, i), 0);
  }
  const sparse = await page(alice);
  assert.deepEqual([sparse.code, sparse.next_before, sparse.rows], [0, 7n, []]);
  assert.deepEqual((await page(alice, sparse.next_before)).rows, staged.rows);
  const full = await page(bo);
  assert.equal(full.rows.length, 64);
  assert.deepEqual(full.rows.map(r => r.key), Array.from({length: 64}, (_, i) => BigInt(64 - i)));
  assert.deepEqual((await page(bo, full.next_before)).rows.map(r => r.seq), [2n]);
}
