// C9 -> C10 -> indexed pool. Repeating the C10 image is the capacity
// control and cannot count as evidence for the indexed migration.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, intent, waitFor} from './rehearse.mjs';
import {verify as continuePool} from './continued.mjs';
import {pocket} from '../services/upgrades/pocket.mjs';
export {args, seed} from './continued.mjs';

const user = (ctx, image, who = alice) => (...args) => ctx.callAs(who, image, ...args);
const admin = (ctx, image) => (...args) => ctx.call(image, ...args);
const limit = 32_768;

async function history(call, start, end) {
  const rows = [];
  while (start < end) {
    const length = Math.min(8, Number(end - start));
    const page = (await call('history_page', start, length)).ok;
    assert.ok(page.log_length >= end);
    assert.equal(page.blocks.length, length);
    for (const row of page.blocks) {
      assert.equal(row.id, start++);
      assert.equal(row.block.disclosure.tag, 'Original');
      rows.push(row);
    }
  }
  return rows;
}

// Original Wire payloads begin with the enum index. Continued and Expanded
// have identical fields but different admission rules for history replay.
const tags = rows => rows.map(row => row.block.disclosure.value.payload[0]);

async function health(ctx, image, admissions, records, fills) {
  const call = admin(ctx, image);
  const h = await call('operator_health');
  assert.deepEqual([h.admissions, h.records, h.users, h.unconfirmed_fills], [admissions, records, 32, fills]);
  assert.deepEqual([h.pending_operations, h.workflow_pending, h.logical_calls,
    h.physical_calls, h.reactor_outgoing, h.totals], [0, 0, 0, 0, 0n, []]);
  assert.deepEqual(await call('open_obligations', 0, 16), []);
  return h;
}

async function custody(ctx, meta, balances) {
  const rows = [];
  for (const [i, token] of ctx.state.ledgers.entries()) {
    const vault = await token.balance(ctx.canisterId);
    assert.equal(vault, meta['inventory' + i] + balances['available' + i]);
    const book = await token.history();
    assert.equal(book.log_length, BigInt(book.blocks.length));
    rows.push({vault, wallet: await token.balance(alice), book});
  }
  return rows;
}

async function rights(call, h) {
  const {ordinary_remaining, ...rights} = await call('admission_capacity');
  assert.equal(ordinary_remaining, h.ordinary_remaining);
  assert.ok(ordinary_remaining > 0);
  assert.deepEqual([rights.admissions, rights.records, rights.extended, rights.pending,
    rights.exit_attempts0, rights.exit_attempts1], [h.admissions, h.records, h.admissions >= limit, 0, 8, 8]);
  return rights;
}

async function checkpoint(ctx, image) {
  const {before, last} = ctx.state;
  const desk = user(ctx, image), call = admin(ctx, image);
  const meta = await desk('metadata');
  const owners = [];
  let total = 0n;
  for (const [i, prior] of before.rows.entries()) {
    const who = Principal.fromUint8Array(prior.pos.owner);
    const account = user(ctx, image, who);
    const balances = await account('balances');
    const position = await account('position', prior.pos.id);
    assert.equal(position.id, prior.pos.id);
    assert.deepEqual(position.owner, prior.pos.owner);
    assert.equal(position.approval_version, prior.pos.approval_version + (i ? 0n : 1n));
    assert.deepEqual(await account('positions', prior.pos.owner, 0n, 32), [position.id]);
    const high = prior.balance.high;
    const original = (await account('operation_page', high - 1n, 1)).rows[0];
    assert.deepEqual(original, prior.entry);
    if (i) assert.deepEqual(balances, prior.balance);
    else assert.deepEqual([balances.available0, balances.available1, balances.high, balances.reserved0, balances.reserved1],
      [2100n, 5096n, BigInt(last + 12), 0n, 0n]);
    total += balances.high;
    owners.push({balances, position, original});
  }
  const h = await health(ctx, image, Number(total), before.meta.records + 43n, 1n);
  const {remaining, ...terms} = await desk('pool_terms');
  assert.equal(remaining, BigInt(h.ordinary_remaining));
  assert.equal(meta.mode, 2);
  assert.equal(meta.records, h.records);
  const requests = (await desk('operation_page', BigInt(last), 12)).rows;
  assert.equal(requests.length, 12);
  for (const [n, r] of requests.entries()) {
    assert.equal(r.status.id, BigInt(last + n + 1));
    assert.equal(r.status.settled, true);
    if (n >= 2 && n <= 10) assert.equal(r.status.output.block.some, BigInt(n));
  }
  const records = await history(call, before.meta.records, meta.records);
  if (Number(total) === limit + 12) assert.deepEqual(tags(records.slice(0, 3)), [1, 13, 13]);
  return {meta, terms, owners, requests, records, activity: await desk('activity_status'),
    custody: await custody(ctx, meta, owners[0].balances),
    ticks: await desk('tick_infos', -887273, 8), ranges: await desk('range_positions', null, 8),
    page: await desk('position_page', false, 0n, 32), fills: await desk('activity_record', 1n)};
}

async function allRights(ctx, image, h) {
  const result = [];
  for (const {pos} of ctx.state.before.rows) {
    result.push(await rights(user(ctx, image, Principal.fromUint8Array(pos.owner)), h));
  }
  return result;
}

async function fence(ctx) {
  const continued = await continuePool(ctx);
  const {current, state, pic, canisterId} = ctx;
  const call = admin(ctx, current);
  const prior = await call('operator_health');
  assert.equal(prior.records, state.before.meta.records + 42n);
  assert.equal(await call('set_mode', 2), true);
  await pic.tick(4);
  assert.equal(await pocket(ctx).pause(canisterId.toText(), true), true);
  const h = await health(ctx, current, prior.admissions, prior.records + 1n, 1n);
  assert.equal(h.dispatch_paused, true);
  const limits = await call('operator_limits');
  assert.deepEqual([limits.positions, limits.ticks, limits.max_positions], [32, 2, 64]);
  const saved = await checkpoint(ctx, current);
  assert.deepEqual(await checkpoint(ctx, ctx.baseline), saved);
  state.fence = {saved, h, rights: await allRights(ctx, current, h), image: current.wasmSha256};
  return continued + ' Fenced again at ' + h.records + ' records.';
}

async function promote(ctx, indexed, high) {
  const {baseline, current, state} = ctx;
  const old = user(ctx, baseline), next = user(ctx, current);
  // These ranges are all above the current tick. The entire cost per
  // position is 20 atoms of token0, with no ledger transfer or order.
  for (let i = 0; i < 33; i++) {
    const mint = {...state.mint, id: high + BigInt(i + 1), desired0: 20n, desired1: 0n,
      lower: 180 + i * 120, upper: 240 + i * 120};
    const code = await old('liquidity', mint);
    if (!indexed && i === 32) {
      assert.equal(code, 4);
      assert.equal((await next('operation', mint.id)).id, 0n);
      break;
    }
    assert.equal(code, 0);
    assert.equal((await next('liquidity_receipt', mint.id)).position, BigInt(33 + i));
    if (i === 32) assert.equal(await next('liquidity', mint), 0);
  }
  const count = indexed ? 33 : 32;
  const limits = await admin(ctx, current)('operator_limits');
  assert.deepEqual([limits.positions, limits.ticks], [32 + count, 2 + 2 * count]);
  for (const image of [baseline, ctx.previous, current]) {
    const call = user(ctx, image);
    assert.deepEqual(await call('positions', alice.toUint8Array(), 64n, 32), indexed ? [65n] : []);
    assert.equal((await call('position_page', true, 32n, 32)).total, count + 1);
    assert.equal((await call('position', 1n)).approval_version, state.fence.saved.owners[0].position.approval_version);
  }
  return count;
}

export async function verify(ctx) {
  if (ctx.step === 1) return fence(ctx);
  assert.equal(ctx.step, 2);
  const {baseline, previous, current, state, canisterId, pic} = ctx;
  const {saved, h, image} = state.fence;
  assert.equal(previous.wasmSha256, image);
  assert.equal(current.wire.configure, undefined);
  assert.equal((await pocket(ctx).status(canisterId.toText())).digest, current.wasmSha256);
  const indexed = current.wasmSha256 !== previous.wasmSha256;
  const old = user(ctx, baseline), middle = user(ctx, previous), next = user(ctx, current);
  const call = admin(ctx, current);
  const restored = await health(ctx, current, h.admissions, h.records, 1n);
  assert.equal(restored.dispatch_paused, false);
  assert.deepEqual(await allRights(ctx, current, restored), state.fence.rights);
  for (const client of [baseline, previous, current]) assert.deepEqual(await checkpoint(ctx, client), saved);
  if (indexed) {
    const room = await next('liquidity_capacity');
    assert.deepEqual([room.positions, room.max_positions, room.ticks, room.max_ticks,
      room.active_orders, room.max_active_orders], [32, 10000, 2, 20000, 0, 64]);
    if (h.admissions >= limit) assert.ok(restored.ordinary_remaining < h.ordinary_remaining);
  }

  assert.equal(await call('set_mode', 0), true);
  const high = saved.owners[0].balances.high;
  assert.equal(await old('submit', state.sale), 0);
  assert.equal(await middle('submit', intent(state.last + 3, 5, 100n, state.fees)), 0);
  assert.equal(await next('verify_receipt', BigInt(state.last + 3), 1, 2n), true);
  const quote = await old('quote', true, 1000n);
  assert.deepEqual([quote.used, quote.fee], [1000n, 3n]);
  assert.ok(quote.gross > 0n);
  const trade = intent(high + 1n, 0, 1000n, {...state.fees, minimum: quote.gross});
  assert.equal(await old('submit', trade), 0);
  assert.equal(await middle('submit', trade), 0);
  assert.equal(await next('submit', {...trade, amount: 999n}), 2);
  const withdrawal = intent(high + 2n, 5, 100n, {...state.fees, zero_for_one: false});
  assert.equal(await middle('submit', withdrawal), 0);
  const paid = await waitFor(pic, next, withdrawal.id);
  assert.deepEqual([paid.output.block.some, paid.output.state, paid.output.gross, paid.output.fee],
    [4n, 4, 100n, state.fees.fee1]);
  assert.equal(await old('submit', withdrawal), 0);
  assert.equal(await next('submit', withdrawal), 0);
  assert.equal(await next('verify_receipt', withdrawal.id, 1, 4n), true);
  assert.equal(await middle('reconcile_at', withdrawal.id, 1, 4n), false);
  const additions = await history(call, h.records, h.records + 6n);
  const tag = h.admissions < limit ? 9 : indexed ? 14 : 13;
  assert.deepEqual(tags(additions), [1, tag, tag, 10, 11, 12]);
  const growth = await promote(ctx, indexed, withdrawal.id);
  const after = await health(ctx, current, h.admissions + 2 + growth, h.records + 6n + BigInt(growth), 2n);
  const balances = await next('balances'), meta = await next('metadata');
  assert.deepEqual([balances.available0, balances.available1, balances.reserved0, balances.reserved1,
    balances.high], [1100n - BigInt(20 * growth), 4996n + quote.gross, 0n, 0n, withdrawal.id + BigInt(growth)]);
  assert.deepEqual([meta.inventory0, meta.inventory1], [98000n + BigInt(20 * growth), 95004n - quote.gross]);
  const [left, right] = await custody(ctx, meta, balances);
  assert.deepEqual(left, saved.custody[0]);
  assert.equal(right.wallet, 100n - state.fees.fee1);
  assert.equal(right.book.log_length, 5n);
  assert.deepEqual(right.book.blocks.slice(0, 4), saved.custody[1].book.blocks);
  assert.deepEqual(await history(call, state.before.meta.records, h.records), saved.records);
  assert.deepEqual(await history(call, h.records, h.records + 6n), additions);
  for (const read of [old, middle, next]) {
    assert.deepEqual(await read('operation', withdrawal.id), paid);
    assert.deepEqual(await read('operation', state.sale.id), saved.requests[0].status);
    assert.deepEqual(await read('balances'), balances);
    assert.deepEqual(await read('metadata'), meta);
  }
  await rights(next, after);
  return (indexed ? 'Indexed migration admitted position 65.' : 'Same-image control refused position 65.')
    + ' Three clients retained ' + h.admissions + ' requests and all 32 owners. '
    + after.admissions + ' admissions, ' + after.records + ' records, one new fill and one payment at block 4.';
}
