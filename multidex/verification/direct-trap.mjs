// Only the baseline has trap hooks. The next order forces compaction,
// so each failed turn must restore both the book and its private indexes.
import assert from 'node:assert/strict';
import {alice, bo} from '../exchange/test/ledgers.mjs';
import {args, prepare} from './route-trap.mjs';
export {args};

const USD = 0, ICP = 3, SOL = 4;
const unit = 100_000_000n, input = 2_000_000_000n, net = 199_999_800n;
const keys = Array.from({length: 125}, (_, i) => 1000n + BigInt(i));
const sale = (key, deadline, minimum = net) =>
  ['direct_swap', SOL, 1, true, key, input, 100n * unit, minimum, deadline];
const holdings = (head, asset) => {
  const {free, held, locked} = head.wallet.wallet.assets[asset];
  return [free, held, locked];
};
const market = (head, asset) => head.markets.find(m => m.asset === asset);

async function read(ctx, image, peers, paid = false) {
  const accounts = [], ledgers = [], reserves = [];
  for (const who of [alice, bo]) {
    const call = (...args) => ctx.callAs(who, image, ...args);
    const head = await call('account_snapshot');
    const {now, ...wallet} = head.wallet.wallet;
    assert.ok(now > 0n && !head.has_more);
    const check = page => {
      assert.deepEqual([...page.owner], [...who.toUint8Array()]);
      assert.equal(page.revision, head.revision);
    };
    check(head);
    const archive = [], direct = [];
    for (const count of who === alice && paid ? [64, 61] : [0]) {
      const after = archive.at(-1)?.order.id ?? 0n;
      const page = await call('account_archive', head.revision, after, 0n);
      check(page);
      assert.deepEqual([page.code, page.orders.length, page.fills, page.has_more],
        [0, count, [], count === 64]);
      archive.push(...page.orders);
    }
    for (const count of who === alice ? [64, paid ? 62 : 61] : [0]) {
      const page = await call('direct_page', direct.at(-1)?.key ?? 0n, 64);
      check(page);
      assert.deepEqual([page.items.length, page.more], [count, count === 64]);
      direct.push(...page.items);
    }
    assert.deepEqual(direct.map(r => r.key), who !== alice ? [] : paid ? [45n, ...keys] : keys);
    const {through} = await call('maker_state');
    assert.equal(through, paid ? 129n : 128n);
    accounts.push({...head, wallet: {...head.wallet, wallet}, archive, direct});
  }
  const revision = accounts[0].revision;
  assert.equal(accounts[1].revision, revision);
  for (const p of peers) {
    const total = [275_000_000n, 0n, 0n, 2n * unit, input][p.asset];
    const audit = await ctx.call(image, 'reserve_status', p.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees,
      audit.locked, audit.unresolved, audit.revision],
      [true, true, total, total, paid && p.asset === USD ? 300_300n : 0n, 0n, 0, revision]);
    const reserve = await p.reserve(), a = await p.balance(alice), b = await p.balance(bo);
    const supply = await p.actor.icrc1_total_supply();
    assert.equal(reserve, total);
    assert.equal(supply, reserve + a + b);
    reserves.push(audit);
    ledgers.push({reserve, a, b, supply, blocks: await p.blocks()});
  }
  return {accounts, revision, ledgers, reserves};
}

export async function fullBook(ctx) {
  const {peers, deadline, before: initial} = await prepare(ctx);
  // Bo's only ask is 99.90. A one-dollar limit kills each fully funded
  // exact buy without touching Alice's original ICP bid or either wallet.
  for (const key of keys) {
    assert.equal(await ctx.callAs(alice, ctx.baseline, 'direct_swap',
      ICP, 0, true, key, 1_001_000n, unit, unit, deadline), 0);
  }
  const before = await read(ctx, ctx.baseline, peers);
  const [a, b] = before.accounts;
  assert.equal(before.revision, initial.accounts[0].revision + 125n);
  assert.deepEqual(before.ledgers.map(l => l.blocks), initial.blocks);
  for (const [i, head] of before.accounts.entries()) {
    assert.deepEqual(head.wallet, initial.accounts[i].wallet);
    assert.deepEqual(head.markets.flatMap(m => m.fills), []);
  }
  assert.deepEqual(b.markets, initial.accounts[1].markets);
  const killed = market(a, ICP).orders.slice(1);
  assert.equal(killed.length, 125);
  assert.deepEqual(market(a, ICP).orders[0], market(initial.accounts[0], ICP).orders[0]);
  for (const [i, row] of killed.entries()) {
    const d = a.direct[i];
    assert.deepEqual([row.id, row.key, row.status, row.filled, row.held, row.fee],
      [4n + BigInt(i), keys[i], 5, 0n, 0n, 0n]);
    assert.deepEqual([d.code, d.asset, d.side, d.exact, d.input, d.limit, d.minimum, d.target,
      d.deadline_ns, d.status, d.reason, d.spent, d.received, d.first_fill, d.last_fill],
      [0, ICP, 0, true, 1_001_000n, unit, unit, unit, deadline, 5, 1, 0n, 0n, 0n, 0n]);
  }
  return {peers, deadline, before};
}

export async function seed(ctx) {
  const state = await fullBook(ctx);
  for (const [key, reason] of [[43n, /LOCAL_DIRECT_PROJECTED/], [44n, /LOCAL_DIRECT_INSERTED/],
    [45n, /LOCAL_DIRECT_COMMITTED/], [46n, /LOCAL_DIRECT_KILLED/]]) {
    await assert.rejects(ctx.callAs(alice, ctx.baseline,
      ...sale(key, state.deadline, key === 46n ? net + 1n : net)), reason);
    assert.equal((await ctx.callAs(alice, ctx.baseline, 'direct_status', key)).code, 8);
    assert.deepEqual(await read(ctx, ctx.baseline, state.peers), state.before,
      'trapped direct swap published state at ' + reason);
  }
  const stop = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
  assert.deepEqual([stop.paused, stop.pending_call_callbacks, stop.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

export async function settle(ctx, image, {peers, before, deadline}) {
  const call = (...args) => ctx.callAs(alice, image, ...args);
  assert.deepEqual(await read(ctx, image, peers), before);
  assert.equal(await call(...sale(45n, deadline)), 0);
  const after = await read(ctx, image, peers, true);
  const [a, b] = after.accounts;
  assert.equal(after.revision, before.revision + 1n);
  assert.deepEqual(after.ledgers, before.ledgers);
  assert.deepEqual(a.direct.slice(1), before.accounts[0].direct);
  assert.deepEqual(a.archive.map(t => t.asset), keys.map(() => ICP));
  assert.deepEqual(a.archive.map(t => t.order), market(before.accounts[0], ICP).orders.slice(1));
  assert.deepEqual(market(a, ICP).orders, market(before.accounts[0], ICP).orders.slice(0, 1));
  assert.deepEqual(market(b, ICP), market(before.accounts[1], ICP));
  assert.deepEqual(holdings(a, USD), [204_979_800n, 20_020_000n, 0n]);
  assert.deepEqual(holdings(b, USD), [49_699_900n, 0n, 0n]);
  assert.deepEqual(holdings(a, SOL), [0n, 0n, 0n]);
  assert.deepEqual(holdings(b, SOL), [input, 0n, 0n]);
  for (const [i, head] of after.accounts.entries()) {
    assert.deepEqual(holdings(head, ICP), holdings(before.accounts[i], ICP));
    const {orders, fills} = market(head, SOL);
    assert.equal(orders.length, 1);
    assert.equal(fills.length, 1);
    assert.equal(head.markets.flatMap(m => m.fills).length, 1);
    const t = orders[0], f = fills[0], fee = i ? 100_100n : 200_200n;
    assert.deepEqual([t.id, t.key, t.status, t.filled, t.remaining, t.held, t.gross, t.fee],
      [i ? 1n : 129n, i ? 1n : 45n, 2, input, 0n, 0n, 200_200_000n, fee]);
    assert.deepEqual([f.id, f.key, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns],
      [1n, t.key, !!i, input, 1001n * unit / 10n, t.gross, fee, a.direct[0].created_ns]);
  }
  const d = await call('direct_status', 45n);
  assert.deepEqual(d, a.direct[0]);
  assert.deepEqual([d.code, d.asset, d.side, d.exact, d.minimum, d.limit, d.deadline_ns, d.status,
    d.reason, d.spent, d.received, d.fee, d.first_fill, d.last_fill],
    [0, SOL, 1, true, net, 100n * unit, deadline, 2, 0, input, net, 200_200n, 1n, 1n]);
  assert.equal(await call(...sale(45n, deadline)), 0);
  assert.equal(await call(...sale(45n, deadline, net + 1n)), 10);
  assert.deepEqual(await read(ctx, image, peers, true), after, 'replay or conflict changed settlement');
}

export async function verify(ctx) {
  assert.notEqual(ctx.current.wasmSha256, ctx.previous.wasmSha256);
  await settle(ctx, ctx.current, ctx.state);
  return 'Four local traps rolled back direct swaps and book rollover. After KEEP one retry archived 125 tickets, committed one fill and 300300 fee atoms, preserving the 20020000 hold and all five ledger histories.';
}
