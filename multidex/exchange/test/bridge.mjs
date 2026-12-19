// Populate the blocked release, or reopen a candidate with retired receipts.
// From exchange/ with the local ledger setup described in test/ICRC.md:
//   cdk-rsx upgrade rehearse --baseline artifacts/release/exchange.manifest.json \
//     --candidate "$candidate" --scenario test/bridge.mjs --output "$(mktemp -d)/bridge.json"
// Repeat with --baseline "$candidate" to exercise the same-image restart.
import assert from 'node:assert/strict';
import {alice, bo, cy, account, checkReceipt, installLedgers, memo, nowNs} from './ledgers.mjs';

const RELEASE = 'c79849ad68e23f2011acf8b873aad4ed839252dbfdb70386a9b7d62807e34784';
const USD = 0, PREPARED = 1, SENT = 2, UNKNOWN = 3, PAID = 4, CANCELLED = 6, ABSENT = 7;
const uncertainKey = 2n, firstTailKey = 55n;
const deadline = async pic => (await nowNs(pic)) + 60_000_000_000n;
const fixed = ({now, ...saved}) => saved;

export function args() { return [null]; }

function client(ctx, image, usd) {
  const as = (who, ...args) => ctx.callAs(who, image, ...args);
  const admin = (...args) => ctx.call(image, ...args);
  const wallet = who => as(who, 'wallet');
  const account = async who => (await wallet(who)).assets[USD];
  const status = (who, key) => as(who, 'transfer_status', key);
  const prepare = (who, key, amount, expires) => as(who, 'prepare_withdraw', USD, amount, key, expires);
  const snapshot = async () => {
    const rows = [];
    for (const who of [alice, bo]) {
      rows.push({wallet: fixed(await wallet(who)), transfers: await as(who, 'my_transfers')});
    }
    return rows;
  };
  return {...ctx, usd, as, admin, account, status, prepare, snapshot};
}

// Freeze mutations while comparing the two private wallets, the replicated
// exchange audit, the independent ICRC reserve and both external accounts.
async function audit(app, aFree, bFree, unresolved = 0) {
  const {usd, account, admin} = app;
  const a = await account(alice), b = await account(bo);
  const lock = unresolved ? usd.unit : 0n;
  const expected = aFree + bFree + lock;
  assert.deepEqual([a.free, a.held, a.locked, b.free, b.held, b.locked],
    [aFree, 0n, lock, bFree, 0n, 0n]);
  assert.deepEqual(Buffer.from(a.ledger), Buffer.from(usd.canisterId.toUint8Array()));
  const report = await admin('reserves', USD);
  assert.deepEqual([report.valid, report.exact, report.actual, report.liabilities, report.unresolved,
    report.pending_pushes, report.fees, report.locked], [true, true, expected, expected, unresolved, 0, 0n, lock]);
  assert.equal(await usd.reserve(), expected);
  assert.equal(await usd.balance(alice) + await usd.balance(bo) + expected, await usd.actor.icrc1_total_supply());
  return report;
}

export async function seed(ctx) {
  const reopen = ctx.baseline.wasmSha256 !== RELEASE;
  if (reopen) assert.ok(ctx.baseline.wire.recover_transfer, 'expected release or recovery candidate');
  const [usd] = await installLedgers(ctx);
  const app = client(ctx, ctx.baseline, usd);
  const {admin, as, pic, sender, status, prepare} = app;
  const five = 5n * usd.unit, pay = usd.unit - usd.fee;
  assert.equal(await admin('configure', USD, usd.canisterId.toUint8Array()), 0);
  for (const who of [alice, bo]) {
    const amount = reopen && who === bo ? five + usd.unit : five;
    const block = await usd.push(who, amount, 1n);
    assert.equal(await as(who, 'claim_push', USD, amount, 1n, block), 0);
    await checkReceipt(usd, block, {from: who, to: ctx.canisterId, amount, key: 1n});
  }
  assert.equal(await prepare(alice, uncertainKey, pay, await deadline(pic)), 0);
  const peer = {canisterId: usd.canisterId, sender};
  await pic.stopCanister(peer);
  try {
    assert.equal(await as(alice, 'execute_transfer', uncertainKey), 16);
    assert.equal((await status(alice, uncertainKey)).status, UNKNOWN);
    await pic.advanceTime(61_000);
    await pic.tick(2);
  } finally {
    await pic.startCanister(peer);
  }
  // Extend the ledger beyond two evidence pages without using an exchange
  // transfer row. All of these transactions belong to a different sender.
  for (let k = 101n; k <= 116n; k++) {
    const sent = await usd.as(bo).icrc1_transfer({
      from_subaccount: [], to: account(alice), amount: 1n, fee: [usd.fee],
      created_at_time: [await nowNs(pic)], memo: [memo(k)],
    });
    assert.ok('Ok' in sent);
  }
  const prefix = await usd.blocks();
  assert.ok(prefix.length > 16);
  assert.equal(await as(alice, 'execute_transfer', uncertainKey), 12);
  assert.equal(await as(alice, 'cancel_transfer', uncertainKey), 9);
  assert.equal(await as(alice, 'reconcile', uncertainKey, prefix.at(-1).id), 15);

  // The two pushes and Alice's disputed send occupy three ordinary rows.
  // Fill the other 45. Bo's next cancellation consumes the reserved exit.
  const expires = await deadline(pic);
  for (let key = 10n; key <= firstTailKey; key++) {
    assert.equal(await prepare(bo, key, pay, expires), 0);
    assert.equal(await as(bo, 'cancel_transfer', key), 0);
  }
  let tailKey = firstTailKey;
  const retired = [];
  assert.equal((await status(bo, tailKey)).status, CANCELLED);
  if (reopen) {
    // Archive a cancellation and a confirmed payment before reboot. The
    // replacement cancellation leaves Bo with the same balance as the release.
    retired.push(await status(bo, tailKey));
    await withdraw(app, bo, ++tailKey, usd.unit, five - usd.unit, 1);
    retired.push(await status(bo, tailKey));
    assert.equal(await prepare(bo, ++tailKey, pay, expires), 0);
    assert.equal(await as(bo, 'cancel_transfer', tailKey), 0);
    await rejectStale(app, retired);
  } else {
    assert.equal(await prepare(bo, tailKey + 1n, five - usd.fee, expires), 7);
  }
  const startingBlocks = await usd.blocks();
  assert.equal(startingBlocks.length, prefix.length + Number(reopen));
  assert.deepEqual(startingBlocks.slice(0, prefix.length), prefix);
  const external = [await usd.balance(alice), await usd.balance(bo)];
  const saved = await app.snapshot();
  assert.deepEqual(saved.map(s => s.transfers.length), [2, 47]);
  let cursor;
  if (reopen) {
    await waitForEvidence(app, saved);
    assert.equal(await as(alice, 'recover_transfer', uncertainKey), 17);
    cursor = await as(alice, 'recovery_progress', uncertainKey);
    assert.deepEqual([cursor.next, cursor.tip], [8n, BigInt(startingBlocks.length)]);
    assert.deepEqual(await app.snapshot(), saved);
  }
  const before = await audit(app, five - usd.unit, five, 1);
  assert.deepEqual(await usd.blocks(), startingBlocks);
  assert.deepEqual([await usd.balance(alice), await usd.balance(bo)], external);
  const pause = await admin('set_dispatch_paused', true);
  assert.deepEqual([pause.paused, pause.pending_call_callbacks, pause.pending_timer_callbacks], [true, 0n, 0]);
  return {usd, saved, before, startingBlocks, external, reopen, retired, tailKey, cursor};
}

async function withdraw(app, who, key, gross, otherFree, unresolved = 0) {
  const {usd, as, status, account, prepare, pic, canisterId} = app;
  const before = await account(who);
  const external = await usd.balance(who);
  const blocks = await usd.blocks();
  const amount = gross - usd.fee;
  const expires = await deadline(pic);
  assert.equal(await prepare(who, key, amount, expires), 0);
  const row = await status(who, key);
  assert.deepEqual([row.status, row.attempts, row.amount, row.fee, row.expires],
    [PREPARED, 0, amount, usd.fee, expires]);
  assert.equal(await prepare(who, key, amount, expires), 0);
  assert.equal(await prepare(who, key, amount - 1n, expires), 10);
  const locked = await account(who);
  assert.deepEqual([locked.free, locked.locked], [before.free - gross, gross]);
  if (before.free >= 2n * gross) {
    // Reclamation is only for terminal exits. Even a funded successor must wait.
    assert.notEqual(await prepare(who, key + 1n, amount, expires), 0);
    assert.deepEqual(await account(who), locked);
  }
  assert.equal(await as(who, 'execute_transfer', key), 0);
  let paid = await status(who, key);
  for (let i = 0; i < 50 && paid.status === SENT; i++) {
    await pic.tick(2);
    paid = await status(who, key);
  }
  const block = BigInt(blocks.length);
  assert.deepEqual({...paid}, {...row, status: PAID, block, attempts: 1});
  await checkReceipt(usd, block, {from: canisterId, to: who, key, amount, created: row.created});
  assert.equal(await as(who, 'execute_transfer', key), 0);
  await pic.tick(4);
  assert.equal((await usd.blocks()).length, blocks.length + 1);
  assert.equal(await usd.balance(who), external + amount);
  assert.deepEqual(await status(who, key), paid);
  const left = before.free - gross;
  await audit(app, who === alice ? left : otherFree, who === bo ? left : otherFree, unresolved);
}

async function rejectStale(app, receipts) {
  const {usd, as, prepare, status, snapshot} = app;
  const before = await snapshot();
  const blocks = await usd.blocks();
  for (const row of receipts) {
    const {key, amount, expires} = row;
    assert.ok(!before[1].transfers.some(t => t.key === key), 'expected a retired receipt');
    assert.equal((await status(alice, key)).status, 0, 'retired key must be owner-scoped');
    assert.deepEqual(await status(bo, key), row);
    assert.equal(await prepare(bo, key, amount, expires), 0, 'retry archived preparation ' + key);
    assert.equal(await prepare(bo, key, amount - 1n, expires), 10, 'changed archived intent ' + key);
    const execution = await as(bo, 'execute_transfer', key);
    if (row.status === PAID) assert.equal(execution, 0);
    else assert.notEqual(execution, 0);
    assert.deepEqual(await status(bo, key), row);
  }
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await usd.blocks(), blocks);
}

async function waitForEvidence({as, snapshot, pic}, saved) {
  const idle = await as(alice, 'recovery_progress', uncertainKey);
  assert.deepEqual([idle.next, idle.tip], [0n, 0n]);
  assert.equal(await as(alice, 'recover_transfer', uncertainKey), 12,
    'an expired intent alone cannot release custody');
  assert.deepEqual(await snapshot(), saved);
  await pic.advanceTime(25 * 60 * 60 * 1000);
  await pic.tick(2);
  assert.notEqual(await as(cy, 'recover_transfer', uncertainKey), 0);
  assert.deepEqual(await as(alice, 'recovery_progress', uncertainKey), idle);
}

async function recover(app, original) {
  const {usd, as, status, pic, state} = app;
  const five = 5n * usd.unit;
  const proof = () => as(alice, 'recovery_progress', uncertainKey);
  const retry = () => as(alice, 'recover_transfer', uncertainKey);
  if (state.reopen) {
    assert.deepEqual(await proof(), state.cursor, 'KEEP lost the partial recovery');
    const other = await as(bo, 'recovery_progress', uncertainKey);
    assert.deepEqual([other.next, other.tip], [0n, 0n]);
  } else {
    await waitForEvidence(app, state.saved);
  }
  const end = BigInt(state.startingBlocks.length);
  for (let expected = (state.cursor?.next ?? 0n) + 8n; expected < end; expected += 8n) {
    assert.equal(await retry(), 17);
    const {next, tip} = await proof();
    assert.deepEqual([next, tip], [expected, end], 'ordered evidence scan');
    assert.equal((await original.status(alice, uncertainKey)).status, UNKNOWN);
    await audit(app, five - usd.unit, five, 1);
  }
  assert.equal(await retry(), 0);
  let row = await status(alice, uncertainKey);
  for (let i = 0; i < 50 && row.status !== ABSENT; i++) {
    await pic.tick(2);
    row = await status(alice, uncertainKey);
  }
  const old = state.saved[0].transfers.find(t => t.key === uncertainKey);
  assert.deepEqual({...row}, {...old, status: ABSENT});
  const idle = await proof();
  assert.deepEqual([idle.next, idle.tip], [0n, 0n]);
  assert.deepEqual(await original.status(alice, uncertainKey), row);
  assert.notEqual(await original.as(alice, 'execute_transfer', uncertainKey), 0);
  await audit(original, five, five);
  assert.deepEqual(await usd.blocks(), state.startingBlocks);
  assert.deepEqual([await usd.balance(alice), await usd.balance(bo)], state.external);
}

export async function verify(ctx) {
  assert.equal(ctx.step, 1);
  assert.notEqual(ctx.current.wasmSha256, RELEASE, 'this rehearsal requires the changed candidate');
  const {usd, saved, before, startingBlocks, external, reopen, retired, tailKey} = ctx.state;
  assert.equal(ctx.current.wasmSha256 === ctx.baseline.wasmSha256, reopen, 'unexpected candidate');
  const original = client(ctx, ctx.baseline, usd);
  const app = client(ctx, ctx.current, usd);
  const {unit, fee} = usd;
  const five = 5n * unit;
  assert.deepEqual(await original.snapshot(), saved, 'the baseline client can read all retained rows');
  assert.deepEqual(await app.snapshot(), saved);
  assert.deepEqual(await audit(original, five - unit, five, 1), before);
  if (reopen) await rejectStale(app, retired);
  await recover(app, original);

  const firstExit = tailKey + 1n;
  const cancelled = saved[1].transfers.find(t => t.key === tailKey);
  assert.equal(cancelled.status, CANCELLED);
  await withdraw(app, bo, firstExit, unit, five);
  const firstReceipt = await original.status(bo, firstExit);
  await rejectStale(original, [cancelled]);
  await withdraw(original, bo, firstExit + 1n, unit, five);
  await rejectStale(app, [cancelled, firstReceipt]);
  await withdraw(app, bo, firstExit + 2n, 3n * unit, five);
  await withdraw(original, alice, 3n, unit, 0n);
  await withdraw(app, alice, 4n, 4n * unit, 0n);

  await rejectStale(app, [...retired, cancelled, firstReceipt]);
  assert.deepEqual((await app.snapshot()).map(s => s.transfers.length), [3, 47]);
  assert.equal((await usd.blocks()).length, startingBlocks.length + 5);
  assert.equal(await usd.balance(alice), external[0] + five - 2n * fee);
  assert.equal(await usd.balance(bo), external[1] + five - 3n * fee);
  await audit(original, 0n, 0n);
  if (reopen) return 'Same-image KEEP preserved retired receipts, a full ordinary table and an unpaid lock. Recovery and five verified payouts emptied both accounts without reusing an old intent.';
  return 'Changed-image KEEP preserved the full ordinary table and both blocked exits. Evidence released the unpaid lock and five verified payouts emptied both accounts without reusing an old intent.';
}
