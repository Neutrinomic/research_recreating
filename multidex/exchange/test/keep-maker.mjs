// From exchange/, with the ledger setup in test/ICRC.md:
// cdk-rsx upgrade rehearse --baseline artifacts/current/exchange.manifest.json \
//   --candidate "$v2" --candidate "$v2" --scenario test/keep-maker.mjs \
//   --output "$out/keep-maker.json"
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, guardedWallet, installLedgers} from './ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, SOL = 4, P = 100_000_000n;
const initial = {generation: 0n, seconds: 0, cutoff_ns: 0n, fired_ns: 0n, through: 2n};
const replacement = ['replace_order', 42n, 43n, 100_000_000n, 99n * P, 0n];

// Rewind only the disposable SOL peer to exercise migration of a recorded
// reserve freeze independently of the two assets in the resting order.
async function snapshot({pic, sender, canisterId: exchange}, {canisterId}, restore) {
  assert.notEqual(canisterId.toText(), exchange.toText());
  const blob = IDL.Vec(IDL.Nat8);
  const type = IDL.Record({canister_id: IDL.Principal, ...(restore
    ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
  const input = {canister_id: canisterId, ...(restore
    ? {snapshot_id: restore} : {replace_snapshot: []})};
  await pic.stopCanister({canisterId, sender});
  try {
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([type], [input]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

function client(ctx, image) {
  const admin = (...args) => ctx.call(image, ...args);
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const read = async who => {
    const {now, ...wallet} = await guardedWallet((...args) => as(who, ...args));
    const {now_ns, ...book} = await as(who, 'book', BTC);
    return {wallet, book, transfers: await as(who, 'my_transfers')};
  };
  const accounts = async () => [await read(alice), await read(bo)];
  const control = async who => {
    const {now_ns, ...state} = await as(who, 'maker_state');
    return state;
  };
  return {admin, as, accounts, control};
}

async function checkpoint(app, state) {
  state.accounts = await app.accounts();
  state.histories = await Promise.all(state.ledgers.map(l => l.blocks()));
  const drain = await app.admin('set_dispatch_paused', true);
  assert.deepEqual([drain.paused, drain.pending_call_callbacks, drain.pending_timer_callbacks],
    [true, 0n, 0]);
}

function checkAsset({wallet}, asset, free, held = 0n) {
  const row = wallet.assets[asset];
  assert.deepEqual([row.free, row.held, row.locked], [free, held, 0n]);
}

export async function seed(ctx) {
  assert.ok(ctx.baseline.wire.repair_reserve && !ctx.baseline.wire.maker_state,
    'start with the freeze-aware pre-maker artifact');
  const app = client(ctx, ctx.baseline);
  const [usd, btc,,, sol] = await installLedgers(ctx);
  const state = {ledgers: [usd, btc, sol]};
  for (const l of state.ledgers) {
    assert.equal(await app.admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  }
  async function fund(who, l, amount, key) {
    const block = await l.push(who, amount, key);
    assert.equal(await app.as(who, 'claim_push', l.asset, amount, key, block), 0);
    await checkReceipt(l, block, {from: who, to: ctx.canisterId, amount, key, pull: false});
    return block;
  }
  await fund(alice, usd, 250n * usd.unit, 901n);
  await fund(bo, btc, 2n * btc.unit, 901n);
  assert.equal(await app.as(bo, 'order', BTC, 41n, 1, btc.unit, 100n * P, 0, 0n), 0);
  state.hardDeadline = (await app.as(alice, 'book', BTC)).now_ns + 3600_000_000_000n;
  assert.equal(await app.as(alice, 'order', BTC, 42n, 0, 2n * btc.unit, 101n * P, 0, state.hardDeadline), 0);
  const point = await snapshot(ctx, sol);
  state.solBlock = await fund(alice, sol, sol.unit, 902n);
  await snapshot(ctx, sol, point);
  const report = await app.admin('reserve_status', SOL);
  assert.deepEqual([report.valid, report.actual, report.floor, report.frozen, report.paused],
    [true, 0n, sol.unit, true, true]);
  await checkpoint(app, state);
  const [buyer, seller] = state.accounts;
  assert.deepEqual(buyer.wallet.assets.map(a => a.frozen), [false, false, false, false, true]);
  checkAsset(buyer, USD, 48_799_000n, 101_101_000n);
  checkAsset(buyer, BTC, btc.unit);
  checkAsset(buyer, SOL, sol.unit);
  checkAsset(seller, USD, 99_950_000n);
  checkAsset(seller, BTC, btc.unit);
  assert.deepEqual(buyer.book.orders.map(t => [t.id, t.key, t.status, t.filled, t.fee, t.held]),
    [[2n, 42n, 1, btc.unit, 100_000n, 101_101_000n]]);
  assert.deepEqual([buyer.book.fills.length, seller.book.fills.length], [1, 1]);
  return state;
}

export async function verify(ctx) {
  const {state, step} = ctx;
  const [usd, btc, sol] = state.ledgers;
  const app = client(ctx, ctx.current);
  const old = client(ctx, ctx.baseline);
  // A new audit could recreate a lost freeze. Compare both clients first.
  assert.deepEqual(await app.accounts(), state.accounts);
  assert.deepEqual(await old.accounts(), state.accounts);
  const histories = () => Promise.all(state.ledgers.map(l => l.blocks()));
  assert.deepEqual(await histories(), state.histories);
  if (step === 1) {
    for (const reader of [app, old]) {
      assert.equal((await reader.accounts())[0].book.orders[0].deadline_ns, state.hardDeadline);
    }
    assert.notEqual(ctx.current.wasmSha256, ctx.previous.wasmSha256);
    for (const who of [alice, bo]) assert.deepEqual(await app.control(who), initial);
    assert.equal(await app.admin('pause', false), 18);
    assert.equal(await app.admin('repair_reserve', SOL), 9);
    // Restore the backing of an already credited claim without crediting again.
    const restored = await sol.push(alice, sol.unit, 902n);
    assert.equal(restored, state.solBlock);
    await checkReceipt(sol, restored, {from: alice, to: ctx.canisterId, amount: sol.unit, key: 902n});
    assert.equal(await app.admin('pause', false), 18);
    assert.equal(await app.admin('repair_reserve', SOL), 0);
    assert.equal(await app.admin('pause', false), 0);
    const backed = await histories();
    assert.deepEqual(backed.slice(0, 2), state.histories.slice(0, 2));
    assert.equal(await app.as(alice, 'cancel_after', 0n, {some: 30}), 0);
    assert.deepEqual({...await app.as(alice, ...replacement)}, {code: 0, cancelled: true, placed: true});
    const ask = {key: 43n, asset: BTC, side: 1, amount: btc.unit / 2n, price: 110n * P,
      post_only: true, deadline_ns: 0n};
    assert.deepEqual([...await app.as(bo, 'maker_batch', [ask])], [0]);
    state.armed = await app.control(alice);
    const [buyer, seller] = await app.accounts();
    assert.equal(buyer.wallet.paused, false);
    assert.equal(buyer.wallet.assets.some(a => a.frozen), false);
    checkAsset(buyer, USD, 50_801_000n, 99_099_000n);
    checkAsset(buyer, SOL, sol.unit);
    checkAsset(seller, BTC, btc.unit / 2n, btc.unit / 2n);
    assert.deepEqual(buyer.book.orders.map(t => [t.id, t.key, t.status, t.filled, t.fee, t.held]), [
      [2n, 42n, 3, btc.unit, 100_000n, 0n], [3n, 43n, 1, 0n, 0n, 99_099_000n],
    ]);
    assert.deepEqual(state.armed, {...initial, through: 4n, generation: 1n, seconds: 30,
      cutoff_ns: buyer.book.orders[1].created_ns + 30_000_000_000n});
    for (const [i, owner] of [buyer, seller].entries()) {
      assert.deepEqual(owner.transfers, state.accounts[i].transfers);
      assert.deepEqual(owner.book.fills, state.accounts[i].book.fills);
    }
    await checkpoint(app, state);
    assert.deepEqual(state.histories, backed);
    return 'The funded partial order and SOL freeze survived conversion. Repair, replacement and arming succeeded.';
  }

  assert.equal(step, 2);
  assert.equal(ctx.current.wasmSha256, ctx.previous.wasmSha256);
  assert.deepEqual(await app.control(alice), state.armed);
  assert.deepEqual(await app.control(bo), {...initial, through: 4n});
  assert.deepEqual({...await app.as(alice, ...replacement)}, {code: 0, cancelled: true, placed: true});
  assert.deepEqual({...await app.as(alice, 'replace_order', 42n, 44n, btc.unit, 99n * P, 0n)},
    {code: 13, cancelled: false, placed: false});
  assert.deepEqual({...await app.as(alice, 'replace_order', 42n, 43n, btc.unit, 98n * P, 0n)},
    {code: 10, cancelled: false, placed: false});
  for (const [i, who] of [alice, bo].entries()) {
    const receipt = await app.as(who, 'order_status', [42n, 43n]);
    const expected = state.accounts[i].book;
    assert.deepEqual(receipt.map(r => r && r.some.order),
      [42n, 43n].map(key => expected.orders.find(t => t.key === key) ?? null));
    const fills = await app.as(who, 'my_fills', 0n, 1);
    assert.deepEqual(fills.map(row => row.fill), expected.fills);
    assert.deepEqual(await app.as(who, 'my_fills', fills[0].fill.id, 1), []);
  }
  assert.deepEqual(await app.control(alice), state.armed);
  assert.deepEqual(await app.accounts(), state.accounts);
  assert.equal(await app.admin('pause', true), 0);
  await ctx.pic.advanceTime(31_000);
  await ctx.pic.tick(5);
  const fired = await app.control(alice);
  assert.ok(fired.fired_ns >= state.armed.cutoff_ns);
  assert.deepEqual(fired, {...initial, generation: 2n, through: 4n, fired_ns: fired.fired_ns});
  const [buyer, seller] = await app.accounts();
  checkAsset(buyer, USD, 149_900_000n);
  checkAsset(buyer, BTC, btc.unit);
  checkAsset(buyer, SOL, sol.unit);
  assert.deepEqual(buyer.book.orders[0], state.accounts[0].book.orders[0]);
  assert.deepEqual([buyer.book.orders[1].status, buyer.book.orders[1].held], [4, 0n]);
  assert.deepEqual(buyer.book.fills, state.accounts[0].book.fills);
  assert.deepEqual(seller.book.orders, state.accounts[1].book.orders);
  checkAsset(seller, BTC, btc.unit / 2n, btc.unit / 2n);
  const publicBook = await old.as(cy, 'book', BTC);
  assert.deepEqual([publicBook.bids, publicBook.orders, publicBook.fills], [[], [], []]);
  assert.deepEqual(publicBook.asks.map(a => [a.price, a.amount]), [[110n * P, btc.unit / 2n]]);
  assert.equal(await old.as(bo, 'cancel', 43n), 0);
  checkAsset((await app.accounts())[1], BTC, btc.unit);
  for (const [l, value, fees] of [[usd, 250n * usd.unit, 150_000n], [btc, 2n * btc.unit, 0n],
    [sol, sol.unit, 0n]]) {
    const a = await app.admin('reserve_status', l.asset);
    assert.deepEqual([a.valid, a.exact, a.actual, a.liabilities, a.fees, a.locked, a.frozen, a.paused],
      [true, true, value, value, fees, 0n, false, true]);
    assert.equal(await l.reserve(), value);
  }
  assert.deepEqual(await histories(), state.histories);
  return 'KEEP preserved the armed cutoff. The replacement retry had no effect and expiry refunded only its owner during pause.';
}
