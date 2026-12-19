// Local unseeded C11. Export exactly the same chunked constructor as continued.mjs.
// RANGESWAP_CONTINUED_ROWS=32767 leaves the last prefix row for the transfer.
import assert from 'node:assert/strict';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {pocket} from '../../services/upgrades/pocket.mjs';
import {alice, intent, waitFor} from '../../test/rehearse.mjs';
import {seed as prefix} from '../../test/continued.mjs';
export {args} from '../../test/continued.mjs';

const C11 = '688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0';
const MAX = (1n << 64n) - 1n;
const GROSS = 4000n;
const user = (ctx, image, who = alice) => (...args) => ctx.callAs(who, image, ...args);
const admin = (ctx, image) => (...args) => ctx.call(image, ...args);

export async function trapped(ctx, image, ledgers) {
  const desk = user(ctx, image);
  const meta = await desk('metadata');
  const book = await desk('balances');
  const room = await desk('admission_capacity');
  assert.deepEqual([book.available0, book.available1, book.reserved0, book.reserved1, book.high],
    [GROSS, GROSS, 0n, 0n, MAX]);
  assert.deepEqual([room.admissions, room.exit_attempts0, room.exit_attempts1, room.pending,
    room.ordinary_remaining, room.exit_only], [32784, 0, 0, 0, 0, true]);
  assert.equal(meta.records, room.records);
  const h = await admin(ctx, image)('operator_health');
  assert.deepEqual([h.admissions, h.records, h.users, h.pending_operations,
    h.workflow_pending, h.logical_calls, h.physical_calls],
    [room.admissions, room.records, 32, 0, 0, 0, 0]);
  const history = await desk('operation_page', MAX - 16n, 16);
  assert.equal(history.rows.length, 16);
  for (const [i, {status: s}] of history.rows.entries()) {
    assert.deepEqual([s.id, s.route, s.zero_for_one, s.requested, s.output.state,
      s.output.gross, s.output.block, s.settled],
      [MAX - 15n + BigInt(i), 5, i < 8, GROSS, 5, GROSS, null, true]);
  }
  const peers = [];
  for (const [i, token] of ledgers.entries()) {
    const vault = await token.balance(ctx.canisterId), wallet = await token.balance(alice);
    const chain = await token.history();
    assert.equal(vault, 100000n);
    assert.equal(vault, meta['inventory' + i] + GROSS);
    assert.equal(wallet, 0n);
    assert.equal(chain.log_length, 2n);
    peers.push({vault, wallet, chain});
  }
  const first = await desk('operation_page', 0n, 16);
  assert.deepEqual(first.rows.map(r => r.status.id), Array.from({length: 16}, (_, i) => BigInt(i + 1)));
  assert.deepEqual((await desk('operation_page', MAX, 16)).rows, []);
  return {meta, book, room, first, history, peers, position: await desk('position', 1n)};
}

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  assert.equal(baseline.wasmSha256, C11);
  assert.equal(process.env.RANGESWAP_CONTINUED_ROWS, '32767');
  const {before, fees, last, mint, ledgers} = await prefix(ctx);
  const desk = user(ctx, baseline), control = admin(ctx, baseline);
  const island = pocket(ctx);
  assert.equal(await island.pause(canisterId.toText(), false), true);
  assert.equal(await control('set_mode', 0), true);
  // Give the last LP to another existing owner. The final protected attempt
  // requires no remaining positions, reservations or incoming transfers.
  const owner = before.rows[1].pos.owner;
  const give = {...mint, op: 6, id: BigInt(last + 1), position: 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, other: owner};
  assert.equal(await desk('liquidity', give), 0);
  assert.deepEqual((await desk('position', 1n)).owner, owner);
  assert.deepEqual(await desk('positions', alice.toUint8Array(), 0n, 32), []);
  const start = await desk('admission_capacity');
  assert.deepEqual([start.admissions, start.extended, start.exit_attempts0, start.exit_attempts1],
    [32768, true, 8, 8]);
  assert.ok(start.ordinary_remaining > 0);
  const actors = ledgers.map(t => {
    const actor = pic.createActor(idlFactory, t.id);
    actor.setPrincipal(ctx.sender);
    return actor;
  });
  const requests = [];
  for (let i = 0; i < 16; ++i) {
    const side = i < 8 ? 0 : 1;
    const request = intent(MAX - 15n + BigInt(i), 5, GROSS, {...fees, zero_for_one: side === 0});
    const actor = actors[side];
    if (i === 8) {
      // There are still eight request numbers. It is the exhausted token0
      // allowance which prevents a ninth withdrawal.
      assert.equal(await desk('submit', {...request, zero_for_one: true}), 4);
      assert.equal((await desk('operation', request.id)).id, 0n);
    }
    await actor.set_fault(1); // definite refusal, no debit
    assert.equal(await desk('submit', request), 0);
    const result = await waitFor(pic, desk, request.id);
    assert.deepEqual([result.output.state, result.output.gross, result.output.block], [5, GROSS, null]);
    assert.equal(await desk('submit', request), 0);
    assert.equal(await desk('submit', {...request, amount: GROSS - 1n}), 2);
    const room = await desk('admission_capacity'), b = await desk('balances');
    assert.deepEqual([b.high, b.available0, b.available1, b.reserved0, b.reserved1],
      [request.id, GROSS, GROSS, 0n, 0n]);
    assert.deepEqual([room.admissions, room.exit_attempts0, room.exit_attempts1, room.ordinary_remaining],
      [32769 + i, Math.max(0, 7 - i), Math.min(8, 15 - i), 0]);
    assert.equal((await ledgers[side].history()).log_length, 2n);
    requests.push(request);
  }
  assert.equal(await desk('submit', {...requests[0], id: MAX - 16n}), 3);
  assert.equal(await control('set_mode', 2), true);
  await pic.tick(4);
  assert.equal(await island.pause(canisterId.toText(), true), true);
  const saved = await trapped(ctx, baseline, ledgers);
  assert.equal(saved.meta.records, start.records + 16n * 4n + 1n);
  assert.deepEqual(saved.position.owner, owner);
  console.error('C11 terminal', {high: saved.book.high, records: saved.room.records,
    admissions: saved.room.admissions, attempts: [saved.room.exit_attempts0, saved.room.exit_attempts1]});
  return {saved, ledgers, actors, fees, requests};
}

export async function verify(ctx) {
  const {baseline, current, state, canisterId} = ctx;
  assert.equal((await pocket(ctx).status(canisterId.toText())).digest, current.wasmSha256);
  for (const image of [baseline, current]) assert.deepEqual(await trapped(ctx, image, state.ledgers), state.saved);
  assert.equal(await admin(ctx, current)('set_mode', 1), true);
  const old = user(ctx, baseline);
  for (const request of state.requests) assert.equal(await old('submit', request), 0);
  assert.equal(await old('resume', MAX), false);
  assert.equal(await old('return_refused', MAX, 1), false);
  assert.equal(current.wasmSha256, C11);
  const records = state.saved.meta.records + 1n;
  const after = await trapped(ctx, current, state.ledgers);
  assert.deepEqual({...after, meta: {...after.meta}, room: {...after.room}}, {
    ...state.saved, meta: {...state.saved.meta, mode: 1, records}, room: {...state.saved.room, records},
  });
  return 'Same-image C11 control preserved both exhausted assets and u64::MAX with 4,000 unused per ledger.';
}
