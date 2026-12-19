// Public market and range views. Activity, orders and spending history are
// independent. None of these queries may append a custody record.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const visitor = Principal.anonymous();
const integer = limbs => limbs.reduceRight((n, w) => (n << 64n) + w, 0n);
const ids = rows => rows.map(r => r.order);
const MINT = 1, PLACE = 7, CANCEL = 8;

async function deposit(f, user, id, left, amount) {
  const token = left ? f.token0 : f.token1;
  await token.mint(user, amount + 2n * token.fee);
  await token.approve(user, amount + token.fee);
  const desk = f.as(user);
  assert.equal(await desk('submit', intent(id, 4, amount, {expires: f.expires, zero_for_one: left})), 0);
  assert.equal((await waitFor(f.pic, desk, id)).decision, 5);
}

function command(f, id, op, fields) {
  return {
    id: BigInt(id), op, position: 0n, lower: 0, upper: 0, desired0: 0n, desired1: 0n,
    liquidity: [], minimum0: 0n, minimum1: 0n, other: visitor.toUint8Array(),
    limit: 0, order: 0n, fee0: 2n, fee1: 3n, expires: f.expires, subaccount: [], ...fields,
  };
}

async function place(f, owner, id, position, limit) {
  const desk = f.as(owner);
  const range = limit > 0 ? {lower: 60, upper: 180, desired0: 3000n}
    : {lower: -180, upper: -60, desired1: 3000n};
  assert.equal(await desk('liquidity', command(f, id, MINT, range)), 0);
  assert.equal(await desk('liquidity', command(f, id + 1, PLACE, {position, limit})), 0);
}

async function market(f) {
  const guest = f.as(visitor);
  const before = await guest('metadata');
  const snapshot = (await guest('market_snapshot')).some;
  assert.equal(snapshot.key, [f.token0.id.toText(), f.token1.id.toText()].sort().join('_') + '_3000');
  assert.deepEqual(snapshot.pool, f.canisterId.toUint8Array());
  assert.deepEqual([snapshot.ledger0, snapshot.ledger1], [f.token0.id.toUint8Array(), f.token1.id.toUint8Array()]);
  assert.deepEqual([snapshot.fee_ppm, snapshot.spacing, snapshot.tick, snapshot.orders, snapshot.next_position],
    [3000, 60, 0, true, 1n]);
  assert.equal(integer(snapshot.max_per_tick), ((1n << 128n) - 1n) / 29575n);
  assert.equal(integer(snapshot.active), 1_000_000n);
  assert.equal(integer(snapshot.price_x192), 1n << 192n);
  assert.equal(integer(snapshot.sqrt), 1n << 96n);
  const ticks = await guest('tick_infos', -887273, 1);
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].id, -60);
  assert.equal(integer(ticks[0].sqrt), 78990846045029531151608375686n);
  assert.equal(integer(ticks[0].price_x192), integer(ticks[0].sqrt) ** 2n);
  const [upper] = await guest('tick_infos', ticks[0].id, 1);
  assert.deepEqual([upper.id, upper.negative, integer(upper.net)], [60, true, 1_000_000n]);
  assert.deepEqual((await guest('tick_bitmaps')).map(x => [x.word, integer(x.bits)]), [[-1, 1n << 255n], [0, 2n]]);
  assert.equal(integer((await guest('sum_tick')).magnitude), 0n);
  for (const left of [true, false]) {
    const strict = await guest('quote_for_all', left, 1000n);
    assert.equal(strict.code, 0);
    assert.deepEqual(strict.quote.some, await guest('quote', left, 1000n));
    const partial = await guest('quote_for_all', left, 4000n);
    assert.deepEqual([partial.code, partial.maximum.some, partial.quote], [5, 3015n, null]);
    assert.equal((await guest('quote_for_all', left, 2n)).code, 7);
  }
  assert.deepEqual(await guest('metadata'), before);
  assert.equal(await f.admin('set_mode', 1), true);
  assert.equal((await guest('quote_for_all', true, 1000n)).code, 6);
  assert.equal(await f.admin('set_mode', 0), true);
}

async function orders(f) {
  const {desk, admin, expires} = f;
  const guest = f.as(visitor), other = f.as(bob);
  await deposit(f, alice, 1, true, 6000n);
  await deposit(f, alice, 2, false, 3000n);
  await deposit(f, bob, 1, false, 13000n);
  await place(f, alice, 3, 1n, 150);
  await place(f, alice, 5, 2n, 120);
  await place(f, alice, 7, 3n, -120);
  await place(f, bob, 2, 4n, -100);
  const snapshot = (await guest('market_snapshot')).some;
  assert.equal(snapshot.next_position, 5n);
  const before = await guest('metadata');
  const book = await guest('limit_orders', false);
  assert.deepEqual(ids(book.lower), [4n, 3n]);
  assert.deepEqual(ids(book.upper), [2n, 1n]);
  assert.deepEqual(ids((await desk('limit_orders', true)).lower), [3n]);
  assert.deepEqual(ids(await desk('sorted_user_limit_orders')), [3n, 2n, 1n]);
  assert.deepEqual(ids(await other('sorted_user_limit_orders')), [4n]);
  assert.deepEqual(await guest('sorted_user_limit_orders'), []);
  assert.equal(book.upper[0].input0, 2999n);
  assert.equal(book.lower[0].input1, 2999n);
  assert.equal((await guest('position_page', false, 0n, 32)).total, 4);
  assert.equal((await guest('position_page', true, 0n, 32)).total, 0);
  const own = await desk('position_page', true, 0n, 1);
  assert.deepEqual([own.total, own.rows.length, own.rows[0].principal0, own.rows[0].income0], [3, 1, 2999n, 0n]);
  assert.deepEqual((await desk('position_page', true, own.rows[0].id, 32)).rows.map(p => p.id), [2n, 3n]);
  assert.deepEqual((await other('position_page', true, 0n, 32)).rows.map(p => p.id), [4n]);
  const [lower] = await guest('range_positions', null, 1);
  const [upper] = await guest('range_positions', {some: [lower.lower,lower.upper]}, 32);
  assert.deepEqual([lower.lower,lower.upper,upper.lower,upper.upper], [-180,-60,60,180]);
  assert.equal(integer(upper.liquidity), 2n * 503033n);
  assert.deepEqual((await guest('range_position',60,180)).some, upper);
  assert.equal(await guest('range_position',120,180), null);
  const skipped = await desk('order_history', 0n, 2);
  assert.deepEqual(skipped.rows, []);
  assert.equal(skipped.next.some, 2n);
  assert.deepEqual(ids((await desk('order_history', skipped.next.some, 32)).rows), [1n, 2n, 3n]);
  assert.deepEqual((await guest('order_history', 0n, 32)).rows, []);
  assert.deepEqual(await guest('metadata'), before);

  // Let the first order exhaust its real watchdog attempts. Its
  // remaining principal can back a new order after that failure.
  const trade = intent(4, 0, 10000, {zero_for_one:false, expires, partial:true});
  assert.equal(await other('submit', trade), 0);
  assert.deepEqual((await guest('limit_orders', false)).upper, []);
  assert.deepEqual(ids((await guest('limit_order_queue')).stack), [1n,2n]);
  assert.deepEqual(ids(await desk('sorted_user_limit_orders')), [3n]);
  const first = await admin('begin_order');
  assert.ok(first > 0n);
  const queue = await guest('limit_order_queue');
  assert.equal(queue.pending.some.order, 1n);
  assert.deepEqual(ids(queue.stack), [2n]);
  let generation = first;
  for (const ms of [13_000, 25_000]) {
    await f.pic.advanceTime(ms);
    const retry = await admin('begin_order');
    assert.ok(retry > generation);
    generation = retry;
  }
  await f.pic.advanceTime(50_000);
  assert.equal(await admin('begin_order'), 0n);
  assert.equal(await admin('execute_order', first), false);
  assert.deepEqual(ids(await desk('failed_limit_orders')), [1n]);
  assert.deepEqual(await other('failed_limit_orders'), []);
  assert.deepEqual(await guest('failed_limit_orders'), []);
  const next = await admin('begin_order');
  assert.ok(next > generation);
  assert.equal(await admin('execute_order', next), true);
  const exit = await desk('order_result', 2n);
  await waitFor(f.pic, desk, exit.request);
  assert.equal((await desk('order_history', 0n, 32)).rows[0].state.some, 6);
  const replace = command(f, 10, PLACE, {position:1n, limit:120});
  assert.equal(await desk('liquidity', replace), 0);
  assert.deepEqual(await desk('failed_limit_orders'), []);
  assert.deepEqual(ids(await desk('sorted_user_limit_orders')), [5n, 3n]);
  const cancel = command(f, 11, CANCEL, {position:1n, order:5n});
  assert.equal(await desk('liquidity', cancel), 0);
  await waitFor(f.pic, desk, 11);
  const page = await desk('order_history', 0n, 32);
  assert.equal(page.next, null);
  assert.deepEqual(page.rows.map(r => [r.order, r.state?.some, r.exit?.some, r.settled]), [
    [1n,undefined,undefined,false], [2n,3,9n,true], [3n,1,undefined,false], [5n,4,11n,true],
  ]);
  assert.deepEqual(ids((await other('order_history', 0n, 32)).rows), [4n]);
  assert.equal(await guest('range_position',60,180), null);
  assert.equal((await guest('market_snapshot')).some.next_position, 5n);
  assert.deepEqual((await guest('limit_order_queue')).stack, []);
}

export async function seed(ctx) {
  const f = await setup(ctx);
  await market(f);
  await orders(f);
  await fullPage(await setup(ctx, {fresh:true}));
}

// Exercise the entire 64-position owner, including a full public order
// tree. Caller history scans at most 32 requests per page. The cursor is
// the last request scanned, even when it did not place an order.
async function fullPage(f) {
  const {desk} = f;
  await deposit(f, alice, 1, true, 192000n);
  for (let i=0; i<64; i++) await place(f, alice, 2 + i*2, BigInt(i+1), 120);
  const expected = Array.from({length:64}, (_,i) => BigInt(i+1));
  assert.deepEqual(ids((await desk('limit_orders', false)).upper), expected);
  assert.deepEqual(ids(await desk('sorted_user_limit_orders')), expected.toReversed());
  const first = await desk('position_page', true, 0n, 255);
  assert.deepEqual(first.rows.map(r => r.id), expected.slice(0,32));
  const end = first.rows.at(-1).id;
  assert.equal(await desk('liquidity', command(f, 130, CANCEL, {position:end, order:end})), 0);
  await waitFor(f.pic, desk, 130);
  const second = await desk('position_page', true, end, 255);
  assert.equal(second.total, 63);
  assert.deepEqual(second.rows.map(r => r.id), expected.slice(32));
  const all = [];
  let cursor = 0n;
  for (let i=0; i<5; i++) {
    const page = await desk('order_history', cursor, 255);
    all.push(...page.rows);
    if (i===4) assert.equal(page.next, null);
    else {
      assert.equal(page.next.some, cursor+32n);
      cursor = page.next.some;
    }
  }
  assert.deepEqual(ids(all), expected);
  assert.equal(all[31].exit.some, 130n);
  assert.equal(all[31].settled, true);
  assert.equal((await desk('order_history', (1n << 64n) - 1n, 32)).next, null);
}
