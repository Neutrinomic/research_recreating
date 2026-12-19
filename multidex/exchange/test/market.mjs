// Fresh local canister, pinned ICRC fixtures and the generated Wire client.
// cdk-rsx test --artifact artifacts/dev/exchange.manifest.json \
//   --scenario test/market.mjs --output "$(mktemp -d)/market.json"
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, installLedgers, nowNs} from './ledgers.mjs';

export function args() { return [null]; }

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const guest = Principal.anonymous();
  const [usd, btc, eth] = await installLedgers(ctx);
  const price = 100_000_000n;
  const buy = 0, sell = 1, limit = 0, fok = 2;
  const fund = async (who, ledger, amount) => {
    const key = 900n + BigInt(ledger.asset);
    const expires = await nowNs(pic) + 600_000_000_000n;
    assert.equal(await admin('configure', ledger.asset, ledger.canisterId.toUint8Array()), 0);
    assert.equal(await as(who, 'prepare_pull', ledger.asset, amount, key, expires), 0);
    await ledger.approve(who, amount, key, expires);
    assert.equal(await as(who, 'execute_transfer', key), 0);
    for (let n = 0; n < 50; n++) {
      const transfer = await as(who, 'transfer_status', key);
      if (transfer.status === 4) {
        assert.equal(transfer.amount, amount);
        return;
      }
      assert.equal(transfer.status, 2);
      await pic.tick(2);
    }
    assert.fail('Funding timed out for ' + ledger.symbol);
  };
  await fund(alice, usd, 250n * usd.unit);
  await fund(bo, btc, 1_000_000n);
  await fund(bo, eth, eth.unit / 1000n);

  const tape = (asset, after = 0n, through = 0n, rows = 100, seconds = 60) =>
    as(guest, 'market_data', asset, after, through, rows, seconds);
  const ids = result => result.trades.map(t => t.id);
  const order = async (key, ledger, side, quantity, p) => {
    const who = side === sell ? bo : alice;
    assert.equal(await as(who, 'order', ledger.asset, key, side, quantity, p * price,
      side === sell ? limit : fok, 0n), 0);
  };
  const chainLengths = () => Promise.all([usd, btc, eth].map(async l => (await l.blocks()).length));
  const before = await chainLengths();
  await order(1n, btc, sell, 3_102n, 101n);
  await order(2n, btc, sell, 4_103n, 101n);
  await order(3n, btc, sell, 2_001n, 100n);
  await order(4n, btc, buy, 9_207n, 101n); // One satoshi too large for FOK.
  const empty = await tape(btc.asset);
  assert.deepEqual([empty.trades, empty.candles, empty.last, empty.high_water], [[], [], 0n, 0n]);

  await order(5n, btc, buy, 9_206n, 101n);
  await order(5n, btc, buy, 9_206n, 101n); // Receipt retry cannot duplicate a print.
  const first = await tape(btc.asset, 0n, 0n, 2);
  assert.deepEqual([first.code, first.high_water, first.next_after, first.has_more, ids(first)],
    [0, 3n, 2n, true, [1n, 2n]]);
  assert.deepEqual(first.trades.map(t => t.amount), [2_001n, 3_102n]);
  assert.equal(first.trades[0].at_ns, first.trades[1].at_ns);
  assert.equal(first.volume_24h, 2_001n + 3_133n + 4_144n);
  assert.equal(first.candles.length, 1);
  const [bar] = first.candles;
  assert.deepEqual([bar.start_ns, bar.open, bar.high, bar.low, bar.close, bar.volume],
    [first.trades[0].at_ns / 60_000_000_000n * 60_000_000_000n,
      100n * price, 101n * price, 100n * price, 101n * price, 9_206n]);
  for (const trade of first.trades) {
    assert.deepEqual(Object.keys(trade).sort(), ['amount', 'at_ns', 'id', 'price']);
  }
  const own = await as(alice, 'market_data', btc.asset, 0n, 0n, 2, 60);
  assert.deepEqual(own.trades, first.trades);
  assert.deepEqual(own.candles, first.candles);
  const anonymousBook = await as(guest, 'book', btc.asset);
  assert.deepEqual([anonymousBook.fills, anonymousBook.orders], [[], []]);

  await order(6n, eth, sell, eth.unit / 1000n, 100n);
  await order(7n, eth, buy, eth.unit / 1000n, 100n);
  const other = await tape(eth.asset);
  assert.deepEqual(ids(other), [4n]);
  assert.equal(other.candles[0].volume, eth.unit / 1000n);
  assert.equal(other.volume_24h, 100_000n);
  await pic.advanceTime(125_000);
  await pic.tick();
  await order(8n, btc, sell, 1_000n, 99n);
  await order(9n, btc, buy, 1_000n, 99n);
  const tail = await tape(btc.asset, first.next_after, first.high_water, 2);
  assert.deepEqual([tail.code, tail.high_water, tail.next_after, tail.has_more, ids(tail)],
    [0, 3n, 3n, false, [3n]]);
  assert.deepEqual(tail.candles, first.candles);
  assert.equal(tail.trades[0].amount, 4_103n);
  assert.equal(tail.trades[0].at_ns, first.trades[0].at_ns);
  const latest = await tape(btc.asset, tail.next_after);
  assert.deepEqual([ids(latest), latest.candles.length, latest.candles[1].volume, latest.last],
    [[5n], 2, 1_000n, 99n * price]);
  assert.equal((await tape(btc.asset, other.high_water)).code, 2);
  assert.equal((await tape(0)).code, 2);
  assert.equal((await tape(btc.asset, 0n, 0n, 101)).code, 5);
  assert.equal((await tape(btc.asset, 0n, 0n, 10, 59)).code, 5);
  assert.deepEqual(await chainLengths(), before, 'reads and local fills made no ledger transfers');
  const result = {btcFills: 4, ethFills: 1, btcCandles: 2, equalTimeSlices: 3};
  console.log(JSON.stringify(result));
  return result;
}
