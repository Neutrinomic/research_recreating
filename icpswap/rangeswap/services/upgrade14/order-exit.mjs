// J13/J14 on a registered pool. Both upper orders have the same owner,
// price range and limit. Only the order and position IDs distinguish them.
import {Assert} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {deadline, intent, waitFor} from '../../test/rehearse.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture, pull} from './fixture.mjs';
import {releases, V5} from './images.mjs';
import {local, selection} from './local.mjs';
export {args} from './fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const balances = (t, owner) => Promise.all(t.ledgers.map(l => l.balance(owner)));
const heights = t => Promise.all(t.ledgers.map(async l => (await l.admin.icrc3_get_blocks([])).log_length));
const terms = async (pic, t) => ({fee0:t.ledgers[0].fee, fee1:t.ledgers[1].fee, expires:await deadline(pic)});
const command = (fees, id, op, position, fields) => ({
  ...fees, id, op, position, lower:0, upper:0, desired0:0n, desired1:0n, minimum0:0n, minimum1:0n,
  order:0n, liquidity:[], other:bytes(Principal.anonymous()), limit:0, subaccount:[], ...fields,
});
const desk = (pic, t, image, who = t.lp) => client(pic, t.id, image.wire, who);

async function pulse(pic, ms = 1100) {
  await pic.tick(5);
  await pic.advanceTime(ms);
  await pic.tick(8);
}

async function resting(owner, tick) {
  const book = await owner('limit_orders', false);
  assert.deepEqual(book, await owner('limit_orders', true));
  assert.deepEqual([book.enabled, book.lower], [true, []]);
  assert.deepEqual(book.upper.map(r => [r.order, r.position, r.limit, r.input0, r.input1]),
    [[1n, 2n, 120, 2999n, 0n], [2n, 3n, 120, 2999n, 0n]]);
  const positions = [];
  for (const row of book.upper) {
    const p = await owner('position', row.position);
    assert.deepEqual([p.order, p.state, p.limit, p.lower, p.upper, p.upper_order, p.liquidity],
      [row.order, 1, 120, 60, 180, true, [503033n, 0n]]);
    if (tick === 120) {
      assert.deepEqual([p.principal0, p.principal1, p.income0, p.income1], [1497n, 1515n, 0n, 4n]);
    }
    positions.push(p);
  }
  assert.equal((await owner('metadata')).tick, tick);
  assert.equal((await owner('balances')).high, 8n);
  assert.equal(await owner('active_worker'), 0n);
  assert.deepEqual(await owner('limit_order_queue'), {pending:null, stack:[]});
  return {book, positions, history:await owner('order_history', 0n, 32)};
}

export async function orderFixture(ctx, images) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256, V5);
  assert.equal(images.path, 'direct');
  const {pic} = ctx, {source} = images;
  const f = await fixture(ctx, images, {count:1});
  const [t] = f.targets, [left, right] = t.ledgers;
  const fees = await terms(pic, t), owner = desk(pic, t, source);
  await pull(pic, source.wire, t.id, t.lp, left, fees, 0, 4n, 6000n);
  for (const [id, position] of [[5n, 2n], [7n, 3n]]) {
    const mint = command(fees, id, 1, 0n, {lower:60, upper:180, desired0:3000n});
    assert.equal(await owner('liquidity', mint), 0);
    assert.equal(await owner('liquidity', command(fees, id + 1n, 7, position, {limit:120})), 0);
  }
  await pull(pic, source.wire, t.id, t.trader, right, fees, 1, 3n, 7588n);
  await pic.tick(12);
  const health = await desk(pic, t, source, f.gov)('operator_health');
  assert.deepEqual([health.admissions, health.pending_operations, health.users], [11, 1, 2]);
  assert.deepEqual(await balances(t, t.id), [9000n, 11088n]);
  await resting(owner, 0);
  return f;
}

async function upgrade(ctx, images, f, tick) {
  const [t] = f.targets, pool = t.id.toText();
  const host = local(ctx, images, f);
  const before = await resting(desk(ctx.pic, t, images.source), tick);
  const baseline = await heights(t);
  const directory = mkdtempSync(join(tmpdir(), 'rangeswap-order-exit-'));
  try {
    const approvals = new Map(), id = 'orders';
    const open = () => coordinator(directory, host, k => approvals.get(k));
    approvals.set(id, await open().review(id, selection(f, images.source)));
    await open().admit(id);
    const result = await open().run(id);
    assert.deepEqual(result.tasks.map(r => [r.pool, r.creation, r.stage, r.revision]),
      [[pool, String(t.creation), 'Done', f.revision + 1]], JSON.stringify(result));
    assert.deepEqual(open().status(id), result);
  } finally {
    rmSync(directory, {recursive:true, force:true});
  }
  assert.equal((await f.govern('metadata')).changes, f.revision + 1);
  assert.equal((await host.profile(pool, String(t.creation))).digest, images.destination.wasmSha256);
  assert.deepEqual(await host.backups(pool), []);
  assert.equal(await host.mode(pool), 0);
  assert.equal(await host.dispatchPaused(pool, true), false);
  assert.deepEqual(await heights(t), baseline);
  for (const image of [images.source, images.destination]) {
    assert.deepEqual(await resting(desk(ctx.pic, t, image), tick), before);
    assert.deepEqual(await desk(ctx.pic, t, image, t.trader)('operation', 2n), t.pending);
  }
}

async function swap(pic, t, trader, id, used, gross, fee, tick) {
  const trade = intent(id, 0, used, {...await terms(pic, t), minimum:gross, zero_for_one:false});
  const expected = {used, gross, fee, tick};
  const check = ({used, gross, fee, tick}) => assert.deepEqual({used, gross, fee, tick}, expected);
  check(await trader('quote', false, used));
  assert.equal(await trader('submit', trade), 0);
  check(await waitFor(pic, trader, id));
  assert.equal((await trader('metadata')).tick, tick);
  assert.equal(await trader('submit', trade), 0);
  return {id, ...expected};
}

// Check each promised amount against both generated clients, including the
// absence of a ledger receipt for dust. The block number is ledger-local.
async function leg(clients, row, number, asset, expected, token, tip) {
  const part = number === 1 ? row.output : row.refund;
  const {state, gross, fee} = part;
  const paid = expected > token.fee;
  const block = paid ? tip[asset]++ : null;
  assert.deepEqual([state, gross, fee, part.block?.some ?? null],
    [paid ? 4 : expected ? 6 : 0, expected, expected ? token.fee : 0n, block]);
  for (const owner of clients) {
    assert.deepEqual(await owner('operation', row.id), row);
    assert.equal(await owner('verify_receipt', row.id, number, block ?? 0n), paid);
    assert.equal(await owner('resume', row.id), false);
  }
  return {asset, state, gross, fee, net:paid ? gross - fee : 0n, block,
    kept:paid ? 0n : gross, verified:paid};
}

async function exit(pic, t, clients, tip, order, gross) {
  const automatic = order === 2n, state = automatic ? 3 : 4;
  const position = order + 1n, request = order + 8n;
  const row = await waitFor(pic, clients[1], request);
  for (const owner of clients) {
    assert.deepEqual(await owner('order_result', order), {request, position, state});
    assert.equal((await owner('position', position)).id, 0n);
    assert.deepEqual(await owner('liquidity_receipt', request),
      {order, position, state, paid0:gross[0], paid1:gross[1]});
  }
  const legs = [];
  for (const [asset, token] of t.ledgers.entries()) {
    legs.push(await leg(clients, row, asset + 1, asset, gross[asset], token, tip));
  }
  assert.deepEqual(await heights(t), tip);
  return {order, position, request, state, automatic, legs};
}

async function close(pic, t, clients, traders, interior, trades) {
  const [old, owner] = clients, [previous, trader] = traders;
  const before = await heights(t), tip = [...before];
  const fees = await terms(pic, t);
  const gross = interior ? [1n, 3042n] : [1497n, 1519n];
  const snapshot = await resting(owner, interior ? 179 : 120);
  const [p] = snapshot.positions;
  assert.deepEqual([p.principal0 + p.income0, p.principal1 + p.income1], gross);
  const cancel = command(fees, 9n, 8, 2n, {order:1n, minimum0:gross[0], minimum1:gross[1]});
  assert.equal(await trader('liquidity', cancel), 6);
  assert.equal(await old('liquidity', {...cancel, order:2n}), 10);
  assert.equal(await old('liquidity', {...cancel, minimum1:gross[1] + 1n}), 7);
  assert.equal(await owner('liquidity', command(fees, 9n, 4, 2n, {liquidity:p.liquidity})), 10);
  assert.deepEqual(await resting(owner, interior ? 179 : 120), snapshot);
  assert.deepEqual(await heights(t), before);

  assert.equal(await old('liquidity', cancel), 0);
  const reserved = await owner('balances');
  const dust = interior ? 1n : 0n;
  assert.deepEqual([reserved.available0, reserved.reserved0, reserved.reserved1],
    [dust, gross[0] - dust, gross[1]]);
  const canceled = await exit(pic, t, clients, tip, 1n, gross);
  assert.equal(await owner('liquidity', cancel), 0);
  assert.deepEqual((await owner('limit_orders', true)).upper, snapshot.book.upper.slice(1));

  // The surviving sibling converts only at the far edge. The registered
  // pool must run its own Reactor worker without any manual worker calls.
  trades.push(interior ? await swap(pic, t, trader, 7n, 3n, 1n, 1n, 180)
    : await swap(pic, t, trader, 5n, 1526n, 1497n, 5n, 180));
  const other = command(fees, 10n, 8, 3n, {order:2n});
  assert.deepEqual((await owner('limit_order_queue')).stack.map(r => r.order), [2n]);
  assert.equal(await old('liquidity', other), 10);
  await pulse(pic);
  assert.equal((await owner('limit_order_queue')).pending.some.order, 2n);
  assert.equal(await owner('liquidity', other), 10);
  await pulse(pic);
  const filled = await exit(pic, t, clients, tip, 2n, [0n, 3044n]);
  assert.equal(await old('liquidity', other), 2);
  assert.equal(await owner('liquidity', {...other, id:11n}), 8);
  const exits = [canceled, filled];
  const history = await old('order_history', 0n, 32);
  assert.deepEqual(await owner('order_history', 0n, 32), history);
  assert.deepEqual(history.rows.map(r => [r.order, r.state.some, r.exit.some, r.settled]),
    [[1n, 4, 9n, true], [2n, 3, 10n, true]]);
  const feed = (await owner('owner_activity', [], 32, false)).some;
  const exitsOnly = feed.rows.map(r => r.operation).filter(op => [8, 9].includes(op.op));
  assert.deepEqual(exitsOnly.map(r => [r.order, r.position, r.status.id, r.automatic, r.status.settled]),
    [[2n, 3n, 10n, true, true], [1n, 2n, 9n, false, true]]);
  assert.equal((await trader('order_result', 2n)).request, 0n);
  assert.deepEqual(await owner('positions', bytes(t.lp), 0n, 32), [1n]);
  assert.deepEqual(await owner('limit_order_queue'), {pending:null, stack:[]});
  assert.deepEqual(await owner('failed_limit_orders'), []);

  assert.deepEqual(await trader('operation', 2n), t.pending);
  assert.deepEqual(await trader('balances'), {...t.credit, high:interior ? 7n : 5n,
    available0:interior ? 8995n : 7500n});
  assert.equal(await previous('resume', 2n), true);
  const withdrawal = await leg(traders, await waitFor(pic, trader, 2n), 1, 1, 100n, t.ledgers[1], tip);
  assert.equal(await trader('submit', t.hold), 0);
  assert.equal(await old('liquidity', cancel), 0);
  await pulse(pic, 90000);
  const after = await heights(t);
  assert.deepEqual(after, tip);
  const vault = await balances(t, t.id), lpWallet = await balances(t, t.lp);
  const available = await owner('balances'), user = await trader('balances');
  assert.deepEqual(available, {available0:dust, available1:0n, reserved0:0n, reserved1:0n, high:10n});
  assert.equal(user.reserved1, 0n);
  assert.deepEqual(await balances(t, t.trader), [0n, withdrawal.net]);
  assert.deepEqual(lpWallet, [canceled.legs[0].net, canceled.legs[1].net + filled.legs[1].net]);
  const m = await owner('metadata');
  assert.deepEqual(vault, [m.inventory0 + dust + user.available0, m.inventory1 + user.available1]);
  return {exits, withdrawal, before, after, vault, lpWallet, dust};
}

export async function seed(ctx) {
  const {pic} = ctx, images = await releases('direct');
  const interior = process.env.RANGESWAP_AT_INTERIOR === '1';
  const f = await orderFixture(ctx, images), [t] = f.targets;
  const clients = [images.source, images.destination].map(image => desk(pic, t, image));
  const traders = [images.source, images.destination].map(image => desk(pic, t, image, t.trader));
  const trades = [], tickAtKeep = interior ? 120 : 0;
  // Base L=1001550 consumes 3020. The remaining 3042 trades against
  // two orders of L=503033 and stops at the limit, inside [60,180).
  const enter = async () => {
    trades.push(await swap(pic, t, traders[0], 4n, 6062n, 6003n, 20n, 120));
    await pulse(pic, 15000);
    await resting(clients[0], 120);
  };
  if (interior) await enter();
  await upgrade(ctx, images, f, tickAtKeep);
  if (!interior) await enter();
  else {
    // At tick 179 each position still has one atom of input, below its
    // ledger fee. Cancellation keeps that atom available to the owner.
    await pull(pic, images.destination.wire, t.id, t.trader, t.ledgers[1], await terms(pic, t), 1, 5n, 1524n);
    trades.push(await swap(pic, t, traders[1], 6n, 3047n, 2991n, 10n, 179));
  }
  const receipts = await close(pic, t, clients, traders, interior, trades);
  const host = local(ctx, images, f), pool = t.id.toText();
  const settled = await host.observe(pool, true);
  assert.deepEqual(settled, await host.observe(pool, false));
  assert.deepEqual(settled.business.receipts.open, []);
  assert.equal(settled.business.receipts.rows.length, interior ? 17 : 15);
  const end = (await f.govern('metadata')).changes;
  assert.equal(end, f.revision + 1);
  const report = {case:interior ? 'interior' : 'before', claims:['UniqueExit'], registry:V5,
    from:images.source.wasmSha256, to:images.destination.wasmSha256,
    pool:t.id.toText(), creation:t.creation, lp:t.lp.toText(), trader:t.trader.toText(),
    ledgers:t.ledgers.map(l => l.id.toText()), start:f.revision, end, tickAtKeep, trades, ...receipts};
  console.log('UPGRADE14_ORDERS', JSON.stringify(report, (_, v) => typeof v === 'bigint' ? String(v) : v));
  return 'Retained both resting orders during KEEP at tick ' + tickAtKeep +
    ', canceled one, filled its sibling at 180 and settled the original withdrawal once.';
}
