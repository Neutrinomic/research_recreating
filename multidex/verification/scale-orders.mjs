// T-01 and D-07 on every installed book. The continuous book uses an explicit
// limit. Oracle staging and a mark-relative collar belong to the play venue.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, LIMIT = 0, IOC = 1;
const OPEN = 1, FILLED = 2, CANCELLED = 3, EXPIRED = 4;
const E8 = 100_000_000n, PAR = 100n * E8, SECOND = 1_000_000_000n;
const ceil = (n, d) => (n + d - 1n) / d;
const ticket = (book, key) => book.orders.find(o => o.key === key);
const outcome = o => [o.status, o.filled, o.remaining, o.held, o.gross, o.fee];

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const call = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const peers = await installLedgers(ctx), [usd, ...bases] = peers;
  const owners = [alice, bo];
  assert.deepEqual(peers.map(p => [p.symbol, p.decimals]),
    [['ckUSDC',6], ['ckBTC',8], ['ckETH',18], ['ICP',8], ['ckSOL',9]]);
  const claims = owners.map(() => peers.map(() => 0n));
  const outside = owners.map(() => peers.map(p => p.initial));
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  let fills = 0, vault = 0n, treasury = 0n, partials = 0, payouts = 0, expiries = 0;
  async function balances(owner, heldAsset = -1, held = 0n) {
    const wallet = await call(owners[owner], 'wallet');
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      claims[owner].map((total, k) => k === heldAsset ? [total - held, held, 0n] : [total, 0n, 0n]));
  }
  async function audit(p) {
    const k = p.asset, fees = k === 0 ? vault + treasury : 0n;
    const total = claims[0][k] + claims[1][k] + fees;
    const a = await admin('reserves', k);
    assert.deepEqual([a.valid, a.exact, a.actual, a.liabilities, a.fees, a.locked, a.unresolved],
      [true, true, total, total, fees, 0n, 0]);
    assert.equal(await p.reserve(), total);
    for (const [i, who] of owners.entries()) assert.equal(await p.balance(who), outside[i][k]);
    assert.equal(await p.actor.icrc1_total_supply(), total + outside[0][k] + outside[1][k]);
  }
  for (const p of peers) {
    const k = p.asset, i = k === 0 ? 0 : 1, who = owners[i];
    const amount = (i === 0 ? 1_000n : 2n) * p.unit, key = 501n + BigInt(k);
    assert.equal(await admin('configure', k, p.canisterId.toUint8Array()), 0);
    const block = await p.push(who, amount, key);
    await checkReceipt(p, block, {from: who, to: canisterId, amount, key, pull: false});
    assert.equal(await call(who, 'claim_push', k, amount, key, block), 0);
    outside[i][k] -= amount + p.fee;
    claims[i][k] += amount;
    await audit(p);
  }
  const funded = await histories();
  for (const p of bases) {
    const {asset, unit} = p, first = 100n * BigInt(asset);
    const books = () => Promise.all(owners.map(who => call(who, 'book', asset)));
    const submit = (who, key, side, n, price, kind = LIMIT, until = 0n, code = 0) =>
      call(who, 'order', asset, key, side, n, price, kind, until).then(r => assert.equal(r, code));
    const expected = [[], []];
    async function record(takerKey, side, slices) {
      const [taker, maker] = await books();
      const at = ticket(taker, takerKey).created_ns;
      let total = 0n, paid = 0n, filled = 0n;
      for (const [key, n, price] of slices) {
        const gross = n * price * usd.unit / (unit * E8);
        const m = gross / 2000n, t = gross / 1000n, id = BigInt(++fills);
        const q = await call(alice, 'spot_quote', asset, side, n, price);
        const v = (m + t) / 2n;
        assert.deepEqual([q.code, q.gross, q.maker_fee, q.taker_fee, q.vault, q.treasury],
          [0, gross, m, t, v, m + t - v]);
        vault += v;
        treasury += m + t - v;
        const sign = side === BUY ? 1n : -1n;
        claims[0][asset] += sign * n;
        claims[1][asset] -= sign * n;
        claims[0][0] -= sign * gross + t;
        claims[1][0] += sign * gross - m;
        total += gross;
        paid += t;
        filled += n;
        assert.deepEqual(outcome(ticket(maker, key)), [FILLED, n, 0n, 0n, gross, m]);
        expected[0].push([id, takerKey, side, false, n, price, gross, t, at]);
        expected[1].push([id, key, 1 - side, true, n, price, gross, m, at]);
      }
      assert.deepEqual([taker, maker].map(b => b.fills.map(f =>
        [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee, f.at_ns])), expected);
      return {taker, maker, total, paid, filled};
    }

    // At 100 the maker earns 99.95. The buyer's unfilled unit remains
    // funded at 101 plus its maximum fee until the exact five-second cutoff.
    const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
    await pic.setTime(start);
    await submit(bo, first, SELL, unit, PAR);
    const anchor = ticket((await books())[1], first).created_ns;
    const cutoff = anchor + 6n * SECOND, cap = 101n * E8;
    await pic.setTime(start + 1000);
    assert.equal((await call(alice, 'spot_quote', asset, BUY, 2n * unit, cap)).held, 202_202_000n);
    await submit(alice, first + 1n, BUY, 2n * unit, cap, LIMIT, cutoff);
    const {taker, maker} = await record(first + 1n, BUY, [[first, unit, PAR]]);
    const bid = ticket(taker, first + 1n);
    assert.equal(bid.created_ns, cutoff - 5n * SECOND);
    assert.deepEqual(outcome(bid), [OPEN, unit, unit, 101_101_000n, 100_000_000n, 100_000n]);
    assert.equal(ticket(maker, first).fee, 50_000n);
    await balances(0, 0, 101_101_000n);
    await balances(1);
    await audit(usd);
    await pic.setTime(start + 6000);
    await submit(bo, first + 2n, SELL, unit, cap, IOC);
    const [buyer, seller] = await books();
    const dry = ticket(seller, first + 2n);
    assert.equal(dry.created_ns, cutoff);
    assert.deepEqual(outcome(dry), [CANCELLED, 0n, unit, 0n, 0n, 0n]);
    assert.deepEqual(outcome(ticket(buyer, bid.key)), [EXPIRED, unit, unit, 0n, bid.gross, bid.fee]);
    await balances(0);
    await balances(1);
    ++expiries;

    // Post the worst price first, then the exact boundary, then two better
    // offers at one price. A one-tick difference decides eligibility even
    // where conversion to quote atoms would make adjacent prices equal.
    for (const side of [SELL, BUY]) {
      const key = first + (side === BUY ? 20n : 10n), sign = side === BUY ? 1n : -1n;
      const outsidePrice = PAR + sign, tail = unit / 5n, request = unit / 2n;
      // The first slice crosses an odd combined-fee boundary. Check the
      // projected treasury's extra atom separately from the audited total.
      // Buy back one more base atom than was sold, including at 18 decimals.
      const last = unit / 5n + (side === BUY ? 4n : 3n);
      const slices = [[key + 2n, 10_001n * unit / 100_000n + 1n, PAR - sign],
        [key + 3n, unit / 8n + 2n, PAR - sign], [key + 1n, last, PAR]];
      for (const [id, n, price] of [[key, tail, outsidePrice], slices[2], slices[0], slices[1]])
        await submit(bo, id, 1 - side, n, price);
      const take = key + 4n;
      await submit(alice, take, side, request, PAR, IOC, cutoff, 12);
      assert.equal(ticket((await books())[0], take), undefined);
      await submit(alice, take, side, request, PAR, IOC);
      const r = await record(take, side, slices);
      assert.ok(r.filled < request);
      assert.deepEqual(outcome(ticket(r.taker, take)),
        [CANCELLED, r.filled, request - r.filled, 0n, r.total, r.paid]);
      const cost = ceil(tail * outsidePrice * usd.unit, unit * E8);
      const held = side === BUY ? tail : cost + ceil(cost, 1000n);
      assert.deepEqual(outcome(ticket(r.maker, key)), [OPEN, 0n, tail, held, 0n, 0n]);
      const depth = [[outsidePrice, tail]];
      assert.deepEqual([r.taker.bids, r.taker.asks].map(rows => rows.map(a => [a.price, a.amount])),
        side === BUY ? [[], depth] : [depth, []]);
      await submit(alice, take, side, request, PAR, IOC);
      await submit(alice, take, side, request, outsidePrice, IOC, 0n, 10);
      await balances(0);
      await balances(1, side === BUY ? asset : 0, held);
      assert.equal(await call(bo, 'cancel', key), 0);
      await balances(1);
      ++partials;
    }
    for (const [i, b] of (await books()).entries()) {
      assert.deepEqual([b.bids, b.asks, b.fills.length], [[], [], expected[i].length]);
    }
    assert.deepEqual(claims.map(a => a[asset]), [unit + 1n, unit - 1n]);
    await audit(p);
    await audit(usd);
  }
  assert.deepEqual(await histories(), funded, 'internal trades changed a ledger');

  // Withdraw every customer's claim, including the 18-decimal proceeds.
  // Only protocol fees should remain, with one ICRC-3 block per payment.
  for (const p of peers) {
    const k = p.asset, key = 801n + BigInt(k);
    for (const [i, who] of owners.entries()) {
      const gross = claims[i][k], amount = gross - p.fee;
      assert.ok(amount > 0n);
      const until = await nowNs(pic) + 600n * SECOND;
      assert.equal(await call(who, 'prepare_withdraw', k, amount, key, until), 0);
      assert.equal((await call(who, 'wallet')).assets[k].locked, gross);
      assert.equal(await call(who, 'execute_transfer', key), 0);
      let row = await call(who, 'transfer_status', key);
      for (let n = 0; n < 50 && row.status === 2; ++n) {
        await pic.tick(2);
        row = await call(who, 'transfer_status', key);
      }
      assert.deepEqual([row.status, row.attempts, row.block], [4, 1, BigInt(funded[k].length + i)]);
      await checkReceipt(p, row.block, {from:canisterId, to:who, amount, key, created:row.created});
      assert.equal(await call(who, 'execute_transfer', key), 0);
      outside[i][k] += amount;
      claims[i][k] = 0n;
      await balances(i);
      ++payouts;
    }
    await audit(p);
    assert.equal((await p.blocks()).length, funded[k].length + 2);
  }
  assert.ok(treasury > vault);
  const result = {markets:bases.map(p => p.symbol), fills, partials, expiries, payouts,
    quoteFees:String(vault + treasury), projectedVault:String(vault), projectedTreasury:String(treasury),
    remainingClaims:0, ledgerWritesDuringTrading:0};
  console.log(JSON.stringify(result));
  return result;
}
