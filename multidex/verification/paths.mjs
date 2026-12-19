// From exchange/, set POCKET_IC_BIN as in check.sh. This test runs the
// released exchange and five pinned DFINITY ledger images in PocketIC.
// The CLI resolves @dfinity/pic next to the scenario. Copy the file intact
// so the report hashes this test directly, and reuse the pinned dependencies.
// out=$(mktemp -d "$PWD/target/paths.XXXXXXXX")
// mkdir "$out/verification" "$out/exchange"
// cp ../verification/paths.mjs "$out/verification/"
// ln -s "$PWD/test" "$out/exchange/test"
// ln -s "$PWD/test/node_modules" "$out/node_modules"
// cdk-rsx test --artifact artifacts/release/exchange.manifest.json \
//   --scenario "$out/verification/paths.mjs" --output "$out/paths.json"
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export function args() { return [null]; }

const CASH = 0, BUY = 0, SELL = 1, LIMIT = 0, FOK = 2, FILLED = 2;
const PRICE = 100_000_000n;
const TTL = 600_000_000_000n;
const people = [alice, bo];

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const peers = await installLedgers(ctx);
  assert.deepEqual(peers.map(p => [p.symbol, p.decimals]), [
    ['ckUSDC', 6], ['ckBTC', 8], ['ckETH', 18], ['ICP', 8], ['ckSOL', 9],
  ]);
  const deposit = peers.map(p => p.asset === CASH ? 100n * p.unit : p.unit / 2n);
  const expected = people.map(() => [...deposit]);
  const posted = [];
  const originalBlocks = [];

  // Use the same key for the two different principals to verify attribution
  // independently with each ledger's ICRC-3 transfer and spender fields.
  for (const p of peers) {
    const k = p.asset;
    assert.equal(await admin('configure', k, p.canisterId.toUint8Array()), 0);
    for (const who of people) {
      const key = 900n + BigInt(k), amount = deposit[k];
      const until = await nowNs(pic) + TTL;
      assert.equal(await as(who, 'prepare_pull', k, amount, key, until), 0);
      const approval = await p.approve(who, amount, key, until);
      assert.equal(await as(who, 'execute_transfer', key), 0);
      let t;
      for (let i = 0; i < 50; i++) {
        t = await as(who, 'transfer_status', key);
        if (t.status === 4) break;
        assert.equal(t.status, 2);
        await pic.tick(2);
      }
      assert.deepEqual([t.status,t.asset,t.amount,t.attempts,t.block], [4,k,amount,1,approval+1n]);
      await checkReceipt(p, t.block, {from:who, to:canisterId, amount, key, pull:true, created:t.created});
      assert.equal((await p.allowance(who, key)).allowance, 0n);
      posted.push({who, key, t});
    }
    assert.equal(await p.reserve(), 2n * deposit[k]);
    originalBlocks[k] = await p.blocks();
  }

  async function checkWallets(context) {
    for (const [i, who] of people.entries()) {
      const w = await as(who, 'wallet');
      assert.deepEqual(w.assets.map(a => [a.asset, a.free, a.held, a.locked]),
        expected[i].map((n, k) => [k, n, 0n, 0n]), context);
    }
  }
  await checkWallets('funded amounts');
  const deadline = await nowNs(pic) + TTL;
  const orders = [], fills = [], retries = [], routes = [];
  let protocol = 0n;

  // Separate accounting oracle. All price and fee arithmetic stays in
  // integers. Each trade has one paid counterparty and one 0.1-token lot.
  const leg = (asset, side) => {
    const id = BigInt(fills.length + 1);
    const p = peers[asset], amount = p.unit / 10n;
    // The small price improvement exercises residual quote and fee rounding.
    const price = (side === SELL ? 1001n : 999n) * PRICE / 10n
      + (side === SELL ? id * 1_003n : 0n);
    const gross = amount * price * peers[CASH].unit / (p.unit * PRICE);
    const makerFee = gross / 2_000n, takerFee = gross / 1_000n;
    const makerKey = 100n + id, takerKey = 200n + id;
    const fill = {id, asset, side, amount, price, gross, makerFee, takerFee, makerKey, takerKey};
    fills.push(fill);
    const sign = side === SELL ? 1n : -1n;
    expected[0][asset] -= sign * amount;
    expected[1][asset] += sign * amount;
    expected[0][CASH] += sign * gross - takerFee;
    expected[1][CASH] -= sign * gross + makerFee;
    protocol += makerFee + takerFee;
    return fill;
  };
  const remember = (f, maker, peer = 0n) => {
    orders.push({
      id:BigInt(orders.length + 1), maker, asset:f.asset, route_peer:peer,
      key:maker ? f.makerKey : f.takerKey, side:maker ? 1-f.side : f.side,
      kind:maker ? LIMIT : FOK, status:FILLED, amount:f.amount, price:f.price,
      filled:f.amount, remaining:0n, gross:f.gross, fee:maker ? f.makerFee : f.takerFee,
      held:0n, deadline_ns:maker ? 0n : deadline,
    });
  };

  for (const source of peers) for (const target of peers) {
    if (source.asset === target.asset) continue;
    const label = source.symbol + ' -> ' + target.symbol;
    const cashBefore = expected[0][CASH];
    const legs = [];
    if (source.asset !== CASH) legs.push(leg(source.asset, SELL));
    if (target.asset !== CASH) legs.push(leg(target.asset, BUY));
    for (const f of legs) {
      const offer = ['order', f.asset, f.makerKey, 1-f.side, f.amount, f.price, LIMIT, 0n];
      assert.equal(await as(bo, ...offer), 0, label);
      remember(f, true);
      retries.push([bo, offer]);
    }
    const [a,b] = legs;
    const take = b
      ? ['cross_swap', a.asset, b.asset, a.takerKey, b.takerKey,
        a.amount, a.price, b.amount, b.price, deadline]
      : ['order', a.asset, a.takerKey, a.side, a.amount, a.price, FOK, deadline];
    if (b) {
      assert.equal(expected[0][CASH]-cashBefore, a.gross-a.takerFee-b.gross-b.takerFee);
      assert.ok(expected[0][CASH] >= cashBefore, label + ' has no prior quote subsidy');
    }
    assert.equal(await as(alice, ...take), 0, label);
    assert.equal(await as(alice, ...take), 0, 'lost reply for ' + label);
    retries.push([alice, take]);
    remember(a, false, b?.takerKey);
    if (b) remember(b, false, a.takerKey);
    routes.push(label);
    await checkWallets(label);
  }

  assert.equal(new Set(routes).size, 20);
  assert.equal(orders.length, 64);
  assert.equal(fills.length, 32);
  async function histories() {
    const views = [];
    for (const {asset} of peers.slice(1)) {
      for (const who of [...people, cy]) {
        const {now_ns, ...book} = await as(who, 'book', asset);
        assert.deepEqual([book.bids, book.asks], [[], []]);
        const maker = who === bo;
        const wanted = who === cy ? [] : orders.filter(o => o.asset === asset && o.maker === maker);
        assert.deepEqual(book.orders.map(({created_ns, ...o}) => o),
          wanted.map(({asset, maker, ...o}) => o));
        const trades = who === cy ? [] : fills.filter(f => f.asset === asset);
        assert.deepEqual(book.fills.map(({at_ns, ...f}) => f), trades.map(f => ({
          id:f.id, key:maker ? f.makerKey : f.takerKey, side:maker ? 1-f.side : f.side,
          maker, amount:f.amount, price:f.price, gross:f.gross, fee:maker ? f.makerFee : f.takerFee,
        })));
        for (const [i,f] of book.fills.entries()) {
          assert.ok(book.orders[i].created_ns <= f.at_ns && f.at_ns < deadline);
          if (!maker) assert.equal(book.orders[i].created_ns, f.at_ns);
        }
        views.push(book);
      }
    }
    return views;
  }

  const original = await histories();
  const revision = (await admin('reserves', CASH)).revision;
  await pic.advanceTime(601_000);
  await pic.tick();
  assert.ok(await nowNs(pic) > deadline);
  for (const [who, command] of retries.reverse()) {
    assert.equal(await as(who, ...command), 0, 'post-expiry replay');
  }
  assert.deepEqual(await histories(), original);
  await checkWallets('all replays');
  for (const {who, key, t} of posted) assert.deepEqual(await as(who, 'transfer_status', key), t);

  for (const p of peers) {
    const k = p.asset;
    const fees = k === CASH ? protocol : 0n;
    const actual = await p.reserve();
    const liabilities = expected[0][k] + expected[1][k] + fees;
    assert.equal(actual, liabilities);
    assert.equal(actual, 2n * deposit[k]);
    const audit = await admin('reserves', k);
    assert.deepEqual([audit.valid, audit.exact, audit.revision, audit.actual, audit.liabilities,
      audit.locked, audit.unresolved, audit.pending_pushes, audit.fees],
      [true,true,revision,actual,liabilities,0n,0,0,fees]);
    const external = await Promise.all(people.map(who => p.balance(who)));
    assert.deepEqual(external, people.map(() => p.initial - deposit[k] - 2n*p.fee));
    assert.equal(external[0] + external[1] + actual, await p.actor.icrc1_total_supply());
    assert.deepEqual(await p.blocks(), originalBlocks[k], p.symbol + ' ledger unchanged by internal trades');
  }
  const result = {routes, deposits:posted.length, direct:8, cross:12, orders:orders.length,
    fills:fills.length, postExpiryReplays:retries.length, quoteFeeAtoms:protocol.toString()};
  console.log(JSON.stringify(result));
  return result;
}
