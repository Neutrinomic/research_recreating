// Local KEEP from artifacts/rollover to artifacts/accounts, followed by a
// second KEEP on profiles. Profile activity must never spend a custody key.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, DAY = 86_400_000;
const dana = identity(42), guest = Principal.anonymous();
const owners = [alice, bo, cy, dana];
const credit = 5_000_000n, cash = 20_000_000n, lock = 1_000_000n, held = 90_090n;
const bid = ['order', BTC, 903n, 0, 100_000n, 9_000_000_000n, 0, 0n];
const local = ['ckBTC', ['ckBTC', 'ICP']], saved = ['ckETH', ['ckETH', 'ckBTC', 'ICP']];
const other = ['ckSOL', ['ckSOL', 'ckUSDC']];
const client = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const histories = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const owner = (row, who) => assert.deepEqual([...row.owner], [...who.toUint8Array()]);

async function drain(ctx, image) {
  const d = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([d.paused, d.pending_call_callbacks, d.pending_timer_callbacks], [true, 0n, 0]);
}

// Separate profile readiness from seat allocation and today's balance.
// Alice has spent her credit, Bo only prepared, Cy still has collateral
// and Dana must never acquire a seat just by opening a profile.
async function custody(ctx, image, s) {
  const as = client(ctx, image), rows = [];
  for (const who of owners) {
    const snapshot = await as(who, 'account_snapshot');
    const {now, ...wallet} = snapshot.wallet.wallet;
    owner(snapshot, who);
    assert.equal(wallet.member, who !== dana);
    assert.equal(snapshot.revision, who === dana ? 0n : s.revision);
    const balance = s.ledgers.map(() => [0n, 0n, 0n]);
    if (who === cy) balance[USD] = [cash - lock - held, held, lock];
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]), balance);
    const receipts = snapshot.inbox.map(r => r.receipt);
    assert.deepEqual(await as(who, 'my_transfers'), receipts);
    const expected = who === alice ? [[902n, 2, 4], [901n, 3, 4]]
      : who === bo ? [[901n, 1, 1]] : who === cy ? [[902n, 2, 1], [901n, 3, 4]] : [];
    assert.deepEqual(receipts.map(r => [r.key, r.kind, r.status]), expected);
    const [order] = await as(who, 'order_status', [903n]);
    if (who === cy) {
      const {id, key, status, held: reserve} = order.some.order;
      assert.deepEqual([id, key, status, reserve], [1n, 903n, 1, held]);
      assert.deepEqual(snapshot.markets[0].orders, [order.some.order]);
    } else assert.equal(order, null);
    rows.push({...snapshot, wallet: {...snapshot.wallet, wallet}});
  }
  for (const l of s.ledgers) {
    const total = l.asset === USD ? cash : 0n;
    const r = await ctx.call(image, 'reserve_status', l.asset);
    assert.deepEqual([r.revision, r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.fees, r.locked],
      [s.revision, true, true, false, total, total, 0n, l.asset === USD ? lock : 0n]);
    assert.equal(await l.reserve(), total);
    const outside = await Promise.all([alice, bo, cy].map(who => l.balance(who)));
    assert.deepEqual(outside, [
      l.initial - (l.asset === USD ? 2n * l.fee : 0n), l.initial,
      l.asset === USD ? l.initial - cash - l.fee : l.asset === BTC ? l.initial : 0n,
    ]);
    assert.equal(await l.actor.icrc1_total_supply(), outside.reduce((a, b) => a + b, total));
  }
  assert.deepEqual(await histories(s.ledgers), s.blocks);
  return rows;
}

async function replay(ctx, image, s) {
  const as = client(ctx, image);
  assert.equal(await as(alice, 'claim_push', USD, credit, 901n, s.deposit), 0);
  assert.equal(await as(alice, 'execute_transfer', 902n), 0);
  assert.equal(await as(alice, 'reconcile', 902n, s.paid.block), 0);
  assert.deepEqual(await as(alice, 'transfer_status', 902n), s.paid);
  assert.equal(await as(bo, 'prepare_pull', USD, credit, 901n, s.until), 0);
  assert.equal(await as(bo, 'prepare_pull', USD, credit + 1n, 901n, s.until), 10);
  assert.equal(await as(cy, ...bid), 0);
  assert.deepEqual(await custody(ctx, image, s), s.accounts);
}

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx, as = client(ctx, baseline);
  assert.ok(baseline.wire.account_archive && !baseline.wire.open_profile);
  const ledgers = await installLedgers(ctx, [cy]), [usd] = ledgers;
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  async function fund(who, amount) {
    const block = await usd.push(who, amount, 901n);
    await checkReceipt(usd, block, {from: who, to: canisterId, key: 901n, amount});
    assert.equal(await as(who, 'claim_push', USD, amount, 901n, block), 0);
    return block;
  }
  const deposit = await fund(alice, credit), until = await nowNs(pic) + 600_000_000_000n;
  const prepare = (who, debit) => as(who, 'prepare_withdraw', USD, debit - usd.fee, 902n, until);
  assert.equal(await prepare(alice, credit), 0);
  const index = BigInt((await usd.blocks()).length);
  assert.equal(await as(alice, 'execute_transfer', 902n), 0);
  let paid = await as(alice, 'transfer_status', 902n);
  for (let i = 0; i < 50 && paid.status === 2; i++) {
    await pic.tick(2);
    paid = await as(alice, 'transfer_status', 902n);
  }
  assert.deepEqual([paid.status, paid.attempts, paid.block, paid.amount, paid.fee], [4, 1, index, credit - usd.fee, usd.fee]);
  await checkReceipt(usd, index, {from: canisterId, to: alice, key: 902n, amount: paid.amount, created: paid.created});
  assert.equal(await as(bo, 'prepare_pull', USD, credit, 901n, until), 0);
  await fund(cy, cash);
  assert.equal(await as(cy, ...bid), 0);
  assert.equal(await prepare(cy, lock), 0);
  const revision = (await as(alice, 'account_snapshot')).revision;
  const s = {ledgers, deposit, paid, until, revision, blocks: await histories(ledgers)};
  s.accounts = await custody(ctx, baseline, s);
  await drain(ctx, baseline);
  return s;
}

async function missing(as, who, promoted) {
  const row = await as(who, 'my_profile');
  owner(row, who);
  assert.deepEqual([row.code, row.promoted, row.username, row.last, row.recent], [8, promoted, '', '', []]);
}

async function unauthorized(as) {
  for (const args of [['my_profile'], ['open_profile', ...local], ['save_preferences', 0n, ...local], ['regenerate_name', 0n]]) {
    const row = await as(guest, ...args);
    assert.deepEqual([row.code, row.username, row.last, row.recent], [1, '', '', []]);
  }
}

function checkName(row) {
  assert.match(row.username, /^[A-Za-z]+-[A-Za-z]+-[0-9]{2,4}$/);
  assert.ok(Number(row.username.split('-')[2]) >= 10);
  assert.ok(row.short_id.length > 0 && row.created_ns > 0n && row.revision > 0n);
}

async function open(as, who, promoted, prefs) {
  const row = await as(who, 'open_profile', ...prefs);
  owner(row, who);
  checkName(row);
  assert.deepEqual([row.code, row.promoted, row.changes, row.last, row.recent], [0, promoted, 0, ...prefs]);
  assert.deepEqual(await as(who, 'my_profile'), row);
  return row;
}

async function denied(as, who, before, code, ...request) {
  assert.deepEqual({...await as(who, ...request)}, {...before, code});
  assert.deepEqual(await as(who, 'my_profile'), before);
}

async function rename(as, before) {
  const after = await as(alice, 'regenerate_name', before.revision);
  checkName(after);
  assert.notEqual(after.username, before.username);
  assert.ok(after.revision > before.revision);
  assert.deepEqual({...after}, {...before, username: after.username, changes: before.changes + 1, revision: after.revision});
  assert.deepEqual(await as(alice, 'my_profile'), after);
  return after;
}

export async function verify(ctx) {
  const {current, previous, baseline, pic, state: s, step} = ctx;
  const as = client(ctx, current);
  assert.ok(current.wire.open_profile && current.wire.my_profile && current.wire.regenerate_name && current.wire.save_preferences);
  for (const image of [baseline, current]) assert.deepEqual(await custody(ctx, image, s), s.accounts);
  await unauthorized(as);
  if (step === 1) {
    assert.notEqual(current.wasmSha256, previous.wasmSha256);
    // Nothing has replayed the old payment yet. Readiness must follow
    // evidence retained on v3 even when the wallet is now empty.
    for (const who of owners) await missing(as, who, who === alice || who === cy);
    assert.equal((await as(dana, 'regenerate_name', 0n)).code, 8);
    assert.equal((await as(dana, 'save_preferences', 0n, ...local)).code, 8);
    const first = await open(as, alice, true, local);
    const draft = await open(as, bo, false, other);
    assert.notEqual(first.short_id, draft.short_id);
    assert.deepEqual(await as(alice, 'open_profile', ...other), first);
    const updated = await as(alice, 'save_preferences', first.revision, ...saved);
    assert.ok(updated.revision > first.revision);
    assert.deepEqual({...updated}, {...first, revision: updated.revision, last: saved[0], recent: saved[1]});
    await denied(as, alice, updated, 10, 'save_preferences', first.revision, ...saved);
    await denied(as, alice, updated, 10, 'regenerate_name', first.revision);
    for (const prefs of [['x'.repeat(33), []], ['ICP', ['x'.repeat(33)]], ['ICP', Array(9).fill('ICP')]]) {
      await denied(as, alice, updated, 5, 'save_preferences', updated.revision, ...prefs);
    }
    const renamed = await rename(as, updated);
    assert.deepEqual(await as(bo, 'my_profile'), draft);
    const idle = await open(as, dana, false, local);
    assert.equal(new Set([renamed, draft, idle].map(p => p.short_id)).size, 3);
    await missing(as, cy, true);
    s.profiles = {renamed, draft, idle, requested: updated.revision};
    await replay(ctx, baseline, s);
    assert.deepEqual(await custody(ctx, current, s), s.accounts);
    await drain(ctx, current);
    return 'Changed-image KEEP recognized Alice after a full withdrawal and kept Bo unpromoted after preparation. Opening, saving preferences and renaming left custody unchanged.';
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  const {renamed, draft, idle, requested} = s.profiles;
  for (const [who, row] of [[alice, renamed], [bo, draft], [dana, idle]]) {
    assert.deepEqual(await as(who, 'my_profile'), row);
  }
  await missing(as, cy, true);
  // A retry after losing the previous reply cannot consume a second rename.
  await denied(as, alice, renamed, 10, 'regenerate_name', requested);
  assert.deepEqual(await as(alice, 'open_profile', ...local), renamed);
  let last = renamed;
  for (let i = 1; i < 5; i++) last = await rename(as, last);
  await denied(as, alice, last, 13, 'regenerate_name', last.revision);
  await replay(ctx, current, s);

  // Reading Dana's profile does not renew it. Opening Bo's does, without
  // replacing his settings, promoting his seat or advancing his revision.
  const advance = async ms => { await pic.advanceTime(ms); await pic.tick(2); };
  await advance(4 * DAY);
  assert.deepEqual(await as(dana, 'my_profile'), idle);
  assert.deepEqual(await as(bo, 'open_profile', ...local), draft);
  await advance(3 * DAY + 1000);
  assert.deepEqual(await as(alice, 'my_profile'), last);
  assert.deepEqual(await as(bo, 'my_profile'), draft);
  await missing(as, cy, true);
  await missing(as, dana, false);
  const reset = await open(as, dana, false, other);
  assert.ok(reset.created_ns > idle.created_ns);
  assert.deepEqual(await as(alice, 'my_profile'), last);
  for (const image of [baseline, current]) assert.deepEqual(await custody(ctx, image, s), s.accounts);
  return 'Same-image KEEP retained private names, IDs, revisions and preferences. Replay and rename limits held, only the idle draft expired and all five ledger histories matched.';
}
