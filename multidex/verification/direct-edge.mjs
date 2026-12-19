// Installed D-21 boundary cases. One real ICRC deposit per owner and asset
// funds both trades. Only the local exchange may change during the walk.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, SECOND = 1_000_000_000n;

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  assert.equal(new Set([alice, bo, sender].map(p => p.toText())).size, 3);
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const [usd, btc] = await installLedgers(ctx), peers = [usd, btc];
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  for (const p of peers) {
    assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
    for (const from of [alice, bo]) {
      const key = 900n + BigInt(p.asset), amount = 10_000n;
      const block = await p.push(from, amount, key);
      await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
      assert.equal(await as(from, 'claim_push', p.asset, amount, key, block), 0);
    }
  }
  const before = await histories();
  const balance = async who => (await as(who, 'wallet')).assets.slice(0, 2)
    .map(a => [a.free, a.held, a.locked]);
  const order = async (who, key) => (await as(who, 'order_status', [key]))[0].some.order;
  const control = async () => {
    const {now_ns, ...state} = await as(alice, 'maker_state');
    return state;
  };
  const revision = async () => (await as(alice, 'account_snapshot')).revision;
  const arm = (generation, some) => as(alice, 'cancel_after', generation, {some});
  const post = (who, key, side, n, price) =>
    as(who, 'order', btc.asset, key, side, n, price * btc.unit, 0, 0n);
  const swap = (who, key, [side, exact, ...rest]) =>
    as(who, 'direct_swap', btc.asset, side, exact, key, ...rest);
  const quote = (who, terms) => as(who, 'direct_quote', btc.asset, ...terms);
  const receipt = (who, key) => as(who, 'direct_status', key);
  const start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
  const at = ms => pic.setTime(start + ms);
  const deadline = BigInt(start) * 1_000_000n + 60n * SECOND;

  // Prices are in quote atoms per hundred base atoms. The first maker
  // consumes all 1,251 atoms, so the buyer's own next ask is never reached.
  assert.equal(await post(bo, 1n, SELL, 2501n, 50n), 0);
  assert.equal(await post(alice, 1n, SELL, 3000n, 51n), 0);
  const own = await order(alice, 1n);
  await at(0);
  assert.equal(await arm(0n, 20), 0);
  const armed = await control();
  const buy = [BUY, false, 1251n, 51n * btc.unit, 2501n, deadline];
  await at(2000);
  const preview = await quote(alice, buy);
  assert.deepEqual([preview.status, preview.base, preview.remaining], [2, 2501n, 0n]);
  assert.deepEqual(await control(), armed);
  assert.equal(await swap(alice, 2n, buy), 0);
  const paid = await receipt(alice, 2n);
  assert.deepEqual([paid.status, paid.base, paid.gross, paid.fee, paid.spent, paid.remaining,
    paid.first_fill, paid.last_fill], [2, 2501n, 1250n, 1n, 1251n, 0n, 1n, 1n]);
  assert.deepEqual(await order(alice, 1n), own);
  assert.deepEqual(await balance(alice), [[8749n, 0n, 0n], [9501n, 3000n, 0n]]);
  const extended = await control();
  assert.equal(extended.cutoff_ns, paid.created_ns + 20n * SECOND);
  assert.equal(extended.cutoff_ns, armed.cutoff_ns + 2n * SECOND);
  assert.equal(extended.generation, 1n);

  // An explicit interval edit can move the next alarm earlier. Neither a
  // fresh refusal nor a retry of the previous swap can postpone it.
  await at(3000);
  assert.equal(await arm(1n, 5), 0);
  const shortened = await control();
  const cutoff = paid.created_ns + 6n * SECOND;
  assert.deepEqual(shortened, {...extended, seconds: 5, cutoff_ns: cutoff, generation: 2n});
  const edited = await revision();
  await at(4000);
  assert.equal(await swap(alice, 2n, buy), 0);
  assert.deepEqual(await receipt(alice, 2n), paid);
  assert.equal(await swap(alice, 3n, [BUY, false, 8750n, 51n * btc.unit, 1n, deadline]), 6);
  assert.equal((await receipt(alice, 3n)).code, 8);
  assert.equal(await revision(), edited);
  assert.deepEqual(await control(), shortened);

  // Bo's bid must survive Alice's cutoff. The quote is still executable
  // just before it, but a fresh direct buy at equality sees no live ask.
  assert.equal(await post(bo, 2n, BUY, 2501n, 50n), 0);
  const bid = await order(bo, 2n);
  assert.deepEqual([bid.status, bid.held], [1, 1253n]);
  const take = [BUY, false, 1600n, 51n * btc.unit, 3000n, deadline];
  await at(7999);
  await pic.tick(3);
  const live = await quote(bo, take);
  assert.ok(live.created_ns < cutoff);
  assert.deepEqual([live.status, live.base], [2, 3000n]);
  const liveRevision = await revision();
  await at(8000);
  assert.equal(await swap(bo, 3n, take), 0);
  const miss = await receipt(bo, 3n), fired = await control();
  assert.deepEqual([miss.created_ns, miss.status, miss.reason, miss.spent], [cutoff, 5, 1, 0n]);
  assert.deepEqual([fired.fired_ns, fired.cutoff_ns, fired.seconds, fired.generation], [cutoff, 0n, 0, 3n]);
  assert.equal(await revision(), liveRevision + 2n, 'one expiry and one killed swap');
  const expired = await order(alice, 1n);
  assert.deepEqual([expired.status, expired.held, expired.filled], [4, 0n, 0n]);
  assert.deepEqual(await balance(alice), [[8749n, 0n, 0n], [12501n, 0n, 0n]]);
  assert.deepEqual(await order(bo, 2n), bid);
  assert.deepEqual(await balance(bo), [[9997n, 1253n, 0n], [7499n, 0n, 0n]]);

  // One base atom at price 50 has zero gross. Cancelling that tail must
  // release all three quote atoms left after the 1,250-atom maker debit.
  await at(9000);
  const sale = [SELL, true, 2500n, 50n * btc.unit, 1249n, deadline];
  assert.equal(await swap(alice, 4n, sale), 0);
  const sold = await receipt(alice, 4n), tail = await order(bo, 2n);
  assert.deepEqual([sold.status, sold.base, sold.gross, sold.fee, sold.received,
    sold.first_fill, sold.last_fill], [2, 2500n, 1250n, 1n, 1249n, 2n, 2n]);
  assert.deepEqual([tail.status, tail.remaining, tail.filled, tail.held, tail.gross, tail.fee],
    [3, 1n, 2500n, 0n, 1250n, 0n]);
  assert.deepEqual(await balance(alice), [[9998n, 0n, 0n], [10001n, 0n, 0n]]);
  assert.deepEqual(await balance(bo), [[10000n, 0n, 0n], [9999n, 0n, 0n]]);
  const book = await as(bo, 'book', btc.asset);
  assert.deepEqual([book.asks, book.bids, book.fills.map(f => f.id)], [[], [], [1n, 2n]]);
  assert.deepEqual(await control(), {...fired, through: fired.through + 1n});

  // Repeat the interval edit without a subsequent ingress sweep. Only the
  // Reactor alarm can commit this refund while both traders are idle.
  await at(10000);
  assert.equal(await post(alice, 5n, SELL, 3000n, 51n), 0);
  await at(11000);
  assert.equal(await arm(3n, 20), 0);
  await pic.tick(4);
  await at(12000);
  assert.equal(await arm(4n, 5), 0);
  const idle = await control(), pending = await revision();
  assert.equal(idle.cutoff_ns, cutoff + 9n * SECOND);
  await pic.tick(4);
  await at(16999);
  await pic.tick(4);
  assert.deepEqual(await control(), idle);
  assert.equal((await order(alice, 5n)).held, 3000n);
  assert.equal(await revision(), pending);
  await at(17000);
  await pic.tick(8);
  const released = await control();
  assert.ok(released.fired_ns >= idle.cutoff_ns && released.fired_ns < idle.cutoff_ns + SECOND);
  assert.deepEqual([released.generation, released.cutoff_ns, released.seconds], [6n, 0n, 0]);
  assert.equal((await order(alice, 5n)).held, 0n);
  assert.deepEqual(await balance(alice), [[9998n, 0n, 0n], [10001n, 0n, 0n]]);
  const settled = await revision();
  assert.equal(settled, pending + 1n);
  await at(32000);
  await pic.tick(5);
  assert.equal(await revision(), settled, 'superseded alarms cannot release twice');
  assert.deepEqual(await control(), released);
  for (const p of peers) {
    const audit = await admin('reserves', p.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees],
      [true, true, 20000n, 20000n, p === usd ? 2n : 0n]);
  }
  assert.deepEqual(await histories(), before);
  const result = {spent: Number(paid.spent), ownAskPreserved: true, editedSeconds: shortened.seconds,
    firedAtCutoff: fired.fired_ns === cutoff, cancelledTail: Number(tail.remaining),
    released: Number(bid.held - tail.gross - tail.fee), fills: book.fills.length, unchangedLedgers: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
