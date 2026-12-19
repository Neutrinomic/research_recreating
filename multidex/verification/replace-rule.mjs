// R-10 local KEEP. The application build is the rule 1 baseline. Only the
// disposable rule 2 build requires a 2 ckUSDC tick for new replacements.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD = 0, BTC = 1, unit = 1_000_000n, lot = 100_000_000n;
const lock = 501_000n, payout = 910n;
const initial = 24n * unit + lock, increase = 25n * unit, other = 15n * unit;
const parents = [11n, 12n, 13n, 14n], successors = [21n, 22n, 23n, 24n];
const prices = [5n, 31n, 5n, 6n];
const bid = (key, price = 4n) => ['order', BTC, key, 0, lot, price * lot, 0, 0n];
const change = i => ['replace_order', parents[i], successors[i], lot, prices[i] * lot, 0n];
const result = code => ({code, cancelled: true, placed: code === 0});
const conflict = {code: 10, cancelled: false, placed: false};
const empty = key => ({code: 0, cancelled: false, placed: false, key, rule: 0, old_key: 0n,
  asset: 0, side: 0, amount: 0n, price: 0n, deadline_ns: 0n, revision: 0n, when_ns: 0n});
const call = (ctx, image) => (who, ...args) => ctx.callAs(who, image, ...args);
const heads = ledgers => Promise.all(ledgers.map(l => l.blocks()));
const clients = ctx => new Set([ctx.baseline, ctx.current ?? ctx.baseline]);

async function drain(ctx, image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image, 'set_dispatch_paused', true);
  assert.deepEqual([p.paused, p.pending_call_callbacks, p.pending_timer_callbacks], [true, 0n, 0]);
}

async function deposit(ctx, usd, who, key, amount) {
  const block = await usd.push(who, amount, key);
  await checkReceipt(usd, block, {from: who, to: ctx.canisterId, key, amount});
  assert.equal(await ctx.callAs(who, ctx.baseline, 'claim_push', USD, amount, key, block), 0);
}

async function oneBlock(s) {
  const rows = await s.ledgers[USD].blocks();
  assert.equal(rows.length, s.blocks[USD].length + 1);
  assert.deepEqual(rows.slice(0, -1), s.blocks[USD]);
  s.blocks[USD] = rows;
}

async function commit(ctx, image, s, rule, code, lost = false) {
  const as = call(ctx, image), i = s.saved.length;
  const command = change(i), [, old_key, key, amount, price, deadline_ns] = command;
  const start = await nowNs(ctx.pic);
  if (lost) {
    const wire = image.wire.replace_order;
    await ctx.pic.client.submitCall({canisterId: ctx.canisterId, sender: alice,
      method: wire.methodName, payload: wire.encodeRequest(command.slice(1))});
    await ctx.pic.tick(10); // intentionally leave this ingress reply uncollected
  } else {
    assert.deepEqual({...await as(alice, ...command)}, result(code));
  }
  const row = await as(alice, 'replacement_receipt', key);
  const {when_ns} = row;
  assert.ok(when_ns >= start && when_ns < await nowNs(ctx.pic) + 1_000_000n);
  const expected = {...result(code), key, rule, old_key, asset: BTC, side: 0, amount, price,
    deadline_ns, revision: ++s.rev, when_ns};
  assert.deepEqual({...row}, expected);
  s.saved.push({...row});
  await audit(ctx, image, s);
}

// Independently compute holds, cancelled parents, consecutive acceptance IDs,
// fees and reserves. Compare complete original receipts on every pass.
async function audit(ctx, image, s) {
  const n = s.saved.length;
  const held = s.saved.reduce((h, r, i) => h + (r.placed ? prices[i] * 1_001_000n : 0n),
                              BigInt(4 - n) * 4_004_000n);
  const locked = s.paid ? 0n : lock;
  const free = initial - lock + (s.funded ? increase : 0n) - held;
  const total = free + held + locked + other;
  for (const codec of clients(ctx)) {
    const as = call(ctx, codec);
    for (const [owner, wallet] of [[alice, [free, held, locked]], [bo, [other - 1_001_000n, 1_001_000n, 0n]]]) {
      const snap = await as(owner, 'account_snapshot');
      assert.equal(snap.revision, s.rev);
      assert.deepEqual(snap.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
        [wallet, ...Array.from({length: 4}, () => [0n, 0n, 0n])]);
      assert.deepEqual(await as(owner, 'my_fills', 0n, 20), []);
    }
    const tickets = await as(alice, 'order_status', [...parents, ...successors]);
    let id = 5n; // IDs 1..4 belong to the parents, 5 to Bo
    for (const [i, key] of successors.entries()) {
      assert.deepEqual({...tickets[i].some.order}, i < n ? {...s.parents[i], status: 3, held: 0n} : s.parents[i]);
      const row = tickets[i + 4]?.some?.order ?? null;
      if (s.saved[i]?.placed) {
        assert.deepEqual([row.id, row.key, row.status, row.held, row.filled, row.amount, row.price, row.deadline_ns],
          [++id, key, 1, prices[i] * 1_001_000n, 0n, lot, prices[i] * lot, 0n]);
        s.tickets[i] ??= {...row};
        assert.deepEqual({...row}, s.tickets[i]);
      } else assert.equal(row, null);
      assert.deepEqual({...await as(alice, 'replacement_receipt', key)}, s.saved[i] ?? empty(key));
      for (const who of [bo, cy]) assert.deepEqual({...await as(who, 'replacement_receipt', key)}, empty(key));
    }
    assert.deepEqual((await as(bo, 'order_status', [22n]))[0].some.order, s.other);
    assert.deepEqual(await as(alice, 'transfer_status', payout), s.paid ?? s.pending);
    assert.equal((await as(bo, 'transfer_status', payout)).status, 0);
  }
  for (const l of s.ledgers) {
    const amount = l.asset === USD ? total : 0n;
    const r = await ctx.call(image, 'reserve_status', l.asset);
    assert.deepEqual([r.revision, r.valid, r.exact, r.actual, r.liabilities, r.floor, r.fees, r.locked, r.unresolved],
      [s.rev, true, true, amount, amount, amount, 0n, l.asset === USD ? locked : 0n, 0]);
    assert.equal(await l.reserve(), amount);
    assert.equal(await l.actor.icrc1_total_supply(), amount + await l.balance(alice) + await l.balance(bo));
  }
  assert.deepEqual(await heads(s.ledgers), s.blocks);
}

async function replay(ctx, image, s) {
  for (const codec of clients(ctx)) {
    const as = call(ctx, codec);
    for (const [i, row] of s.saved.entries()) {
      const command = change(i);
      assert.deepEqual({...await as(alice, ...command)}, result(row.code));
      for (const [field, value] of [[1, 21n], [3, lot + 1n], [4, 8n * lot], [5, s.pending.expires]]) {
        const amended = command.with(field, value);
        assert.deepEqual({...await as(alice, ...amended)}, conflict);
      }
      if (!row.placed) {
        assert.equal(await as(alice, ...bid(row.key)), 10);
        assert.equal(await as(alice, 'prepare_withdraw', USD, unit, row.key, s.pending.expires), 10);
        assert.equal((await as(alice, 'create_pool', row.key, 'Separate review', false)).code, 10);
      }
    }
    assert.equal((await as(alice, 'account_snapshot')).revision, s.rev);
  }
  await audit(ctx, image, s);
}

export async function seed(ctx) {
  const {baseline, pic} = ctx, as = call(ctx, baseline);
  assert.ok(baseline.wire.replacement_receipt);
  const ledgers = await installLedgers(ctx), usd = ledgers[USD];
  assert.equal(ledgers.length, 5);
  for (const l of ledgers) assert.equal(await ctx.call(baseline, 'configure', l.asset, l.canisterId.toUint8Array()), 0);
  await deposit(ctx, usd, alice, 900n, initial);
  await deposit(ctx, usd, bo, 900n, other);
  assert.equal(await as(alice, 'prepare_withdraw', USD, lock - usd.fee, payout, await nowNs(pic) + 600_000_000_000n), 0);
  const pending = await as(alice, 'transfer_status', payout);
  assert.deepEqual([pending.status, pending.attempts, pending.amount, pending.fee], [1, 0, 500_000n, 1_000n]);
  for (const k of parents) assert.equal(await as(alice, ...bid(k)), 0);
  assert.equal(await as(bo, ...bid(22n, 1n)), 0);
  const original = (await as(alice, 'order_status', parents)).map(t => ({...t.some.order}));
  assert.deepEqual(original.map(t => [t.id, t.key, t.status, t.held, t.filled]),
    parents.map(k => [k - 10n, k, 1, 4_004_000n, 0n]));
  const rival = (await as(bo, 'order_status', [22n]))[0].some.order;
  assert.deepEqual([rival.key, rival.id, rival.status, rival.held], [22n, 5n, 1, 1_001_000n]);
  const rev = (await as(alice, 'account_snapshot')).revision;
  const s = {ledgers, blocks: await heads(ledgers), rev, pending, parents: original, other: rival, saved: [], tickets: {}};
  await audit(ctx, baseline, s);
  await commit(ctx, baseline, s, 1, 0);
  await commit(ctx, baseline, s, 1, 6, true);
  await drain(ctx, baseline);
  return s;
}

// Persist the actual decoded rows and the five ICRC-3 history lengths in the
// SDK report. The host validator rechecks both stages without live canisters.
function observations(s, detail) {
  const payment = s.paid ?? s.pending;
  return JSON.stringify({detail, decisions: s.saved, revision: s.rev,
    blocks: s.blocks.map(rows => rows.length), payout: payment.amount,
    status: payment.status, attempts: payment.attempts, block: payment.block},
    (_, v) => typeof v === 'bigint' ? String(v) : v);
}

export async function verify(ctx) {
  const {baseline, current, previous, step, state: s} = ctx;
  const old = call(ctx, baseline), now = call(ctx, current), usd = s.ledgers[USD];
  if (ctx.phase === 'rollback') {
    // The failed upgrade must preserve the maintenance pause. Explicitly
    // resume the original dispatcher for the reserve calls below.
    const stopped = await ctx.call(current, 'set_dispatch_paused', true);
    assert.deepEqual([stopped.pending_call_callbacks, stopped.pending_timer_callbacks], [0n, 0]);
    assert.equal((await ctx.call(current, 'set_dispatch_paused', false)).paused, false);
  }
  await audit(ctx, current, s);
  await replay(ctx, current, s);
  if (ctx.phase === 'rollback') {
    assert.equal(current.wasmSha256, baseline.wasmSha256);
    return observations(s, 'Compiler rejection preserved rule 1 success, refusal, payout lock and five ledger histories.');
  }

  const changed = current.wasmSha256 !== baseline.wasmSha256;
  if (step === 1) {
    await deposit(ctx, usd, alice, 901n, increase);
    await oneBlock(s);
    s.funded = true;
    ++s.rev;
    assert.ok((await old(alice, 'wallet')).assets[USD].free > 31_031_000n);
    await replay(ctx, current, s);
    // New parent, new key, exact economics of the earlier accepted bid.
    await commit(ctx, current, s, changed ? 2 : 1, changed ? 5 : 0);
    await commit(ctx, current, s, changed ? 2 : 1, 0);
    await replay(ctx, current, s);
    await drain(ctx, current);
    return observations(s, changed
      ? 'Rule 1 retained codes 0 and 6 after funding. Rule 2 cancelled and refused 5 with code 5, then accepted 6. Both clients rejected changed terms.'
      : 'Rule 1 retained codes 0 and 6 after funding. The unchanged rule accepted both 5 and 6. Both clients rejected changed terms.');
  }

  assert.equal(step, 2);
  assert.equal(current.wasmSha256, previous.wasmSha256);
  const before = await usd.balance(alice);
  assert.equal(await old(alice, 'execute_transfer', payout), 0);
  for (let n = 0; n < 50; n++) {
    await ctx.pic.tick(2);
    s.paid = await now(alice, 'transfer_status', payout);
    if (s.paid.status === 4) break;
    assert.equal(s.paid.status, 2);
  }
  const block = BigInt(s.blocks[USD].length);
  assert.deepEqual({...s.paid}, {...s.pending, status: 4, attempts: 1, block});
  assert.equal(await usd.balance(alice), before + lock - usd.fee);
  await checkReceipt(usd, block, {from: ctx.canisterId, to: alice, key: payout, amount: 500_000n, created: s.pending.created});
  assert.equal(await old(alice, 'execute_transfer', payout), 0);
  assert.equal(await now(alice, 'execute_transfer', payout), 0);
  await ctx.pic.tick(10);
  await oneBlock(s);
  s.rev += 2n;
  await replay(ctx, current, s);
  return observations(s, 'Repeated KEEP retained four receipts. Both clients replayed exact results. Alice received 500000 atoms once. Five ledger histories reconciled.');
}

export const rollback = verify;
