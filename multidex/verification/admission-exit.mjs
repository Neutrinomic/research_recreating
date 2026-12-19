// D-06 and F-04. Independent order ingress, maker cancellation and a
// separately authorized withdrawal. Exercise the installed canister directly.
// This does not bypass or clear the ordinary desk's pending order marker.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const schedules = ['OPV', 'OVP', 'POV', 'PVO', 'VOP', 'VPO'];
const price = 1_000_000_000n;
const hold = 10_010_000n;
const boDeposit = 2_000_000_000n;

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const peers = await installLedgers(ctx);
  const [usd, btc] = peers;
  const net = hold - usd.fee;
  assert.equal(net, 10_009_000n);
  const as = who => (...args) => ctx.callAs(who, baseline, ...args);
  const a = as(alice), b = as(bo);
  for (const p of peers) assert.equal(await ctx.call(baseline, 'configure', p.asset, p.canisterId.toUint8Array()), 0);
  const otherLedgers = () => Promise.all(peers.slice(1).map(p => p.blocks()));
  const others = await otherLedgers();
  const deposit = async (who, key, amount) => {
    const block = await usd.push(who, amount, key);
    await checkReceipt(usd, block, {from: who, to: canisterId, key, amount});
    assert.equal(await as(who)('claim_push', 0, amount, key, block), 0);
  };
  await deposit(bo, 1000n, boDeposit);
  const bid = key => ({key, asset: btc.asset, side: 0, amount: btc.unit, price, post_only: true, deadline_ns: 0n});
  for (let group = 0; group < 4; ++group) {
    const batch = Array.from({length: 32}, (_, i) => bid(BigInt(group * 32 + i + 1)));
    assert.deepEqual([...await b('maker_batch', batch)], Array(32).fill(0));
  }
  const audit = async (boOrders, free, held, locked) => {
    const reserve = await ctx.call(baseline, 'reserve_status', 0);
    const total = boDeposit + free + held + locked;
    assert.deepEqual([reserve.valid, reserve.exact, reserve.frozen, reserve.actual, reserve.liabilities,
      reserve.locked, reserve.fees, reserve.unresolved], [true, true, false, total, total, locked, 0n, 0]);
    assert.equal(await usd.reserve(), total);
    const wallet = async who => {
      const row = (await who('wallet')).assets[0];
      return [row.free, row.held, row.locked];
    };
    assert.deepEqual(await wallet(a), [free, held, locked]);
    assert.deepEqual(await wallet(b), [boDeposit - hold * boOrders, hold * boOrders, 0n]);
    const depth = await a('book', btc.asset);
    assert.deepEqual(depth.bids.map(x => [x.price, x.amount]), [[price, (boOrders + held / hold) * btc.unit]]);
    assert.deepEqual([depth.asks, depth.fills], [[], []]);
    return reserve.revision;
  };
  const observations = [];
  for (const [i, sequence] of schedules.entries()) {
    const base = 1001n + 10n * BigInt(i), order = base + 1n, payout = base + 2n;
    if (i) assert.deepEqual([...await b('maker_batch', [bid(128n + BigInt(i))])], [0]);
    await deposit(alice, base, hold);
    const until = await nowNs(pic) + 600_000_000_000n;
    const reserve = k => a('prepare_withdraw', 0, net, k, until);
    const lookup = () => a('order_status', [order]);
    const tx = k => a('transfer_status', k);
    const tip = await usd.blocks();
    let boOrders = 128n, free = hold, held = 0n, locked = 0n;
    let revision = await audit(boOrders, free, held, locked);
    let orderCode, payoutCode;
    for (const event of sequence) {
      if (event === 'V') {
        assert.equal(await b('cancel', BigInt(i + 1)), 0);
        --boOrders;
        ++revision;
      } else if (event === 'O') {
        // Only the harness sees the reply. Never resubmit the order.
        orderCode = await a('order', btc.asset, order, 0, btc.unit, price, 0, 0n);
        assert.equal(orderCode, boOrders === 128n ? 7 : locked ? 6 : 0);
        if (!orderCode) {
          held = hold;
          free = 0n;
          ++revision;
        }
      } else {
        payoutCode = await reserve(payout);
        assert.equal(payoutCode, held ? 6 : 0);
        if (!payoutCode) {
          locked = hold;
          free = 0n;
          ++revision;
        } else assert.equal((await tx(payout)).status, 0);
      }
      assert.equal(await audit(boOrders, free, held, locked), revision);
    }
    assert.equal(held + locked, hold);
    assert.deepEqual(await usd.blocks(), tip);
    assert.deepEqual(await b('order_status', [order]), [null]);
    assert.equal((await b('transfer_status', payout)).status, 0);
    const ticket = await lookup();
    assert.deepEqual(await lookup(), ticket);
    let key = payout;
    if (held) {
      const {id, key: original, status, held: remaining} = ticket[0].some.order;
      assert.deepEqual([original, status, remaining], [order, 1, hold]);
      assert.ok(id > 128n);
      // A separate cancellation and a new authorization are required.
      assert.equal(await a('cancel', order), 0);
      assert.equal((await lookup())[0].some.order.status, 3);
      assert.equal(await audit(boOrders, hold, 0n, 0n), ++revision);
      key = base + 3n;
      assert.equal(await reserve(key), 0);
      ++revision;
    } else assert.deepEqual(ticket, [null]);
    assert.equal(await audit(boOrders, 0n, 0n, hold), revision);
    const before = await tx(key);
    assert.deepEqual([before.status, before.amount, before.fee], [1, net, usd.fee]);
    assert.equal(await a('execute_transfer', key), 0);
    let paid = await tx(key);
    for (let tick = 0; tick < 50 && paid.status !== 4; ++tick) {
      await pic.tick(2);
      paid = await tx(key);
    }
    assert.deepEqual({...paid}, {...before, status: 4, attempts: 1, block: BigInt(tip.length)});
    await checkReceipt(usd, paid.block, {from: canisterId, to: alice, amount: net, key, created: before.created});
    await audit(boOrders, 0n, 0n, 0n);
    assert.equal(await a('execute_transfer', key), 0);
    assert.deepEqual(await tx(key), paid);
    assert.equal((await usd.blocks()).length, tip.length + 1);
    const aliceFees = 2n * BigInt(i + 1) * usd.fee;
    assert.equal(await usd.balance(alice), usd.initial - aliceFees);
    assert.equal(await usd.actor.icrc1_total_supply(), 2n * usd.initial - aliceFees - usd.fee);
    observations.push([sequence, orderCode, payoutCode]);
  }
  assert.deepEqual(observations, [['OPV',7,0],['OVP',7,0],['POV',7,0],['PVO',6,0],['VOP',0,6],['VPO',6,0]]);
  assert.deepEqual(await otherLedgers(), others);
  console.log(JSON.stringify({observations, withdrawals: 6, net: String(6n * net), finalAlice: '0',
    makerHeld: String(127n * hold), ledgerBlocks: (await usd.blocks()).length}));
}
