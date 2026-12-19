// Fresh PocketIC fixture for a maximal single sweep. No external ledgers.
// From exchange/, use cdk-rsx test --artifact artifacts/dev/exchange.manifest.json
//   --scenario test/spot.mjs --output "$(mktemp -d)/full-book.json".
import assert from 'node:assert/strict';
import {alice, bo, cy, installLedgers, nowNs} from './ledgers.mjs';

export function args() { return [null]; }

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const peers = await installLedgers(ctx);
  const [usd, btc] = peers;
  const book = who => as(who, 'book', btc.asset);
  const balance = async (who, ledger) => (await as(who, 'wallet')).assets[ledger.asset];
  const check = async (who, ledger, free, held) => {
    const row = await balance(who, ledger);
    assert.deepEqual([row.free, row.held, row.locked], [free, held, 0n]);
  };
  const fundingKey = 901n;
  const fund = async (who, ledger, amount) => {
    const expires = await nowNs(pic) + 600_000_000_000n;
    assert.equal(await admin('configure', ledger.asset, ledger.canisterId.toUint8Array()), 0);
    assert.equal(await as(who, 'prepare_pull', ledger.asset, amount, fundingKey, expires), 0);
    await ledger.approve(who, amount, fundingKey, expires);
    assert.equal(await as(who, 'execute_transfer', fundingKey), 0);
    for (let n = 0; n < 50; n++) {
      const t = await as(who, 'transfer_status', fundingKey);
      if (t.status === 4) {
        assert.equal(t.amount, amount);
        return check(who, ledger, amount, 0n);
      }
      assert.equal(t.status, 2);
      await pic.tick(2);
    }
    assert.fail('Timed out while funding ' + ledger.symbol);
  };

  // At this price 1 ckBTC atom costs 1 ckUSDC atom. Each 1,001-atom
  // fill incurs an odd single-atom taker fee and zero maker fee.
  const lots = 127n, quantity = 1_001n, price = 100n * 100_000_000n;
  const amount = lots * quantity;
  const reserve = amount + (amount + 999n) / 1_000n;
  await fund(alice, usd, reserve);
  await fund(bo, btc, amount);
  const ledgerLengths = async () => Promise.all([usd, btc].map(async l => (await l.blocks()).length));
  const before = await ledgerLengths();
  for (let key = 1n; key <= lots; key++) {
    assert.equal(await as(bo, 'order', btc.asset, key, 1, quantity, price, 0, 0n), 0);
  }
  const visible = await book(cy);
  assert.deepEqual(visible.asks.map(level => [level.price, level.amount]), [[price, amount]]);
  assert.deepEqual([visible.orders.length, visible.fills.length, visible.bids.length], [0, 0, 0]);
  await check(bo, btc, 0n, amount);

  // The buyer uses the last slot of this packed book. A lost reply must
  // not trigger a second settlement, even after these slots are reused.
  const take = ['order', btc.asset, 1n, 0, amount, price, 2, 0n];
  assert.equal(await as(alice, ...take), 0);
  assert.equal(await as(alice, ...take), 0);
  const buyer = await book(alice), seller = await book(bo);
  assert.deepEqual([buyer.asks, buyer.bids], [[], []]);
  assert.deepEqual([buyer.orders.length, seller.orders.length, buyer.fills.length, seller.fills.length],
    [1, Number(lots), Number(lots), Number(lots)]);
  const [ticket] = buyer.orders;
  assert.deepEqual([ticket.status, ticket.filled, ticket.remaining, ticket.held, ticket.gross, ticket.fee],
    [2, amount, 0n, 0n, amount, lots]);
  for (let i = 0; i < Number(lots); i++) {
    const a = buyer.fills[i], b = seller.fills[i];
    assert.deepEqual([a.id, b.id, b.key, a.fee, b.fee, a.amount, b.price],
      [BigInt(i + 1), BigInt(i + 1), BigInt(i + 1), 1n, 0n, quantity, price]);
    assert.deepEqual([a.maker, b.maker, seller.orders[i].held], [false, true, 0n]);
  }
  await check(alice, usd, 1n, 0n);
  await check(alice, btc, amount, 0n);
  await check(bo, usd, amount, 0n);
  await check(bo, btc, 0n, 0n);
  assert.deepEqual(await ledgerLengths(), before, 'matching should have no ledger effects');
  for (const [ledger, expected, fees] of [[usd, reserve, lots], [btc, amount, 0n]]) {
    const audit = await admin('reserves', ledger.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees],
      [true, true, expected, expected, fees]);
    assert.equal(await ledger.reserve(), expected);
  }
  // All 128 tickets are terminal. Reuse the slots for 128 genuinely resting
  // asks, splitting the last lot to stay within the original funded amount.
  const asks = Array.from({length: 128}, (_, i) => ({
    key: 2n + BigInt(i), asset: btc.asset, side: 1, price,
    amount: i < 126 ? quantity : i === 126 ? 500n : 501n,
    post_only: true, deadline_ns: 0n,
  }));
  for (let i = 0; i < asks.length; i += 32) {
    assert.deepEqual([...await as(alice, 'maker_batch', asks.slice(i, i + 32))], Array(32).fill(0));
  }
  const packed = await book(alice);
  assert.deepEqual(packed.orders.map(t => [t.id, t.key, t.status, t.held]),
    asks.map((a, i) => [129n + BigInt(i), a.key, 1, a.amount]));
  await check(alice, btc, 0n, amount);
  assert.equal(await as(alice, ...take), 0);
  assert.equal(await as(alice, 'order', btc.asset, 1n, 0, amount - 1n, price, 2, 0n), 10);
  const prior = await as(alice, 'order_status', [1n, 2n, 1n]);
  assert.deepEqual(prior.map(row => row.some.order), [ticket, packed.orders[0], ticket]);
  assert.deepEqual((await as(bo, 'order_status', [1n]))[0].some.order, seller.orders[0]);
  assert.deepEqual(await as(cy, 'order_status', [1n, 2n]), [null, null]);
  const cross = key => as(bo, 'order', btc.asset, key, 0, quantity, price, 2, 0n);
  assert.equal(await cross(200n), 7);
  assert.deepEqual(await as(bo, 'order_status', [200n]), [null]);
  assert.deepEqual((await book(alice)).orders, packed.orders);
  await check(bo, usd, amount, 0n);

  // Cancelling just one maker makes room for the original refused key.
  // Repacking between exact fills must preserve FIFO and the global fill IDs.
  assert.equal(await as(alice, 'cancel', 2n), 0);
  for (const key of [200n, 201n]) {
    assert.equal(await cross(key), 0);
    assert.equal(await cross(key), 0);
  }
  const history = async who => (await as(who, 'my_fills', 0n, 200)).map(r => r.fill);
  const [aHistory, bHistory] = await Promise.all([history(alice), history(bo)]);
  assert.deepEqual(aHistory.slice(0, 127), buyer.fills);
  assert.deepEqual(bHistory.slice(0, 127), seller.fills);
  assert.deepEqual(aHistory.slice(127).map(f => [f.id, f.key, f.fee, f.maker]),
    [[128n, 3n, 0n, true], [129n, 4n, 0n, true]]);
  assert.deepEqual(bHistory.slice(127).map(f => [f.id, f.key, f.fee, f.maker]),
    [[128n, 200n, 1n, false], [129n, 201n, 1n, false]]);
  assert.equal(await as(alice, 'cancel', 2n), 0);
  assert.deepEqual({...await as(alice, 'cancel_orders', btc.asset, 128n)}, {code: 0, count: 0});
  assert.deepEqual({...await as(alice, 'cancel_orders', btc.asset, 256n)}, {code: 0, count: 125});
  assert.equal((await as(alice, 'maker_state')).through, 258n);
  await check(alice, usd, 1n + 2n * quantity, 0n);
  await check(alice, btc, amount - 2n * quantity, 0n);
  await check(bo, usd, amount - 2n * (quantity + 1n), 0n);
  await check(bo, btc, 2n * quantity, 0n);
  assert.deepEqual(await ledgerLengths(), before, 'rollover cannot pay or deposit');
  for (const [ledger, expected, fees] of [[usd, reserve, lots + 2n], [btc, amount, 0n]]) {
    const audit = await admin('reserves', ledger.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees],
      [true, true, expected, expected, fees]);
  }
  const result = {orders: 258, fills: 129, quoteFeeAtoms: 129, releasedAtoms: 1, fullResting: 128};
  console.log(JSON.stringify(result));
  return result;
}
