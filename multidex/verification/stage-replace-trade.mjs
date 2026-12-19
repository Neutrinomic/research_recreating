// D-06. Rewind only the exchange between schedules. The same five ICRC
// ledgers remain live throughout, including their block and supply histories.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, ICP = 3, BUY = 0, SELL = 1;
const S = 1_000_000_000n, LOT = 100_000_000n, PRICE = 11n * LOT, OLD = 10n * LOT;
const POOL = 15_000_000n, LOCK = 501_000n, CASH = 2n * POOL + LOCK;
const BID = 11_011_000n, OLD_BID = 10_010_000n, HALF = LOT / 2n;
const owners = [alice, bo, cy], reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
const empty = (key, code = 0) => ({code, cancelled: false, parked: false, key, rule: 0,
  old_key: 0n, parent_id: 0n, waiting: false, asset: 0, side: 0, amount: 0n, price: 0n,
  epoch: 0n, deadline_ns: 0n, extended: false, sequence: 0n, revision: 0n, when_ns: 0n});
const request = (parent_id, waiting, deadline_ns, edits = {}) => ({old_key: 20n, parent_id,
  waiting, key: 21n, asset: BTC, side: BUY, amount: LOT, price: PRICE, epoch: 1n, deadline_ns,
  extended: false, ...edits});
const update = r => ['replace_with_stage', r.old_key, r.parent_id, r.waiting, r.key, r.asset,
  r.side, r.amount, r.price, r.epoch, r.deadline_ns, r.extended];

async function snapshot({pic, sender, canisterId}, restore) {
  await pic.stopCanister({canisterId, sender});
  try {
    const blob = IDL.Vec(IDL.Nat8);
    const input = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const arg = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const reply = await pic.updateCall({canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [arg])});
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

export async function seed(ctx) {
  const {baseline, pic, canisterId, sender} = ctx;
  const roles = [sender, canisterId, ...owners, ...reporters];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0, cmd.join(' '));
  const stage = (who, key) => call(who, 'stage_status', key);
  const receipt = async (who, key) => ({...await call(who, 'stage_replacement', key)});
  const ticket = async (who, key) => (await call(who, 'order_status', [key]))[0]?.some.order ?? null;
  const revision = async () => (await call(alice, 'account_snapshot')).revision;
  const turn = () => ok(cy, 'settle_stages');
  const configure = epoch => ok(sender, 'configure_prices', epoch, reporters.map(p => p.toUint8Array()));
  const begin = round => ['begin_prices', BTC, 1n, round];
  const peers = await installLedgers(ctx, [cy]), [usd] = peers;
  const locks = new Map(), deposits = new Map();
  const until = await nowNs(pic) + 600n * S;
  for (const p of peers) await ok(sender, 'configure', p.asset, p.canisterId.toUint8Array());
  await configure(1n);
  for (const who of owners) {
    const amounts = peers.map(p => p.asset === USD ? CASH : p.asset === BTC ? 2n * LOT :
      who === cy ? 0n : p.unit);
    deposits.set(who, amounts);
    for (const p of peers) {
      const amount = amounts[p.asset], key = BigInt(p.asset + 900);
      if (!amount) continue;
      const block = await p.push(who, amount, key);
      await checkReceipt(p, block, {from: who, to: canisterId, amount, key, pull: false});
      await ok(who, 'claim_push', p.asset, amount, key, block);
    }
    if (who === cy) continue;
    await ok(who, 'prepare_withdraw', USD, LOCK - usd.fee, 910n, until);
    const payment = await call(who, 'transfer_status', 910n);
    assert.deepEqual([payment.status, payment.attempts, payment.amount + payment.fee], [1, 0, LOCK]);
    locks.set(who, payment);
    const id = who === alice ? 1n : 2n;
    assert.equal((await call(who, 'create_pool', 911n, 'Markets', false)).pool_id, id);
    assert.equal((await call(who, 'fund_pool', 912n, id, POOL)).code, 0);
  }
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await histories();

  // Reconcile independent wallet claims including the maker/taker cash flow.
  async function wallet(who, {bid = 0n, ask = 0n, cash = POOL, quote = 0n, coin = 0n} = {}) {
    const assets = deposits.get(who).map(amount => [amount, 0n, 0n]);
    const lock = who === cy ? 0n : LOCK;
    if (who === cy) cash = 0n;
    assets[USD] = [CASH + quote - bid - cash - lock, bid, lock];
    assets[BTC] = [2n * LOT + coin - ask, ask, 0n];
    const account = await call(who, 'account_snapshot');
    assert.deepEqual(account.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]), assets);
    if (who === cy) return;
    const pool = await call(who, 'pool_account');
    assert.deepEqual([pool.code, pool.revision, pool.cash, pool.free, pool.held, pool.locked],
      [0, account.revision, cash, ...assets[USD]]);
    assert.deepEqual(pool.pools.map(p => [p.pool_id, p.cash]), [[who === alice ? 1n : 2n, cash]]);
    assert.deepEqual(await call(who, 'transfer_status', 910n), locks.get(who));
  }

  // The audit itself uses maintenance calls. Resume dispatch only at a
  // schedule's end, after all timed assertions and explicit worker turns.
  async function audit(fees = 0n) {
    assert.equal((await call(sender, 'set_dispatch_paused', false)).paused, false);
    for (const p of peers) {
      const total = owners.reduce((sum, who) => sum + deposits.get(who)[p.asset], 0n);
      const r = await call(sender, 'reserve_status', p.asset);
      assert.deepEqual([r.valid, r.exact, r.actual, r.liabilities, r.floor, r.fees, r.locked, r.unresolved],
        [true, true, total, total, total, p === usd ? fees : 0n, p === usd ? 2n * LOCK : 0n, 0]);
      assert.equal(await p.reserve(), total);
      let supply = total;
      for (const who of owners) {
        const amount = deposits.get(who)[p.asset], balance = await p.balance(who);
        assert.equal(balance, amount ? p.initial - amount - p.fee : 0n);
        supply += balance;
      }
      assert.equal(await p.actor.icrc1_total_supply(), supply);
    }
    assert.deepEqual(await histories(), initial);
  }

  let pause = await call(sender, 'set_dispatch_paused', true);
  for (let i = 0; i < 10 && pause.pending_timer_callbacks; i++) {
    await pic.tick(2);
    pause = await call(sender, 'set_dispatch_paused', true);
  }
  assert.deepEqual([pause.paused, pause.pending_timer_callbacks, pause.pending_call_callbacks], [true, 0, 0n]);
  const point = await snapshot(ctx), base = await revision();
  let start;
  const time = sec => BigInt(start + sec * 1000) * 1_000_000n;
  async function at(sec, ticks = 1) {
    await pic.setTime(start + sec * 1000);
    if (ticks) await pic.tick(ticks);
  }
  async function reset() {
    await snapshot(ctx, point);
    assert.equal(await revision(), base);
    start = (Math.floor(await pic.getTime() / 1000) + 2) * 1000;
    await at(0);
  }
  // Two independent signed calls, one IC time. Confirm equality on the
  // actual stored timestamps, without assuming who ran first in the round.
  async function simultaneous(cmd, counterparty, other) {
    const pending = [];
    for (const [who, [name, ...terms]] of [[alice, cmd], [counterparty, other]]) {
      const w = baseline.wire[name];
      const id = await pic.client.submitCall({canisterId, sender: who,
        method: w.methodName, payload: w.encodeRequest(terms)});
      pending.push(async () => w.decodeResponse(new Uint8Array((await pic.client.awaitCall(id)).body)));
    }
    await pic.tick(1);
    const value = await pending[0]();
    assert.equal(await pending[1](), 0);
    return value;
  }
  async function publish(round) {
    for (let i = 0; i < 5; i++) await ok(reporters[i], 'report_price', BTC, 1n, round, i, PRICE);
    const m = await call(cy, 'market_mark', BTC);
    assert.deepEqual([m.published, m.source, m.price], [round, 1, PRICE]);
    return m.dispatch_ns;
  }
  const park = (key = 20n, side = BUY, price = OLD) =>
    ['stage_limit', BTC, key, side, LOT, price, 1n, time(14)];
  async function preflight(r, code, who = alice) {
    const before = await revision();
    const response = await call(who, ...update(r));
    assert.deepEqual({...response}, empty(r.key, code));
    assert.deepEqual(await receipt(who, r.key), empty(r.key));
    assert.equal(await revision(), before);
    return response.code;
  }
  async function replay(r, expected, who = alice) {
    const before = await revision();
    assert.deepEqual({...await call(who, ...update(r))}, expected);
    assert.deepEqual(await receipt(who, r.key), expected);
    assert.equal(await revision(), before);
  }
  async function decide(r, sequence, code = 0, round = null, who = alice) {
    const rev = await revision() + 1n;
    const res = round ? await simultaneous(update(r), sender, begin(round)) : await call(who, ...update(r));
    const {when_ns} = res;
    const expected = {...r, code, cancelled: true, parked: !code, rule: 1, sequence, revision: rev, when_ns};
    assert.deepEqual({...res}, expected);
    assert.equal(await revision(), rev);
    assert.ok(when_ns >= time(0));
    assert.deepEqual(await receipt(who, r.key), expected);
    assert.equal(await ticket(who, r.key), null);
    const h = await stage(who, r.key);
    if (code) assert.equal(h.code, 8);
    else {
      const scale = LOT * 100n;
      const gross = (r.amount * r.price + scale - 1n) / scale;
      const held = r.side === SELL ? r.amount : gross + (gross + 999n) / 1000n;
      assert.deepEqual([h.status, h.sequence, h.created_ns, h.asset, h.side, h.amount, h.price,
        h.epoch, h.deadline_ns, h.reserved, h.order_id, h.final_ns],
      [r.extended ? 49 : 17, sequence, when_ns, r.asset, r.side, r.amount, r.price,
        r.epoch, r.deadline_ns, held, 0n, 0n]);
    }
    await replay(r, expected, who);
    return expected;
  }

  // Pin the original acceptance to a real dispatch. At age three seconds
  // minus one tick the parent remains committed. Equal dispatch is harmless.
  await reset();
  assert.equal(await simultaneous(park(), sender, begin(1n)), 0);
  const a = await stage(alice, 20n), intent = request(a.sequence, true, time(16));
  assert.deepEqual([a.status, a.sequence, a.reserved], [17, 1n, OLD_BID]);
  assert.equal((await call(cy, 'price_sample', BTC, 1n, 1n)).dispatch_ns, a.created_ns);
  await wallet(alice, {bid: OLD_BID});
  assert.deepEqual(await receipt(alice, 0n), empty(0n, 5));
  for (const who of [sender, Principal.anonymous()]) {
    assert.deepEqual(await receipt(who, 21n), empty(21n, 1));
    assert.deepEqual({...await call(who, ...update(intent))}, empty(21n, 1));
  }
  await preflight(intent, 4, identity(85));
  await preflight(intent, 8, bo);
  await preflight({...intent, parent_id: 2n}, 10);
  await preflight({...intent, side: SELL}, 10);
  await preflight({...intent, waiting: false}, 13);
  await at(3, 0);
  const commitment = [await preflight(intent, 14)];
  assert.equal((await call(alice, 'maker_state')).now_ns, a.created_ns + 3n * S - 1n);
  assert.deepEqual(await stage(alice, 20n), a);
  const accepted = await decide(intent, 2n);
  commitment.push(accepted.code);
  assert.equal(accepted.when_ns, a.created_ns + 3n * S);
  assert.deepEqual({...await stage(alice, 20n)}, {...a, status: 20, final_ns: accepted.when_ns});
  assert.deepEqual(await receipt(bo, 21n), empty(21n));
  assert.equal(await call(alice, 'cancel_stage', 21n), 14);
  assert.equal(await call(alice, 'stage_limit', BTC, 21n, BUY, LOT, PRICE, 1n, intent.deadline_ns), 10);
  for (const edit of [{price: OLD}, {amount: HALF}, {parent_id: 2n}, {waiting: false},
    {epoch: 2n}, {extended: true}, {deadline_ns: intent.deadline_ns + 1n}]) {
    assert.deepEqual({...await call(alice, ...update({...intent, ...edit}))}, empty(21n, 10));
  }
  await wallet(alice, {bid: BID});
  assert.ok(await publish(1n) < accepted.when_ns);
  await turn();
  assert.equal((await stage(alice, 21n)).status, 17);
  await at(7);
  await ok(alice, 'cancel_stage', 21n);
  await replay(intent, accepted);
  await wallet(alice);
  await audit();

  // With a newer live request, commitment persists. A publication waiting
  // for settlement blocks cancellation on this market. Once posted, even
  // identical numeric sequence and order IDs cannot authorize a phase change.
  await reset();
  await ok(alice, ...park());
  const parent = await stage(alice, 20n), approve = request(1n, true, time(15));
  await ok(bo, 'stage_stall_limit', ICP, 31n, BUY, LOT, OLD, 1n, time(32));
  await wallet(bo, {bid: OLD_BID});
  await at(1);
  await ok(sender, ...begin(1n));
  await at(3);
  commitment.push(await preflight(approve, 14));
  assert.equal((await call(alice, 'maker_state')).now_ns, parent.created_ns + 3n * S);
  assert.ok(await publish(1n) > parent.created_ns);
  const busy = await preflight(approve, 7);
  assert.deepEqual(await stage(alice, 20n), parent);
  await wallet(alice, {bid: OLD_BID});
  // BTC's ready publication does not reserve unrelated ICP execution.
  const other = request(2n, true, time(15), {asset: ICP, old_key: 31n, key: 32n});
  const independent = await decide(other, 3n, 0, null, bo);
  assert.equal((await stage(bo, 31n)).status, 52);
  await wallet(bo, {bid: BID});
  const readyRevision = await revision();
  const race = await simultaneous(update(approve), cy, ['settle_stages']);
  assert.ok([7, 13].includes(race.code));
  assert.deepEqual({...race}, empty(21n, race.code));
  assert.deepEqual(await receipt(alice, 21n), empty(21n));
  assert.equal(await revision(), readyRevision + 1n);
  const posted = await ticket(alice, 20n);
  assert.deepEqual([posted.id, posted.status, posted.held], [parent.sequence, 1, OLD_BID]);
  const staleSelector = await preflight(approve, 13);
  const fresh = {...approve, waiting: false};
  await preflight({...fresh, parent_id: 2n}, 10);
  await at(7);
  await ok(bo, 'cancel_stage', 32n);
  await wallet(bo);
  await configure(2n);
  const epochMismatch = await preflight(fresh, 10);
  assert.deepEqual(await ticket(alice, 20n), posted);
  const renewed = {...fresh, epoch: 2n};
  const rereviewed = await decide(renewed, 4n);
  assert.deepEqual({...await ticket(alice, 20n)}, {...posted, held: 0n, status: 3});
  await wallet(alice, {bid: BID});
  await configure(3n);
  await turn();
  assert.equal((await stage(alice, 21n)).status, 24);
  await replay(renewed, rereviewed);
  await replay(other, independent, bo);
  await wallet(alice);
  await audit();

  // Cancellation commits on placement refusal. A quote of 15 is short
  // by only its 15,000-atom fee. The customer never approved a smaller lot.
  const refused = new Set();
  for (const [code, price] of [[3, PRICE], [6, 22n * LOT], [6, 15n * LOT], [12, PRICE]]) {
    await reset();
    if (code === 3) {
      // Pausing auto-refunds waiting parents, so use a live public maker.
      await ok(alice, 'order', BTC, 20n, BUY, LOT, OLD, 0, 0n);
      await ok(sender, 'pause', true);
    } else await ok(alice, ...park());
    await wallet(alice, {bid: OLD_BID});
    await at(3);
    const r = request(1n, code !== 3, time(code === 12 ? 19 : 15), {price});
    const result = await decide(r, 0n, code);
    refused.add(result.code);
    if (code === 3) {
      assert.equal((await ticket(alice, 20n)).status, 3);
      await ok(sender, 'pause', false);
    } else assert.equal((await stage(alice, 20n)).status, 20);
    await wallet(alice);
    assert.equal((await call(alice, 'return_pool_cash', 913n, 1n, POOL)).code, 0);
    await replay(r, result);
    assert.equal(await call(alice, 'order', BTC, r.key, BUY, LOT, price, 0, 0n), 10);
    assert.equal(await call(alice, 'prepare_withdraw', USD, 1_000_000n, r.key, until), 10);
    assert.equal((await stage(alice, r.key)).code, 8);
    await wallet(alice, {cash: 0n});
    if (price === 22n * LOT) {
      // The same old and new wallet keys can identify a different owner's
      // successful decision. Neither row may shadow the other on replay.
      await ok(bo, 'order', BTC, 20n, BUY, LOT, OLD, 0, 0n);
      const peerTerms = request(1n, false, time(15));
      const peer = await decide(peerTerms, 2n, 0, null, bo);
      await wallet(bo, {bid: BID});
      await replay(r, result);
      await at(7);
      await ok(bo, 'cancel', 21n);
      await replay(peerTerms, peer, bo);
      await replay(r, result);
    }
    await wallet(bo);
    await audit();
  }

  // With a resting parent, the live first dispatch can be strictly between
  // Bo's acceptance and Alice's. The second dispatch shares Alice's turn.
  // Only the third dispatch may release her replacement.
  await reset();
  await ok(alice, 'order', BTC, 20n, BUY, LOT, OLD, 0, 0n);
  await ok(bo, ...park(30n, BUY, PRICE));
  const b = await stage(bo, 30n);
  await at(1);
  await ok(sender, ...begin(1n));
  await at(2);
  const resting = request(1n, false, time(35), {extended: true});
  const child = await decide(resting, 2n, 0, 2n);
  await wallet(alice, {bid: BID});
  await wallet(bo, {bid: BID});
  const dispatch = [];
  const before = await publish(1n);
  assert.ok(b.created_ns < before && before < child.when_ns);
  await turn();
  assert.equal((await stage(bo, 30n)).order_id, 2n);
  const offBook = await stage(alice, 21n);
  for (const phase of ['before', 'equal']) {
    if (phase === 'equal') assert.equal(await publish(2n), child.when_ns);
    await turn();
    assert.deepEqual(await stage(alice, 21n), offBook);
    assert.equal(await ticket(alice, 21n), null);
    dispatch.push(phase);
  }
  await at(4);
  await ok(sender, ...begin(3n));
  const later = await publish(3n);
  assert.ok(later > child.when_ns);
  await turn();
  const released = await stage(alice, 21n);
  assert.deepEqual([released.status, released.dispatch_ns, released.order_id], [50, later, 3n]);
  dispatch.push('after');
  await replay(resting, child);
  await ok(alice, 'cancel', 21n);
  await ok(bo, 'cancel', 30n);
  await wallet(alice);
  await wallet(bo);
  await audit();

  // Two private parents and one common eligible price. Replacing the first
  // forfeits its time priority. The two public makers face a third customer's
  // IOC. Review a new size, let a second fill land, then sign that exact size.
  const sides = [];
  let queue, partialAtoms;
  for (const side of [BUY, SELL]) {
    await reset();
    const method = side === BUY ? 'stage_fok' : 'stage_stall_fok';
    await ok(alice, method, BTC, 20n, side, LOT, OLD, 1n, time(side === BUY ? 14 : 32));
    const first = await stage(alice, 20n);
    assert.deepEqual([first.sequence, first.status], [1n, side === BUY ? 1 : 33]);
    await at(1);
    await ok(bo, ...park(21n, side, PRICE));
    const peer = await stage(bo, 21n);
    const holds = n => side === BUY ? {bid: BID * n / LOT} : {ask: n};
    await wallet(bo, holds(LOT));
    await at(3);
    const replace = request(1n, true, time(16), {side});
    const result = await decide(replace, 3n);
    assert.equal((await stage(alice, 20n)).status, side === BUY ? 4 : 36);
    assert.deepEqual(await stage(bo, 21n), peer);
    assert.deepEqual(await receipt(bo, 21n), empty(21n));
    await wallet(alice, holds(LOT));
    const childStage = await stage(alice, 21n);
    assert.ok(first.created_ns < peer.created_ns && peer.created_ns < childStage.created_ns);
    await at(4);
    await ok(sender, ...begin(1n));
    assert.ok(await publish(1n) > result.when_ns);
    await turn();
    const prior = await stage(bo, 21n);
    assert.deepEqual([prior.status, prior.order_id], [18, 1n]);
    assert.deepEqual(await stage(alice, 21n), childStage);
    await turn();
    const next = await stage(alice, 21n);
    queue = [Number(prior.sequence), Number(next.sequence)];
    assert.deepEqual(queue, [2, 3]);
    assert.deepEqual([next.status, next.order_id, next.gross, next.fee], [18, 2n, 0n, 0n]);
    const lot = LOT / 4n;
    const take = (key, n) => ok(cy, 'order', BTC, key, 1 - side, n, PRICE, 1, 0n);
    const money = (n, maker) => {
      const coin = (side === BUY) === maker ? n : -n;
      const gross = 11_000_000n * n / LOT;
      const quote = (coin > 0n ? -gross : gross) - gross / (maker ? 2000n : 1000n);
      return {coin, quote};
    };
    await take(31n, LOT + lot);
    const review = await ticket(alice, 21n), filled = await ticket(bo, 21n);
    assert.deepEqual([filled.status, filled.filled, filled.held, review.status, review.filled],
      [2, LOT, 0n, 1, lot]);
    await wallet(bo, money(LOT, true));
    await wallet(alice, {...money(lot, true), ...holds(LOT - lot)});
    await wallet(cy, money(LOT + lot, false));
    const terms = request(review.id, false, first.created_ns + 12n * S,
      {old_key: 21n, key: 22n, side, amount: review.remaining});
    assert.equal(terms.amount, 3n * lot);
    await preflight({...terms, parent_id: filled.id}, 13, bo);
    await preflight({...terms, parent_id: next.sequence}, 10);
    await take(32n, lot);
    const partial = await ticket(alice, 21n);
    partialAtoms = String(partial.filled);
    assert.deepEqual([partial.filled, partial.remaining, partial.gross, partial.fee, partial.held],
      [HALF, HALF, 5_500_000n, 2_750n, side === BUY ? BID / 2n : HALF]);
    await wallet(alice, {...money(HALF, true), ...holds(HALF)});
    await wallet(cy, money(LOT + HALF, false));
    const tape = async who => (await call(who, 'my_fills', 0n, 10)).map(({fill: f}) =>
      [f.id, f.key, f.side, f.maker, f.amount, f.price, f.gross, f.fee]);
    const prints = await tape(alice);
    assert.deepEqual(prints, [2n, 3n].map(id => [id, 21n, side, true, lot, PRICE, 2_750_000n, 1_375n]));
    assert.deepEqual(await tape(bo), [[1n, 21n, side, true, LOT, PRICE, 11_000_000n, 5_500n]]);
    const renewed = await decide(terms, 4n);
    assert.deepEqual({...await ticket(alice, 21n)}, {...partial, status: 3, held: 0n});
    assert.deepEqual(await stage(alice, 21n), next);
    assert.deepEqual(await tape(alice), prints);
    await wallet(alice, {...money(HALF, true), ...holds(terms.amount)});
    await replay(replace, result);

    // At exact expiry a fresh command can only sweep the parent. A replay
    // must not sweep its hold. A separate worker turn can then refund.
    await at(12);
    const late = {...terms, old_key: 22n, key: 23n, waiting: true, parent_id: 4n, deadline_ns: time(20)};
    if (side === BUY) {
      assert.deepEqual({...await call(alice, ...update(late))}, empty(23n, 13));
      assert.deepEqual(await receipt(alice, 23n), empty(23n));
    } else {
      await replay(terms, renewed);
      assert.equal((await stage(alice, 22n)).status, 17);
      await wallet(alice, {...money(HALF, true), ...holds(terms.amount)});
    }
    assert.equal((await call(alice, 'maker_state')).now_ns, terms.deadline_ns);
    if (side === SELL) await turn();
    assert.equal((await stage(alice, 22n)).status, 21);
    await preflight(late, 13);
    await replay(terms, renewed);
    await wallet(alice, money(HALF, true));
    await wallet(bo, money(LOT, true));
    await wallet(cy, money(LOT + HALF, false));
    assert.deepEqual(await tape(alice), prints);
    await audit(24_750n);
    sides.push(side === BUY ? 'buy' : 'sell');
  }
  const summary = {journey: 'D-06', commitment, busy, staleSelector, epochMismatch, refusals: [...refused],
    dispatch, sides, queue, partialAtoms, locks: String(2n * LOCK), pools: String(2n * POOL), ledgers: peers.length};
  console.log(JSON.stringify(summary));
  return summary;
}
