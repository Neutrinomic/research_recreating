// Fresh local install through the generated Wire client. The five peers run
// the pinned official ledger Wasm with synthetic balances and test principals.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from './ledgers.mjs';

const guest = Principal.anonymous();
const USD = 0, BTC = 1, ETH = 2, ICP = 3, SOL = 4;
const BUY = 0, SELL = 1, LIMIT = 0, IOC = 1, FOK = 2, POST = 3;
const PREPARED = 1, PENDING = 2, CONFIRMED = 4, REFUSED = 5, CANCELLED = 6;
const priceScale = 100_000_000n;
const ask = 100n * priceScale, limit = 101n * priceScale;
const deadline = async pic => (await nowNs(pic)) + 600_000_000_000n;
const bytes = p => p.toUint8Array();
const total = a => a.free + a.held + a.locked;
const fixed = ({now, ...fields}) => fields;

export function args() { return [null]; }

function client(ctx, image = ctx.baseline) {
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const wallet = who => as(who, 'wallet');
  const balance = async (who, asset) => (await wallet(who)).assets[asset];
  const status = (who, key) => as(who, 'transfer_status', key);
  const book = who => as(who, 'book', BTC);
  const settle = async (who, key) => {
    for (let i = 0; i < 50; i++) {
      const row = await status(who, key);
      if (row.status === CONFIRMED) return row;
      assert.equal(row.status, PENDING, 'unresolved receipt ' + key);
      await ctx.pic.tick(2);
    }
    assert.fail('No final posting for transfer ' + key);
  };
  return {...ctx, as, admin, wallet, balance, status, book, settle};
}

async function provision(ctx) {
  const {sender, as, admin, wallet, ledgers, pic} = ctx;
  assert.equal(new Set([sender, guest, alice, bo, cy].map(p => p.toText())).size, 5);
  const base = await wallet(alice);
  assert.equal(base.member, false);
  assert.equal(base.assets.length, ledgers.length);
  const principal = bytes(ledgers[USD].canisterId);
  await assert.rejects(as(alice, 'configure', USD, principal), /controller required/);
  await assert.rejects(as(guest, 'pause', true), /controller required/);
  await assert.rejects(as(alice, 'reserves', USD), /controller required/);
  // A real ledger can have the wrong symbol, fee and decimal profile.
  assert.equal(await admin('configure', USD, bytes(ledgers[BTC].canisterId)), 2);
  assert.deepEqual(fixed(await wallet(alice)), fixed(base));
  for (const l of ledgers) {
    assert.equal(await admin('configure', l.asset, bytes(l.canisterId)), 0, 'configure ' + l.symbol);
  }
  const funded = await wallet(alice);
  assert.equal(funded.member, false);
  for (const l of ledgers) {
    const row = funded.assets[l.asset];
    assert.deepEqual([row.asset, row.symbol, row.decimals, row.fee, total(row)],
      [l.asset, l.symbol, l.decimals, l.fee, 0n]);
    assert.deepEqual(Buffer.from(row.ledger), Buffer.from(bytes(l.canisterId)));
  }
  assert.notEqual(await admin('configure', USD, bytes(ledgers[BTC].canisterId)), 0);
  assert.deepEqual(fixed(await wallet(alice)), fixed(funded));
  const prepare = ['prepare_pull', USD, 1_000_000n, 99n, await deadline(pic)];
  assert.equal(await as(guest, ...prepare), 1);
  assert.equal(await admin(...prepare), 1);
  assert.equal(await admin('order', BTC, 99n, BUY, 100_000_000n, ask, LIMIT, 0n), 1);
  assert.equal((await wallet(sender)).member, false);
  assert.equal((await wallet(guest)).member, false);
  assert.equal(await as(alice, 'prepare_pull', USD, 1_000_000n, 0n, await deadline(pic)), 5);
  assert.equal((await wallet(alice)).member, false);
  const method = ctx.baseline.wire.prepare_pull;
  const encoded = method.encodeRequest(prepare.slice(1));
  await assert.rejects(pic.updateCall({canisterId: ctx.canisterId, sender: alice,
    method: method.methodName, arg: encoded.slice(0, -1)}), /invalid or excessive evolving Wire arguments/);
  assert.deepEqual(fixed(await wallet(alice)), fixed(funded));
}

// Reconcile when no transfer is in flight. Query each physical ledger in
// addition to the exchange's replicated audit, then account for every atom.
async function reconcile(ctx, fees = 0n) {
  const {admin, ledgers, wallet} = ctx;
  const [a, b, outsider] = await Promise.all([alice, bo, cy].map(wallet));
  const checks = [];
  for (const l of ledgers) {
    const expectedFees = l.asset === USD ? fees : 0n;
    const liabilities = [a, b, outsider].reduce((n, w) => n + total(w.assets[l.asset]), expectedFees);
    const reserve = await l.reserve();
    const audit = await admin('reserves', l.asset);
    assert.equal(audit.valid, true);
    assert.equal(audit.exact, true, 'exchange reserve mismatch for ' + l.symbol);
    assert.equal(reserve, liabilities, 'ledger reserve mismatch for ' + l.symbol);
    assert.deepEqual([audit.asset, audit.actual, audit.liabilities, audit.fees],
      [l.asset, reserve, liabilities, expectedFees]);
    const external = await l.balance(alice) + await l.balance(bo);
    assert.equal(external + reserve, await l.actor.icrc1_total_supply());
    checks.push({symbol: l.symbol, atoms: reserve.toString(), fees: expectedFees.toString()});
  }
  return checks;
}

async function pull(ctx, who, asset, amount, key) {
  const {as, pic, ledgers, balance, settle, status, canisterId} = ctx;
  const l = ledgers[asset];
  const free = (await balance(who, asset)).free;
  const prior = await l.balance(who);
  const reserve = await l.reserve();
  const expires = await deadline(pic);
  const args = ['prepare_pull', asset, amount, key, expires];
  assert.equal(await as(who, ...args), 0);
  const prepared = await status(who, key);
  assert.deepEqual([prepared.status, prepared.kind, prepared.asset, prepared.amount, prepared.fee],
    [PREPARED, 1, asset, amount, l.fee]);
  assert.equal(await as(who, ...args), 0);
  assert.equal(await as(who, 'prepare_pull', asset, amount + 1n, key, expires), 10);
  assert.deepEqual(await status(who, key), prepared);
  assert.equal((await status(cy, key)).status, 0);
  assert.notEqual(await as(cy, 'execute_transfer', key), 0);
  assert.equal((await balance(who, asset)).free, free);
  assert.equal(await l.balance(who), prior);

  const approval = await l.approve(who, amount, key, expires);
  assert.equal(await l.balance(who), prior - l.fee);
  assert.equal((await balance(who, asset)).free, free);
  assert.equal(await as(who, 'execute_transfer', key), 0, 'pull ' + l.symbol);
  const confirmed = await settle(who, key);
  assert.equal(confirmed.block, approval + 1n);
  assert.equal(confirmed.created, prepared.created);
  assert.equal(confirmed.attempts, 1);
  assert.equal((await l.allowance(who, key)).allowance, 0n);
  assert.equal(await l.balance(who), prior - amount - 2n * l.fee);
  assert.equal(await l.reserve(), reserve + amount);
  assert.equal((await balance(who, asset)).free, free + amount);
  await checkReceipt(l, confirmed.block, {
    from: who, to: canisterId, amount, key, pull: true, created: prepared.created,
  });

  // Simulate losing the successful reply. No new ledger block or local credit.
  const length = (await l.blocks()).length;
  assert.equal(await as(who, ...args), 0);
  assert.equal(await as(who, 'execute_transfer', key), 0);
  await pic.tick(4);
  assert.equal((await l.blocks()).length, length);
  assert.deepEqual(await status(who, key), confirmed);
  assert.equal((await balance(who, asset)).free, free + amount);
  return confirmed;
}

async function push(ctx, pullReceipt) {
  const {as, ledgers, balance, status, settle, canisterId, admin} = ctx;
  const l = ledgers[SOL], key = 206n, amount = 100_000_001n;
  // A ledger pull is already credited and cannot count again as a direct push.
  const pulled = await balance(alice, pullReceipt.asset);
  assert.notEqual(await as(alice, 'claim_push', pullReceipt.asset, pullReceipt.amount,
    pullReceipt.key, pullReceipt.block), 0);
  assert.deepEqual(await balance(alice, pullReceipt.asset), pulled);

  const before = await balance(alice, SOL);
  const block = await l.push(alice, amount, key);
  const history = await l.actor.icrc3_get_blocks([{start: block, length: 1n}]);
  assert.equal(history.blocks.length, 0);
  assert.equal(history.archived_blocks.length, 1, 'direct deposit resides on a ledger archive');
  await checkReceipt(l, block, {from: alice, to: canisterId, amount, key, pull: false});
  assert.deepEqual(await balance(alice, SOL), before);
  const pending = await admin('reserves', SOL);
  assert.equal(pending.exact, false);
  assert.equal(pending.actual - pending.liabilities, amount);
  const claim = ['claim_push', SOL, amount, key, block];
  assert.notEqual(await as(bo, ...claim), 0);
  assert.notEqual(await as(alice, 'claim_push', SOL, amount + 1n, key, block), 0);
  assert.notEqual(await as(alice, 'claim_push', SOL, amount, key + 1n, block), 0);
  assert.equal((await status(bo, key)).status, 0);
  assert.deepEqual(await balance(alice, SOL), before);
  assert.equal(await as(alice, ...claim), 0);
  const receipt = await settle(alice, key);
  assert.deepEqual([receipt.kind, receipt.asset, receipt.block, receipt.amount], [3, SOL, block, amount]);
  assert.equal(await as(alice, ...claim), 0);
  assert.equal((await balance(alice, SOL)).free, before.free + amount);
  assert.equal(await as(alice, 'claim_push', SOL, amount, key + 1n, block), 15);
}

async function refusedPull({as, ledgers, pic, status, balance}) {
  const key = 204n, amount = 2_000_000n;
  const before = await balance(alice, USD);
  const count = (await ledgers[USD].blocks()).length;
  assert.equal(await as(alice, 'prepare_pull', USD, amount, key, await deadline(pic)), 0);
  // The payer intentionally does not sign a ledger approval for this key.
  assert.equal(await as(alice, 'execute_transfer', key), 11);
  assert.equal((await status(alice, key)).status, REFUSED);
  assert.equal(await as(alice, 'execute_transfer', key), 13);
  assert.equal((await ledgers[USD].blocks()).length, count);
  assert.deepEqual(await balance(alice, USD), before);
}

async function trade(ctx) {
  const {as, ledgers, balance, book, pic, wallet} = ctx;
  const btc = ledgers[BTC].unit;
  const ownerOrder = async (who, key) => {
    const matches = (await book(who)).orders.filter(order => order.key === key);
    assert.equal(matches.length, 1, 'unique order receipt for ' + key);
    return matches[0];
  };
  const makerKey = 301n, buyerKey = 302n;
  const seller = ['order', BTC, makerKey, SELL, btc, ask, LIMIT, 0n];
  assert.equal(await as(bo, ...seller), 0);
  assert.equal(await as(bo, ...seller), 0);
  assert.equal((await balance(bo, BTC)).held, btc);
  assert.equal((await balance(bo, BTC)).free, 0n);
  assert.equal(await as(bo, 'prepare_withdraw', BTC, 1n, 310n, await deadline(pic)), 6);
  assert.equal(await as(alice, 'cancel', makerKey), 8);
  assert.equal((await book(guest)).orders.length, 0);
  assert.deepEqual((await book(guest)).asks.map(row => [row.price, row.amount]), [[ask, btc]]);
  assert.equal((await ownerOrder(bo, makerKey)).held, btc);

  // Neither a crossing post-only nor a two-unit FOK can take the one-unit ask.
  const before = fixed(await wallet(alice));
  for (const [kind, key] of [[POST, 303n], [FOK, 304n]]) {
    assert.equal(await as(alice, 'order', BTC, key, BUY, 2n * btc, limit, kind, 0n), 0);
    const killed = await ownerOrder(alice, key);
    assert.deepEqual([killed.status, killed.held, killed.filled], [5, 0n, 0n]);
    assert.deepEqual(fixed(await wallet(alice)), before);
    assert.equal((await ownerOrder(bo, makerKey)).held, btc);
  }

  const preview = await as(alice, 'spot_quote', BTC, BUY, 2n * btc, limit);
  assert.deepEqual([preview.code, preview.gross, preview.held, preview.held_asset],
    [0, 202_000_000n, 202_202_000n, USD]);
  const buy = ['order', BTC, buyerKey, BUY, 2n * btc, limit, LIMIT, 0n];
  assert.equal(await as(alice, ...buy), 0);
  assert.equal(await as(alice, ...buy), 0);
  assert.equal(await as(alice, 'order', BTC, buyerKey, BUY, btc, limit, LIMIT, 0n), 10);
  assert.equal(await as(alice, 'prepare_pull', BTC, btc, buyerKey, await deadline(pic)), 10);
  const taken = await ownerOrder(alice, buyerKey), sold = await ownerOrder(bo, makerKey);
  assert.deepEqual([taken.status, taken.filled, taken.remaining, taken.held, taken.gross, taken.fee],
    [1, btc, btc, 101_101_000n, 100_000_000n, 100_000n]);
  assert.deepEqual([sold.status, sold.filled, sold.remaining, sold.held, sold.gross, sold.fee],
    [2, btc, 0n, 0n, 100_000_000n, 50_000n]);
  assert.deepEqual((await book(guest)).bids.map(row => [row.price, row.amount]), [[limit, btc]]);
  assert.equal((await book(guest)).fills.length, 0);
  for (const [who, key, maker, fee] of [[alice, buyerKey, false, 100_000n], [bo, makerKey, true, 50_000n]]) {
    const fills = (await book(who)).fills;
    assert.equal(fills.length, 1);
    const [f] = fills;
    assert.deepEqual([f.key, f.maker, f.amount, f.price, f.fee], [key, maker, btc, ask, fee]);
  }
  const buyerCash = await balance(alice, USD);
  assert.deepEqual([buyerCash.free, buyerCash.held], [48_799_000n, 101_101_000n]);
  assert.equal((await balance(alice, BTC)).free, btc);
  assert.equal((await balance(bo, USD)).free, 99_950_000n);
  assert.equal(total(await balance(bo, BTC)), 0n);
  assert.equal(await as(alice, 'prepare_withdraw', USD, 50_000_000n, 311n, await deadline(pic)), 6);
  assert.equal(await as(bo, 'cancel', makerKey), 13);
  await reconcile(ctx, 150_000n);

  // Operators may stop new risk. Users retain cancellation and exit access.
  assert.equal(await ctx.admin('pause', true), 0);
  assert.equal((await wallet(alice)).paused, true);
  assert.equal(await as(alice, 'prepare_pull', BTC, btc, 312n, await deadline(pic)), 3);
  assert.equal(await as(bo, 'order', BTC, 313n, BUY, btc, limit, IOC, 0n), 3);
  assert.equal(await as(alice, 'cancel', buyerKey), 0);
  assert.equal(await as(alice, 'cancel', buyerKey), 0);
  const cancelled = await ownerOrder(alice, buyerKey);
  assert.deepEqual([cancelled.status, cancelled.filled, cancelled.held], [3, btc, 0n]);
  assert.equal((await balance(alice, USD)).free, 149_900_000n);
  assert.deepEqual((await book(alice)).bids, []);
}

async function cancelPayout(ctx) {
  const {as, pic, balance, ledgers, status} = ctx;
  const before = await balance(alice, BTC), key = 401n;
  const args = ['prepare_withdraw', BTC, 20_000_000n, key, await deadline(pic)];
  const count = (await ledgers[BTC].blocks()).length;
  assert.equal(await as(alice, ...args), 0);
  const held = await balance(alice, BTC);
  assert.equal(held.locked, 20_000_010n);
  assert.equal(held.free, before.free - held.locked);
  assert.notEqual(await as(bo, 'cancel_transfer', key), 0);
  assert.notEqual(await as(bo, 'execute_transfer', key), 0);
  assert.deepEqual(await balance(alice, BTC), held);
  assert.equal(await as(alice, 'cancel_transfer', key), 0);
  assert.equal((await status(alice, key)).status, CANCELLED);
  assert.notEqual(await as(alice, 'execute_transfer', key), 0);
  assert.deepEqual(await balance(alice, BTC), before);
  assert.equal((await ledgers[BTC].blocks()).length, count);
}

async function withdraw(ctx, who, asset, amount, key) {
  const {as, balance, pic, ledgers, settle, status, canisterId} = ctx;
  const l = ledgers[asset];
  const before = await balance(who, asset);
  const prior = await l.balance(who);
  const reserve = await l.reserve();
  const expires = await deadline(pic);
  const args = ['prepare_withdraw', asset, amount, key, expires];
  assert.equal(await as(who, ...args), 0);
  const prepared = await status(who, key);
  assert.deepEqual([prepared.status, prepared.kind, prepared.fee], [PREPARED, 2, l.fee]);
  assert.equal(await as(who, ...args), 0);
  assert.equal(await as(who, 'prepare_withdraw', asset, amount - 1n, key, expires), 10);
  const locked = await balance(who, asset);
  assert.equal(locked.locked, amount + l.fee);
  assert.equal(locked.free + locked.locked, before.free);
  assert.equal(await l.reserve(), reserve);
  assert.equal(await l.balance(who), prior);
  const audit = await ctx.admin('reserves', asset);
  assert.equal(audit.locked, amount + l.fee);
  assert.equal(audit.exact, true);
  if (asset === BTC) {
    // A deliberately stopped local peer supplies a transport error. The owner
    // must keep the original debit locked until a dated retry settles it.
    const peer = {canisterId: l.canisterId, sender: ctx.sender};
    await pic.stopCanister(peer);
    try {
      assert.equal(await as(who, 'execute_transfer', key), 16);
      assert.equal((await status(who, key)).status, 3);
      assert.equal(await as(who, 'cancel_transfer', key), 9);
      assert.deepEqual(await balance(who, asset), locked);
    } finally {
      await pic.startCanister(peer);
    }
    assert.equal(await as(who, 'reconcile', key, 0n), 15);
    assert.deepEqual(await balance(who, asset), locked);
    assert.equal(await l.reserve(), reserve);
  }
  assert.equal(await as(who, 'execute_transfer', key), 0);
  const receipt = await settle(who, key);
  assert.equal(receipt.created, prepared.created);
  assert.equal(receipt.attempts, asset === BTC ? 2 : 1);
  await checkReceipt(l, receipt.block, {
    from: canisterId, to: who, amount, key, pull: false, created: prepared.created,
  });
  const blocks = await l.blocks();
  assert.equal(await as(who, 'execute_transfer', key), 0);
  await pic.tick(4);
  assert.equal((await l.blocks()).length, blocks.length);
  assert.deepEqual(await status(who, key), receipt);
  assert.equal(await l.balance(who), prior + amount);
  assert.equal(await l.reserve(), reserve - amount - l.fee);
  const after = await balance(who, asset);
  assert.equal(after.locked, 0n);
  assert.equal(after.free, before.free - amount - l.fee);
}

export async function seed(ctx) {
  const app = client({...ctx, ledgers: await installLedgers(ctx, [], SOL)});
  const {ledgers, as, admin, balance} = app;
  await provision(app);
  await reconcile(app);
  // One identical caller key can be used by two distinct owners. Amounts
  // deliberately retain native precision, including a sub-e8 ckETH tail.
  const quote = await pull(app, alice, USD, 250_000_000n, 101n);
  await pull(app, bo, BTC, 100_000_000n, 101n);
  await pull(app, alice, ETH, 1_000_000_000_000_000_001n, 103n);
  await pull(app, alice, ICP, 100_000_001n, 104n);
  await pull(app, alice, SOL, 1_000_000_001n, 105n);
  await push(app, quote);
  await refusedPull(app);
  await reconcile(app);
  for (const ledger of ledgers.slice(1)) {
    const quote = await as(guest, 'spot_quote', ledger.asset, BUY, ledger.unit, ask);
    assert.deepEqual([quote.code, quote.gross, quote.held, quote.maker_fee, quote.taker_fee,
      quote.vault, quote.treasury], [0, 100_000_000n, 100_100_000n, 50_000n, 100_000n, 75_000n, 75_000n]);
  }
  await trade(app);
  await cancelPayout(app);
  // Empty the buyer's newly acquired base and the seller's quote proceeds.
  // Reserve the entire ledger fee before sending a payout, even when paused.
  assert.equal(await as(alice, 'prepare_withdraw', BTC, 100_000_000n, 408n, await deadline(ctx.pic)), 6);
  await withdraw(app, alice, BTC, 100_000_000n - ledgers[BTC].fee, 402n);
  await withdraw(app, bo, USD, 99_950_000n - ledgers[USD].fee, 403n);
  assert.equal(total(await balance(alice, BTC)), 0n);
  assert.equal(total(await balance(bo, USD)), 0n);
  assert.equal(await ledgers[BTC].reserve(), 0n);
  assert.equal(await ledgers[USD].reserve(), 150_050_000n);
  assert.equal(await admin('pause', false), 0);
  const audits = await reconcile(app, 150_000n);
  return {ledgers, audits};
}

// Optional KEEP rehearsal. Use the original Wire client to read the upgraded
// state and a fresh client to exercise a replay without a second payout.
export async function verify(ctx) {
  const {ledgers, audits} = ctx.state;
  const old = client({...ctx, ledgers});
  const app = client({...ctx, ledgers}, ctx.current);
  assert.deepEqual(await reconcile(old, 150_000n), audits);
  for (const [who, key, asset] of [[alice, 402n, BTC], [bo, 403n, USD]]) {
    const before = await old.status(who, key);
    const count = (await ledgers[asset].blocks()).length;
    assert.equal(await app.as(who, 'execute_transfer', key), 0);
    await ctx.pic.tick(4);
    assert.deepEqual(await app.status(who, key), before);
    assert.equal((await ledgers[asset].blocks()).length, count);
  }
  assert.deepEqual(await reconcile(app, 150_000n), audits);
  return 'Five reserves, caller receipts and payout deduplication survive KEEP.';
}
