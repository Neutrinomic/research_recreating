// Installed local feed. Start with two funded customers and three standing
// orders on the same ICP and ckSOL markets whose reference prices will move.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, identity} from '../exchange/test/ledgers.mjs';
import {args, prepare} from './route-trap.mjs';
export {args};

const ICP = 3, SOL = 4, markets = [1, 2, ICP, SOL];
const second = 1_000_000_000n, usd = 100_000_000n;
const anonymous = Principal.anonymous();
const first = Array.from({length: 9}, (_, i) => identity(30 + i));
// Swap the anchor and slot zero, and remove the previous slot one entirely.
const next = [first[8], identity(39), ...first.slice(2, 8), first[0]];
const ids = list => list.map(p => p.toUint8Array());
const config = (epoch, list) => ['configure_prices', epoch, ids(list)];
const begin = (asset, epoch, round) => ['begin_prices', asset, epoch, round];
const price = (asset, epoch, round, slot, value) => ['report_price', asset, epoch, round, slot, value];
const finish = (asset, epoch, round) => ['finish_prices', asset, epoch, round];
const anchor = (epoch, rate) => ['report_anchor', SOL, epoch, 1n, rate, 0, 0n];

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const {peers, before} = await prepare(ctx);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const check = async (who, cmd, code = 0) =>
    assert.equal(await call(who, ...cmd), code, cmd.join(' '));
  const admin = (cmd, code) => check(sender, cmd, code);
  const advance = async ms => {
    await pic.advanceTime(ms);
    await pic.tick(5);
  };
  const mark = async asset => {
    const {now_ns, ...fields} = await call(anonymous, 'market_mark', asset);
    return fields;
  };
  const sample = (asset, epoch, round) => call(anonymous, 'price_sample', asset, epoch, round);
  const view = async (epoch, round) => [await mark(SOL), await sample(SOL, epoch, round)];
  async function unchanged(read, action) {
    const saved = await read();
    await action();
    assert.deepEqual(await read(), saved);
  }
  async function guarded(who, cmd) {
    // The controller guard can reject ingress before the method is entered.
    let response;
    try { response = await call(who, ...cmd); }
    catch (e) { assert.match(String(e), /controller required/); return; }
    assert.equal(response, 1);
  }
  async function funded() {
    for (const [i, owner] of [alice, bo].entries()) {
      const head = await call(owner, 'account_snapshot');
      const {now, ...wallet} = head.wallet.wallet;
      assert.deepEqual({...head, wallet: {...head.wallet, wallet}}, before.accounts[i]);
    }
    for (const p of peers) {
      const audit = await ctx.call(baseline, 'reserve_status', p.asset);
      assert.deepEqual(audit, before.reserves[p.asset]);
      assert.equal(await p.reserve(), audit.actual);
      assert.deepEqual(await p.blocks(), before.blocks[p.asset]);
    }
  }

  // Keep the first response unread. Recover by resubmitting the same Wire
  // request under another ingress ID, then compare the two actual replies.
  let lostReplies = 0;
  async function recover(who, [method, ...params], read) {
    const wire = baseline.wire[method];
    const submit = () => pic.client.submitCall({canisterId, sender: who,
      method: wire.methodName, payload: wire.encodeRequest(params)});
    const reply = async ticket => new Uint8Array((await pic.client.awaitCall(ticket)).body);
    const lost = await submit();
    await pic.tick(2);
    await unchanged(read, async () => {
      const retry = await submit();
      assert.notDeepEqual(retry.messageId, lost.messageId);
      const bytes = await reply(retry);
      assert.equal(wire.decodeResponse(bytes), 0);
      assert.deepEqual(await reply(lost), bytes);
    });
    ++lostReplies;
  }

  const empty = await Promise.all(markets.map(mark));
  for (const [i, m] of empty.entries()) {
    assert.deepEqual([m.code, m.asset, m.epoch, m.latest, m.active, m.publishers],
      [0, markets[i], 0n, 0n, [], []]);
  }
  async function blank(epoch, list) {
    for (const [i, asset] of markets.entries()) {
      const {publishers, ...fields} = await mark(asset);
      assert.deepEqual(publishers.map(p => [...p]), ids(list).map(p => [...p]));
      assert.deepEqual({...fields, epoch: 0n, publishers: []}, empty[i]);
      assert.equal(fields.epoch, epoch);
    }
  }
  for (const asset of [0, 5]) {
    assert.equal((await mark(asset)).code, 2);
    assert.equal((await sample(asset, 1n, 1n)).code, 2);
  }
  for (const who of [alice, anonymous, first[0]]) await guarded(who, config(1n, first));
  await admin(config(0n, first), 5);
  await admin(config(2n, first), 10);
  for (const invalid of [first.slice(1), [...first, identity(40)],
    ...[anonymous, Principal.managementCanister(), sender, canisterId, first[0]]
      .map(who => [...first.slice(0, 8), who])]) {
    await admin(config(1n, invalid), 5);
  }
  await blank(0n, []);
  await admin(config(1n, first));
  await blank(1n, first);
  for (const who of [alice, anonymous, first[0]]) await guarded(who, begin(SOL, 1n, 1n));
  for (const asset of [0, 5]) await admin(begin(asset, 1n, 1n), 2);
  await admin(begin(SOL, 1n, 2n), 10);
  for (const [epoch, id] of [[0n, 1n], [1n, 0n]]) {
    await admin(begin(SOL, epoch, id), 5);
    assert.equal((await sample(SOL, epoch, id)).code, 5);
  }
  await blank(1n, first);
  const readFirst = () => view(1n, 1n);
  await recover(sender, begin(SOL, 1n, 1n), readFirst);
  await unchanged(readFirst, async () => {
    await admin(begin(SOL, 1n, 2n), 7);
    await check(anonymous, finish(SOL, 1n, 1n), 12);
    for (const who of [sender, alice, anonymous, first[1], first[8]]) {
      await check(who, price(SOL, 1n, 1n, 0, usd), 1);
    }
    for (const who of [sender, bo, anonymous, first[0]]) await check(who, anchor(1n, 100n), 1);
    await check(first[0], price(SOL, 1n, 1n, 0, 10n ** 23n), 5);
    await check(first[8], price(SOL, 1n, 1n, 8, usd), 5);
    await check(first[0], price(SOL, 0n, 1n, 0, usd), 5);
    await check(first[8], anchor(0n, 100n), 5);
    await check(bo, finish(SOL, 0n, 1n), 5);
  });
  await check(first[8], anchor(1n, 100n));
  await unchanged(readFirst, async () => {
    await check(first[8], anchor(1n, 100n));
    await check(first[8], anchor(1n, 101n), 10);
  });
  const quorum = async (list, asset, epoch, round, value, count = 5) => {
    for (let i = 0; i < count; ++i) await check(list[i], price(asset, epoch, round, i, value));
  };
  await quorum(first, SOL, 1n, 1n, 105n * usd, 4);
  await recover(first[4], price(SOL, 1n, 1n, 4, 105n * usd), readFirst);
  const [published, sealed] = await readFirst();
  assert.deepEqual([published.published, published.accepted, published.price, published.anchor,
    published.warning_bps, sealed.reason, sealed.mask], [1n, 1n, 105n * usd, 100n * usd, 500n, 1, 31]);
  await unchanged(readFirst, async () => {
    await admin(begin(SOL, 1n, 1n));
    await check(anonymous, finish(SOL, 1n, 1n));
    await check(first[4], price(SOL, 1n, 1n, 4, 106n * usd), 10);
  });
  await advance(1050);
  await admin(begin(SOL, 1n, 2n));
  await quorum(first, SOL, 1n, 2n, 115n * usd);
  assert.equal((await mark(SOL)).pending, 115n * usd);

  // Both slots are independent in all four markets. Rotate while all eight
  // callbacks are outstanding and one market has a mark, warning and jump.
  const bases = markets.map(a => a === SOL ? 3n : 1n);
  for (let i = 0n; i < 2n; ++i) {
    await advance(1050);
    for (const [j, asset] of markets.entries()) await admin(begin(asset, 1n, bases[j] + i));
  }
  await advance(1050);
  const snapshot = () => Promise.all(markets.map(mark));
  const full = await snapshot();
  for (const [i, m] of full.entries()) {
    assert.deepEqual(m.active, [bases[i], bases[i] + 1n]);
    await admin(begin(m.asset, 1n, bases[i] + 2n), 7);
  }
  await admin(config(1n, first));
  await admin(config(1n, [...first].reverse()), 10);
  await admin(config(3n, next), 10);
  await guarded(first[8], config(2n, next));
  assert.deepEqual(await snapshot(), full);
  assert.deepEqual(await sample(SOL, 1n, 1n), sealed);
  await funded();
  await admin(config(2n, next));
  await blank(2n, next);
  await funded();
  await admin(config(1n, first), 10);
  for (const [i, asset] of markets.entries()) {
    assert.equal((await sample(asset, 1n, bases[i])).code, 10);
    assert.equal((await sample(asset, 2n, bases[i])).code, 8);
  }

  // Keep another market's published price through every ring replacement.
  await admin(begin(ICP, 2n, 1n));
  await quorum(next, ICP, 2n, 1n, 17n * usd);
  const other = await mark(ICP);
  assert.deepEqual([other.price, other.accepted], [17n * usd, 1n]);
  const row = id => sample(SOL, 2n, id);
  const expired = async id => {
    assert.equal((await row(id)).code, 8);
    await admin(begin(SOL, 2n, id), 8);
    await check(next[0], price(SOL, 2n, id, 0, usd), 8);
    await check(alice, finish(SOL, 2n, id), 8);
  };
  let rounds = 0, reusedSlots = 0;
  for (let id = 1n; id <= 121n; id += 2n) {
    await admin(begin(SOL, 2n, id));
    await advance(1050);
    await admin(begin(SOL, 2n, id + 1n));
    assert.deepEqual((await mark(SOL)).active, [id, id + 1n]);
    if (id === 1n) {
      await unchanged(() => view(2n, 1n), async () => {
        await admin(begin(SOL, 1n, 1n), 10);
        await check(next[0], price(SOL, 1n, 1n, 0, usd), 10);
        await check(next[8], anchor(1n, 100n), 10);
        await check(alice, finish(SOL, 1n, 1n), 10);
        await check(first[0], price(SOL, 2n, 1n, 0, usd), 1);
        await check(first[1], price(SOL, 2n, 1n, 1, usd), 1);
        await check(first[8], anchor(2n, 100n), 1);
      });
    }
    for (const n of [id, id + 1n]) {
      const fresh = await row(n);
      assert.deepEqual([fresh.code, fresh.asset, fresh.epoch, fresh.round, fresh.reason, fresh.mask,
        fresh.prices, fresh.arrivals], [0, SOL, 2n, n, 0, 0, Array(8).fill(0n), Array(8).fill(0n)]);
      if (n <= 2n || n > 120n) await check(next[0], price(SOL, 2n, n, 0, n * usd));
      if (n > 120n) {
        await unchanged(() => view(2n, n), () => expired(n - 120n));
        ++reusedSlots;
      }
    }
    // Only the shared Reactor driver can have closed these rounds. Inspect
    // both via queries before issuing any subsequent update.
    await advance(8100);
    const m = await mark(SOL);
    assert.deepEqual([m.latest, m.active, m.accepted, m.price], [id + 1n, [], 0n, 0n]);
    for (const n of [id, id + 1n]) {
      const r = await row(n);
      const seen = n <= 2n || n > 120n;
      assert.deepEqual([r.code, r.round, r.reason, r.outcome, r.decision_mask, r.prices[0]],
        [0, n, 3, 4, seen ? 1 : 0, seen ? n * usd : 0n]);
      assert.ok(r.closed_ns >= r.dispatch_ns + 8n * second && r.closed_ns < r.dispatch_ns + 16n * second);
      ++rounds;
    }
    if (id === 1n) {
      // Separate time-based invisibility from physical slot reuse. The
      // second dispatch is still retained when the first becomes too old.
      await advance(110_300);
      await unchanged(() => view(2n, 1n), async () => {
        await admin(begin(SOL, 2n, 1n));
        await check(next[0], price(SOL, 2n, 1n, 0, usd));
        await check(bo, finish(SOL, 2n, 1n));
      });
      await advance(1000);
      assert.equal((await row(2n)).code, 0);
      await unchanged(() => view(2n, 2n), () => expired(1n));
    }
  }
  assert.deepEqual(await mark(ICP), other);
  await funded();
  const orders = before.accounts.flatMap(a => a.markets.flatMap(m => m.orders));
  assert.ok(orders.every(o => o.status === 1 && o.held > 0n));
  const result = {epochs: Number(other.epoch), markets: full.length,
    activePeak: full.flatMap(m => m.active).length, rounds, reusedSlots, lostReplies,
    unchangedOrders: orders.length, unchangedLedgers: peers.length};
  console.log(JSON.stringify(result));
  return result;
}
