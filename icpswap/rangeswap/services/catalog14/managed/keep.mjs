// Main installed catalog KEEP. Every row comes from an admitted C14 pool.
// The independent visibility oracle names registry ordinals, not page offsets.
import assert from 'node:assert/strict';
import {alice, bob, deadline, intent, named, waitFor} from '../../../test/rehearse.mjs';
import {bytes, client, digest} from '../../registry/test/wallet.mjs';
import {activate, close, guest, hex, open, readers} from './fixture.mjs';
export {args} from '../../../test/chunked.mjs';

const follower = named('catalog-follow-all'), sparse = named('catalog-sparse');
const operator = named('catalog-refresh');
const owner = bytes(alice);
const some = value => ({some:value});
const order = (a, b) => a.length - b.length || Buffer.compare(a, b);
const select = (f, n) => f.entries[n - 1].id;
const sorted = (f, count) => f.entries.slice(0, count).map(e => e.id).sort(order);
const ids = (f, ordinals) => ordinals.map(n => select(f, n)).sort(order);
const all = count => Array.from({length:count}, (_, i) => i + 1);
const user = (ctx, image, who = guest) => client(ctx.pic, ctx.canisterId, image.wire, who);

async function catalog(ctx, f, image, count) {
  const read = user(ctx, image);
  const expected = sorted(f, count);
  assert.deepEqual(await read('pools', null, 0), []);
  assert.deepEqual(await read('pools', null, 255), expected.slice(0, 64));
  let after = null;
  for (let i = 0; i < count; i += 64) {
    const page = await read('pools', after, 64);
    assert.deepEqual(page, expected.slice(i, i + 64));
    after = some(page.at(-1));
  }
  assert.deepEqual(await read('pools', after, 64), []);
  const rows = [];
  for (const e of f.entries.slice(0, count)) {
    const data = (await read('metadata', e.id)).some;
    assert.deepEqual([data.registry, data.pool, data.creation, data.creator, data.token0.id, data.token1.id,
      data.fee_ppm, data.spacing], [bytes(f.registryId), e.id, e.creation, e.creator, e.ledger0, e.ledger1,
      e.tier, e.spacing]);
    assert.deepEqual(await read('get_pool', e.ledger1, e.ledger0, e.tier), some(data));
    assert.ok(data.published);
    rows.push(data);
  }
  return rows;
}

// The original decoder is also exercised against V2 and must return the
// *whole* set. Each new continuation covers scanned IDs, including hidden ones.
async function visibility(ctx, f, count, who, ordinals, limit = 64) {
  const key = bytes(who), expected = ids(f, ordinals);
  assert.deepEqual(await user(ctx, ctx.baseline)('get_user_pools', key), expected);
  if (!ctx.current) return;
  const read = user(ctx, ctx.current);
  assert.deepEqual(await read('get_user_pools', key), expected);
  const wanted = new Set(expected.map(hex)), universe = sorted(f, count);
  const shown = [];
  let after = null, empty = 0;
  for (let offset = 0; offset < count; offset += limit) {
    const batch = universe.slice(offset, offset + limit);
    const result = await read('owner_pools_page', key, after, limit);
    const p = result.some;
    assert.deepEqual(p.owner, key);
    assert.equal(p.examined, batch.length);
    assert.deepEqual(p.pools, batch.filter(id => wanted.has(hex(id))));
    const more = offset + batch.length < count;
    assert.deepEqual(p.next, more ? some(batch.at(-1)) : null);
    if (!p.pools.length && more) empty++;
    after = p.next;
    shown.push(...p.pools);
  }
  assert.deepEqual(shown, expected);
  const end = (await read('owner_pools_page', key, some(universe.at(-1)), limit)).some;
  assert.deepEqual([end.owner, end.pools, end.examined, end.next], [key, [], 0, null]);
  return empty;
}

async function trade(ctx, first, id, zero_for_one, amount) {
  const {desk, mint:{fee0, fee1}} = first;
  const q = await desk('quote', zero_for_one, amount);
  assert.ok(q.gross > 0n && q.used === amount);
  const request = intent(id, 0, amount, {zero_for_one, fee0, fee1, minimum:q.gross, expires:await deadline(ctx.pic)});
  assert.equal(await desk('submit', request), 0);
  const status = await waitFor(ctx.pic, desk, id);
  assert.deepEqual([status.decision, status.used, status.gross, status.fee], [2, amount, q.gross, q.fee]);
  return {zero_for_one, requested:amount, effective:status.used, minimum:q.gross,
    swap_fee:status.fee, residual:0n, gross:status.gross};
}

async function feed(read, pool, expected, saved) {
  const activity = await read('activity', pool, 0n, 100);
  assert.deepEqual(activity.map(r => [r.sequence, {...r.fill}]), expected.map((r, i) => [BigInt(i + 1), r]));
  assert.deepEqual(await read('pending', pool, null), activity.slice(saved));
  const totals = (await read('totals', pool)).some;
  const cap = (await read('fill_capacity', pool)).some;
  const count = BigInt(expected.length);
  assert.deepEqual([totals.count, totals.observed_count, totals.saved, cap.count, cap.catalog_count,
    cap.observed_backlog, cap.reserved_remaining], [count, count, BigInt(saved), count, count, 0n, 32768n - count]);
  for (const side of [0, 1]) {
    const sum = (field, input) => expected.filter(r => r.zero_for_one === input)
      .reduce((n, r) => n + r[field], 0n);
    assert.deepEqual([totals['input' + side], totals['output' + side], totals['fees' + side]],
      [[sum('effective', !side), 0n], [sum('gross', !!side), 0n], [sum('swap_fee', !side), 0n]]);
  }
  return totals;
}

async function add(ctx, f, n, image) {
  const pool = select(f, n);
  assert.equal(await ctx.call(image, 'register', pool, bytes(f.registryId)), true);
  assert.equal(await ctx.callAs(operator, image, 'refresh', pool, 8), true);
  assert.equal(await ctx.callAs(follower, image, 'follow', pool, true), true);
}

export async function seed(ctx) {
  const {baseline, call, callAs} = ctx;
  assert.equal(baseline.wire.owner_pools_page, undefined);
  const f = await activate(ctx);
  const pool = n => select(f, n);
  const old = user(ctx, baseline);
  const cycles = (await old('service_info')).cycles;
  const first = await open(ctx, f, 1, alice);
  await open(ctx, f, 2, bob);
  await open(ctx, f, 64, alice);
  await open(ctx, f, 65, alice);
  const last = await open(ctx, f, 128, alice);
  assert.equal(await call(baseline, 'set_admins', 0n, [bytes(operator)]), 0);
  const grants = await old('admin_changes', 0n, 32);
  assert.equal(grants.length, 1);
  for (let n = 1; n <= 64; n++) await add(ctx, f, n, baseline);
  for (const n of [65, 128]) {
    assert.equal(await call(baseline, 'register', pool(n), bytes(f.registryId)), false);
    assert.equal(await old('metadata', pool(n)), null);
    assert.equal(await callAs(alice, baseline, 'follow', pool(n), true), false);
  }
  await visibility(ctx, f, 64, alice, [1, 64]);
  await visibility(ctx, f, 64, follower, all(64));
  assert.equal(await callAs(alice, baseline, 'follow', pool(64), false), true);
  assert.equal(await callAs(alice, baseline, 'follow', pool(4), true), true);
  assert.equal(await callAs(bob, baseline, 'follow', pool(3), true), true);
  await visibility(ctx, f, 64, bob, [2, 3]);
  assert.equal(await callAs(bob, baseline, 'remove_if_empty', pool(3)), true);
  assert.equal(await callAs(bob, baseline, 'remove_if_empty', pool(2)), false);
  await visibility(ctx, f, 64, alice, [1, 4]);
  await visibility(ctx, f, 64, bob, [2]);

  // Keep the published pre-swap position, a staged replacement and one
  // unacknowledged export. The first ingest and acknowledgment are complete.
  const fills = [await trade(ctx, first, 4n, true, 110n), await trade(ctx, first, 5n, false, 70n)];
  assert.equal(await callAs(operator, baseline, 'ingest', pool(1), 8), true);
  assert.equal(await call(baseline, 'acknowledge', pool(1), 2n), false);
  assert.equal(await call(baseline, 'acknowledge', pool(1), 1n), true);
  const totals = await feed(old, pool(1), fills, 1);
  const capacity = (await old('fill_capacity', pool(1))).some;
  assert.equal(capacity.catalog_limit, 64n * 32768n + 967232n);
  assert.equal(await call(baseline, 'refresh', pool(1), 1), true);
  const retained = await catalog(ctx, f, baseline, 64);
  const {published, cursor, dirty, records} = retained[0];
  assert.ok(dirty && cursor === 1n && published.some < records);
  const positions = await old('positions', pool(1), owner, published.some, 0n, 32);
  assert.equal(positions.some.length, 1);
  const {direct} = readers(ctx, f, baseline);
  for (const [n, status] of [[1, 'stale'], [64, 'aligned'], [65, 'missing'], [128, 'missing']]) {
    const view = await direct.holdings({creation:f.entries[n - 1].creation}, owner);
    assert.deepEqual([view.entry.id, view.positions[0].owner, view.cacheStatus], [pool(n), owner, status]);
  }
  console.log('CATALOG_V1', JSON.stringify({
    cached:64, refused:[65, 128], fills:2, saved:1, staged:1, followers:64, cycles:String(cycles),
  }));
  return {f, first, last, fills, grants, totals, capacity, retained, positions, cycles};
}
export async function verify(ctx) {
  const {baseline, current, state, call, callAs} = ctx;
  const {f, first, last, fills, grants, totals, retained, positions, cycles} = state;
  const pool = n => select(f, n);
  const old = user(ctx, baseline), read = user(ctx, current);
  assert.equal(current.wire.owner_pools_page.mode, 'query');
  for (const limit of [0, 65, 255]) assert.equal(await read('owner_pools_page', owner, null, limit), null);
  for (const invalid of [bytes(guest), new Uint8Array()]) {
    assert.equal(await read('owner_pools_page', invalid, null, 64), null);
    assert.equal(await read('owner_pools_page', owner, some(invalid), 64), null);
    assert.deepEqual(await old('get_user_pools', invalid), []);
  }

  // Compare before doing any post-upgrade writes. Read all 64 retained
  // entries, the published LP, the tracker and its debt with both codecs.
  for (const image of [baseline, current]) {
    const query = user(ctx, image);
    assert.deepEqual(await catalog(ctx, f, image, 64), retained);
    assert.deepEqual(await query('get_admins'), [bytes(operator)]);
    assert.deepEqual(await query('admin_changes', 0n, 32), grants);
    assert.deepEqual(await query('positions', pool(1), owner, retained[0].published.some, 0n, 32), positions);
    assert.deepEqual(await feed(query, pool(1), fills, 1), totals);
    assert.deepEqual({...(await query('fill_capacity', pool(1))).some},
      {...state.capacity, catalog_limit:128n * 32768n + 967232n});
    assert.equal(await query('metadata', pool(65)), null);
  }
  await visibility(ctx, f, 64, alice, [1, 4], 13);
  await visibility(ctx, f, 64, bob, [2]);
  await visibility(ctx, f, 64, follower, all(64));

  // The delegated operator still cannot register a pool or advance receipts.
  await assert.rejects(callAs(operator, current, 'register', pool(65), bytes(f.registryId)), /controller required/);
  await assert.rejects(callAs(operator, baseline, 'acknowledge', pool(1), 2n), /controller required/);
  assert.equal(await callAs(operator, baseline, 'refresh', pool(1), 8), true);
  const published = (await read('metadata', pool(1))).some;
  assert.deepEqual([published.cursor, published.positions, published.dirty, published.published.some],
    [0n, 1n, false, retained[0].records]);
  assert.equal(await old('positions', pool(1), owner, retained[0].published.some, 0n, 1), null);
  const replacement = (await old('positions', pool(1), owner, published.published.some, 0n, 1)).some;
  assert.equal(replacement.length, 1);
  assert.notDeepEqual(replacement, positions.some);
  assert.equal(await call(baseline, 'acknowledge', pool(1), 2n), true);
  assert.deepEqual(await read('pending', pool(1), null), []);
  fills.push(await trade(ctx, first, 6n, true, 55n));
  for (const image of [current, baseline]) {
    assert.equal(await callAs(operator, image, 'ingest', pool(1), 8), true);
    await feed(user(ctx, image), pool(1), fills, 2);
  }
  assert.equal(await call(current, 'acknowledge', pool(1), 3n), true);
  assert.equal(await call(current, 'refresh', pool(1), 8), true);

  // Admit 65 from the original client, then fill the entire new allowance.
  await add(ctx, f, 65, baseline);
  assert.equal(await call(current, 'register', pool(65), bytes(f.registryId)), false);
  await visibility(ctx, f, 65, alice, [1, 4, 65]);
  await visibility(ctx, f, 65, follower, all(65));
  for (let n = 66; n <= 128; n++) await add(ctx, f, n, current);
  const full = await catalog(ctx, f, current, 128);
  assert.deepEqual(await catalog(ctx, f, baseline, 128), full);
  const fullOrdinals = all(128);
  await visibility(ctx, f, 128, follower, fullOrdinals);
  await visibility(ctx, f, 128, follower, fullOrdinals, 63);
  // An exclusive cursor is an ordering bound. It need not identify a pool.
  const bound = f.entries[32].ledger1;
  const beyond = sorted(f, 128).filter(id => order(id, bound) > 0);
  const offset = (await read('owner_pools_page', bytes(follower), some(bound), 29)).some;
  assert.deepEqual(offset.pools, beyond.slice(0, 29));
  assert.equal(offset.examined, Math.min(29, beyond.length));
  assert.deepEqual(offset.next, beyond.length > 29 ? some(beyond[28]) : null);
  await visibility(ctx, f, 128, alice, [1, 4, 65, 128]);
  await visibility(ctx, f, 128, bob, [2]);
  const top = sorted(f, 128).at(-1);
  assert.equal(await callAs(sparse, baseline, 'follow', top, true), true);
  const ordinal = f.entries.findIndex(e => hex(e.id) === hex(top)) + 1;
  assert.equal(await visibility(ctx, f, 128, sparse, [ordinal]), 1);
  assert.equal(await visibility(ctx, f, 128, sparse, [ordinal], 1), 127);
  assert.equal(await callAs(sparse, current, 'follow', top, false), true);
  assert.equal(await visibility(ctx, f, 128, sparse, []), 1);

  // Bob removed pool 3 on V1. Only a new published ownership revision
  // after removal may restore the default visibility of this real LP.
  await open(ctx, f, 3, bob);
  await visibility(ctx, f, 128, bob, [2]);
  assert.equal(await call(baseline, 'refresh', pool(3), 8), true);
  await visibility(ctx, f, 128, bob, [2, 3], 17);
  assert.equal(await callAs(alice, current, 'remove_if_empty', pool(4)), true);
  assert.equal(await callAs(alice, baseline, 'follow', pool(64), true), true);
  assert.equal(await callAs(alice, current, 'follow', pool(65), false), true);
  await visibility(ctx, f, 128, alice, [1, 64, 128], 9);

  // A stale active hint cannot authorize a trade or hide the recovery route.
  const {direct, wallet} = readers(ctx, f, current);
  const e = f.entries.at(-1), key = {creation:e.creation};
  const find = () => direct.holdings(key, owner);
  assert.equal((await find()).cacheStatus, 'aligned');
  const registryBefore = (await f.watch('growth_capacity')).records;
  assert.equal(await f.govern('retire', e.creation), true);
  assert.equal((await f.watch('pool_by_creation', e.creation)).some.phase, 5);
  const stale = await find();
  assert.deepEqual([stale.entry.id, stale.recovery, stale.cacheStatus], [e.id, true, 'stale']);
  assert.equal(await callAs(operator, current, 'refresh', e.id, 8), true);
  const retired = (await old('metadata', e.id)).some;
  assert.deepEqual([retired.retired, retired.creation, retired.positions], [true, e.creation, 1n]);
  assert.equal(await old('get_pool', e.ledger1, e.ledger0, e.tier), null);
  assert.deepEqual((await read('get_pool', e.ledger1, e.ledger0, 3000)).some.pool, pool(1));
  assert.equal(await call(baseline, 'register', e.id, bytes(f.registryId)), false);
  await visibility(ctx, f, 128, alice, [1, 64, 128]);
  await visibility(ctx, f, 128, follower, fullOrdinals);
  const discovery = await wallet.scan(owner);
  assert.ok(discovery.records > registryBefore);
  assert.equal(discovery.examined, 128);
  assert.deepEqual(discovery.rows.map(r => [r.entry.id, r.first, r.phase]),
    [1, 64, 65, 128].map(n => [pool(n), 1n, n === 128 ? 'retired' : 'active']));
  const recovery = await find();
  assert.equal(recovery.cacheStatus, 'aligned');
  const net = await close(ctx, last, recovery);
  const settled = await find();
  assert.deepEqual([settled.recovery, settled.positions, settled.cacheStatus], [true, [], 'stale']);
  // Remove through the current authoritative revision while a *prior*
  // position is still visible to a client explicitly reading the old snapshot.
  const cached = () => old('positions', e.id, owner, retired.published.some, 0n, 1);
  assert.equal((await cached()).some.length, 1);
  assert.equal(await callAs(alice, baseline, 'remove_if_empty', e.id), true);
  assert.equal(await callAs(alice, current, 'remove_if_empty', e.id), false);
  assert.equal((await cached()).some.length, 1);
  await visibility(ctx, f, 128, alice, [1, 64]);
  assert.equal(await call(current, 'refresh', e.id, 8), true);
  assert.equal(await cached(), null);
  assert.equal((await old('metadata', e.id)).some.positions, 0n);
  assert.equal((await find()).cacheStatus, 'aligned');
  await visibility(ctx, f, 128, alice, [1, 64]);
  await visibility(ctx, f, 128, bob, [2, 3]);
  await visibility(ctx, f, 128, follower, fullOrdinals);
  await feed(old, pool(1), fills, 3);
  assert.equal((await read('fill_capacity', e.id)).some.catalog_count, 3n);
  const remaining = (await old('service_info')).cycles;
  assert.ok(remaining > 0n);
  console.log('CATALOG_V2', JSON.stringify({
    wasm:digest(current.wasm), retained:64, registered:128, oldClient:128, pageMax:64, emptyBeforeLast:127,
    fills:3, saved:3, registryExamined:discovery.examined, direct:discovery.rows.length,
    retired:String(e.creation), net, replayPaid:false, visibleAlice:[1, 64], visibleBob:[2, 3],
    catalogCyclesAtStart:String(cycles), catalogCyclesAtEnd:String(remaining),
  }));
  return 'V1 retained 64 entries, LP staging, preferences, operator grants and pending fills. Both clients read 128 registered pools. The original owner recovered the retired final LP once.';
}
