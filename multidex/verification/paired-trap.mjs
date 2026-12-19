// Fresh local controls and one instrumented KEEP. The shared fixture has
// three resting orders, 125 killed directs and exactly zero spare slots.
import assert from 'node:assert/strict';
import {alice, bo, cy} from '../exchange/test/ledgers.mjs';
import {args, fullBook} from './direct-trap.mjs';
export {args};

const USD = 0, ICP = 3, SOL = 4;
const requested = 2_000_000_000n, sold = 1_999_999_991n, received = 200_000_000n;
const floor = 10_010_000_000n, cap = 9_990_000_000n;
const beforeFees = [0n, 0n, 0n, 0n, 0n];
const probes = [
  [41n, /LOCAL_PAIRED_COMPACTED/],
  [43n, /LOCAL_PAIRED_SALE/],
  [45n, /LOCAL_PAIRED_PURCHASE/],
  [47n, /LOCAL_PAIRED_RECEIPT/],
  [49n, /LOCAL_PAIRED_COMMITTED/],
  [51n, /LOCAL_PAIRED_KILLED/],
];
const probeKeys = probes.flatMap(([k]) => [k, k + 1n]);
const minimum = key => key === 51n ? received + 1n : 1n;
const swap = (key, deadline, absolute = minimum(key)) =>
  ['partial_swap', SOL, ICP, key, key + 1n, requested, floor, cap, absolute, 1n, deadline];
const market = (head, asset) => head.markets.find(m => m.asset === asset);
const position = (head, asset) => {
  const {free, held, locked} = head.wallet.wallet.assets[asset];
  return [free, held, locked];
};
const callAs = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);

function outcome(paid) {
  return paid ? {status: 2, reason: 0, sold, received, sale_gross: 200_199_999n, sale_fee: 200_199n,
    buy_gross: 199_800_000n, buy_fee: 199_800n, residual: 0n, first_fill: 1n, last_sale: 1n, last_fill: 2n}
    : {status: 5, reason: 2, sold: 0n, received: 0n, sale_gross: 0n, sale_fee: 0n,
      buy_gross: 0n, buy_fee: 0n, residual: 0n, first_fill: 0n, last_sale: 0n, last_fill: 0n};
}

async function preview(as, key, deadline) {
  const paid = key !== 51n;
  const q = await as(alice, 'partial_quote', SOL, ICP, requested, floor, cap, minimum(key), 1n, deadline);
  assert.ok(q.created_ns > 0n && q.created_ns < deadline);
  assert.deepEqual({...q, sale_plan: q.sale_plan.map(f => ({...f})), buy_plan: q.buy_plan.map(f => ({...f}))}, {
    code: 0, source: SOL, target: ICP, sell_key: 0n, buy_key: 0n, requested, floor, cap,
    absolute: minimum(key), full: 1n, deadline_ns: deadline, created_ns: q.created_ns, ...outcome(paid),
    first_fill: 0n, last_sale: 0n, last_fill: 0n, free_source: requested, free_target: 0n, free_quote: 4_980_000n,
    sale_plan: paid ? [{amount: sold, price: floor, gross: 200_199_999n, fee: 200_199n}] : [],
    buy_plan: paid ? [{amount: received, price: cap, gross: 199_800_000n, fee: 199_800n}] : [],
  });
}

// Compare the private index and the public account projections independently.
// The only clock-dependent field removed from the original account is now.
async function read(ctx, image, peers, receipt = null) {
  const as = callAs(ctx, image), accounts = [], reserves = [], ledgers = [];
  for (const who of [alice, bo]) {
    const call = (...args) => as(who, ...args);
    const head = await call('account_snapshot');
    const {now, ...wallet} = head.wallet.wallet;
    const check = page => {
      assert.deepEqual([...page.owner], [...who.toUint8Array()]);
      assert.equal(page.revision, head.revision);
    };
    check(head);
    const archive = [], direct = [];
    for (const n of who === alice && receipt ? [64, 61] : [0]) {
      const p = await call('account_archive', head.revision, archive.at(-1)?.order.id ?? 0n, 0n);
      check(p);
      assert.deepEqual([p.code, p.orders.length, p.fills, p.has_more], [0, n, [], n === 64]);
      archive.push(...p.orders);
    }
    for (const n of who === alice ? [64, 61] : [0]) {
      const p = await call('direct_page', direct.at(-1)?.key ?? 0n, 64);
      check(p);
      assert.deepEqual([p.items.length, p.more], [n, n === 64]);
      direct.push(...p.items);
    }
    const own = who === alice ? receipt : null;
    const page = await call('partial_page', 0n, 64);
    check(page);
    assert.deepEqual([page.items, page.more], [own ? [own] : [], false]);
    const rows = await call('order_status', probeKeys);
    assert.equal(rows.length, probeKeys.length);
    for (const [i, key] of probeKeys.entries()) {
      if (own && (key === own.sell_key || key === own.buy_key)) {
        const asset = key === own.sell_key ? SOL : ICP;
        const t = market(head, asset).orders.find(t => t.key === key);
        assert.deepEqual([rows[i].some.asset, rows[i].some.order], [asset, t]);
      } else assert.equal(rows[i], null);
    }
    assert.equal((await call('maker_state')).through, receipt ? 130n : 128n);
    const fills = await call('my_fills', 0n, 200);
    assert.deepEqual(fills.map(r => r.fill), head.markets.flatMap(m => m.fills).sort((a, b) => Number(a.id - b.id)));
    accounts.push({...head, wallet: {...head.wallet, wallet}, archive, direct});
  }
  const revision = accounts[0].revision;
  assert.equal(accounts[1].revision, revision);
  const guest = await as(cy, 'partial_page', 0n, 64);
  assert.deepEqual([guest.revision, guest.items, guest.more], [0n, [], false]);
  for (const l of peers) {
    const total = [275_000_000n, 0n, 0n, received, requested][l.asset];
    const r = await ctx.call(image, 'reserve_status', l.asset);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked, r.unresolved],
      [revision, true, true, false, total, total, receipt?.status === 2 && l.asset === USD ? 599_998n : 0n, 0n, 0]);
    const reserve = await l.reserve(), a = await l.balance(alice), b = await l.balance(bo);
    const supply = await l.actor.icrc1_total_supply();
    assert.equal(reserve, total);
    assert.equal(supply, a + b + reserve);
    reserves.push(r);
    ledgers.push({reserve, a, b, supply, blocks: await l.blocks()});
  }
  return {accounts, revision, ledgers, reserves};
}

export async function seed(ctx) {
  const state = await fullBook(ctx);
  const {peers, before, deadline} = state, as = callAs(ctx, ctx.baseline);
  assert.deepEqual(await read(ctx, ctx.baseline, peers), before);
  for (const [key, diagnostic] of probes) {
    await preview(as, key, deadline);
    await assert.rejects(as(alice, ...swap(key, deadline)), diagnostic);
    assert.equal((await as(alice, 'partial_status', key)).code, 8);
    assert.equal((await as(alice, 'partial_status', key + 1n)).code, 8);
    assert.deepEqual(await read(ctx, ctx.baseline, peers), before, 'state changed at ' + diagnostic);
  }
  const drain = await ctx.call(ctx.baseline, 'set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks], [true, 0n, 0]);
  return state;
}

function checkFills(taker, maker, receipt) {
  assert.deepEqual(position(taker, SOL), [9n, 0n, 0n]);
  assert.deepEqual(position(maker, SOL), [sold, 0n, 0n]);
  assert.deepEqual(position(taker, ICP), [received, 0n, 0n]);
  assert.deepEqual(position(maker, ICP), [0n, 0n, 0n]);
  assert.deepEqual(position(maker, USD), [249_400_002n, 0n, 0n]);
  for (const [asset, id, n, price, gross, takerFee, makerFee] of [
    [SOL, 1n, sold, floor, 200_199_999n, 200_199n, 100_099n],
    [ICP, 2n, received, cap, 199_800_000n, 199_800n, 99_900n],
  ]) {
    const bid = asset === SOL;
    const peer = market(maker, asset).orders[0];
    // The nine remaining SOL atoms have zero gross and cannot stay live.
    assert.deepEqual([peer.id, peer.key, peer.status, peer.remaining, peer.held, peer.filled, peer.fee],
      [id, id, bid ? 3 : 2, bid ? 9n : 0n, 0n, n, makerFee]);
    for (const [head, isMaker] of [[taker, false], [maker, true]]) {
      const fills = market(head, asset).fills;
      assert.equal(fills.length, 1);
      assert.deepEqual({...fills[0]}, {id, key: isMaker ? id : 48n + id,
        side: isMaker === bid ? 0 : 1, maker: isMaker, amount: n, price, gross,
        fee: isMaker ? makerFee : takerFee, at_ns: receipt.created_ns});
    }
  }
}

async function settle(ctx, image, state, key) {
  const {before, peers, deadline} = state, as = callAs(ctx, image), paid = key === 49n;
  assert.deepEqual(await read(ctx, image, peers), before);
  await preview(as, key, deadline);
  assert.equal(await as(alice, ...swap(key, deadline)), 0);
  const r = await as(alice, 'partial_status', key);
  assert.ok(r.created_ns > 0n && r.created_ns < deadline);
  assert.deepEqual({...r}, {code: 0, source: SOL, target: ICP, sell_key: key, buy_key: key + 1n, requested, floor, cap,
    absolute: minimum(key), full: 1n, deadline_ns: deadline, created_ns: r.created_ns, ...outcome(paid),
    free_source: 0n, free_target: 0n, free_quote: 0n, sale_plan: [], buy_plan: []});
  assert.equal((await as(bo, 'partial_status', key)).code, 8);
  assert.equal((await as(alice, 'partial_status', key + 1n)).code, 8);
  const after = await read(ctx, image, peers, r);
  const [a, b] = after.accounts, [original, other] = before.accounts;
  assert.equal(after.revision, before.revision + 1n);
  assert.deepEqual(after.ledgers, before.ledgers);
  assert.deepEqual(a.direct, original.direct);
  assert.deepEqual(a.archive.map(row => [row.asset, row.order]), market(original, ICP).orders.slice(1).map(t => [ICP, t]));
  assert.deepEqual(market(a, ICP).orders[0], market(original, ICP).orders[0]);
  assert.deepEqual(position(a, USD), [4_980_000n, 20_020_000n, 0n]);
  assert.deepEqual(after.reserves.map(row => row.fees), paid ? [599_998n, 0n, 0n, 0n, 0n] : beforeFees);
  for (const [asset, sale] of [[SOL, true], [ICP, false]]) {
    const book = market(a, asset);
    assert.equal(book.orders.length, sale ? 1 : 2);
    const amount = sale ? requested : r.received, filled = sale ? r.sold : r.received;
    assert.deepEqual({...book.orders.at(-1)}, {
      id: sale ? 129n : 130n, route_peer: sale ? key + 1n : key, key: sale ? key : key + 1n,
      side: sale ? 1 : 0, kind: 6, status: r.status, amount, price: sale ? floor : cap,
      filled, remaining: amount - filled, held: 0n, gross: sale ? r.sale_gross : r.buy_gross,
      fee: sale ? r.sale_fee : r.buy_fee, created_ns: r.created_ns, deadline_ns: deadline,
    });
  }
  if (paid) checkFills(a, b, r);
  else {
    assert.deepEqual(a.wallet, original.wallet);
    assert.deepEqual(b.wallet, other.wallet);
    assert.deepEqual(b.markets, other.markets);
    assert.deepEqual(a.markets.flatMap(m => m.fills), []);
  }
  assert.equal(await as(alice, ...swap(key, deadline)), 0);
  assert.equal(await as(alice, ...swap(key, deadline, minimum(key) + 1n)), 10);
  assert.deepEqual(await as(alice, 'partial_status', key), r);
  assert.deepEqual(await read(ctx, image, peers, r), after);
  return {key: Number(key), status: r.status, reason: r.reason, retired: a.archive.length,
    direct: a.direct.length, paired: 1, commits: Number(after.revision - before.revision),
    sold: Number(r.sold), received: Number(r.received), fees: Number(after.reserves[USD].fees),
    fills: a.markets.flatMap(m => m.fills).length, held: Number(position(a, USD)[1]), ledgers: peers.length};
}

export async function verify(ctx) {
  assert.notEqual(ctx.previous.wasmSha256, ctx.current.wasmSha256);
  await settle(ctx, ctx.current, ctx.state, 49n);
  return 'Six named traps rolled back paired swaps on a full book. After KEEP one retry archived 125 orders, retained nine SOL atoms and committed two fills with 599998 fee atoms. The 20020000 hold and all five ledger histories stayed unchanged.';
}

// Tiny wrappers in the temporary scenario directory expose each control
// as a fresh seed on the actual candidate, without any injected trap.
export async function paidControl(ctx) {
  console.log(JSON.stringify(await settle(ctx, ctx.baseline, await fullBook(ctx), 49n)));
}

export async function killedControl(ctx) {
  console.log(JSON.stringify(await settle(ctx, ctx.baseline, await fullBook(ctx), 51n)));
}
