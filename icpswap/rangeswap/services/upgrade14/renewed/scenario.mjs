// Installed, registered C13 -> C14 KEEP on a disposable loopback PocketIC.
import {Assert} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {waitFor} from '../../../test/rehearse.mjs';
import {bytes, client} from '../../registry/test/wallet.mjs';
import {pocket} from '../../upgrades/pocket.mjs';
import {fixture} from '../fixture.mjs';
import {finish, pressure} from './pressure.mjs';
import {coordinator} from './target/client/coordinator.mjs';
import {releases, V6} from './target/client/images.mjs';
import {local, selection} from './target/client/local.mjs';
export {args} from '../fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const MAX = (1n << 64n) - 1n;
const hex = principal => Buffer.from(bytes(principal)).toString('hex');
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;
const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v);

// The coordinator normalizes principals to hex and nat64 values to strings.
// Use expected transaction slots from fixture admissions, independently of
// the order in which the settlement archive assigned its sequence numbers.
function collisions({business}, t, {alice, blocks}) {
  const account = owner => business.accounts.find(a => a.owner === hex(owner));
  const owner = account(alice), trader = account(t.trader);
  assert.deepEqual([owner.balances.high, owner.rows.length, owner.renewals.length],
    [String(MAX), 18, 2]);
  assert.deepEqual(owner.rows.map(r => r.transaction),
    [6, 7, ...Array.from({length:16}, (_, i) => 32769+i)]);
  assert.deepEqual(owner.rows.map(r => r.operation.status.id),
    ['1', '42', ...Array.from({length:16}, (_, i) => String(MAX-15n+BigInt(i)))]);
  const triple = [owner.rows[0], ...owner.renewals].sort((a,b) => a.transaction-b.transaction);
  assert.deepEqual(triple.map(({transaction, operation:{status:s}}) =>
    [transaction, s.id, s.route, s.zero_for_one, s.settled, s.funding.state, s.output.state]), [
    [6, '1', 4, true, true, 4, 0],
    [32785, '1', 7, true, true, 0, 4],
    [32786, '1', 7, false, true, 0, 5],
  ]);
  assert.deepEqual(triple.slice(1).map(r => r.operation.status.output.block),
    [{some:String(blocks[0])}, null]);
  const hold = trader.rows.find(r => r.transaction === 5).operation.status;
  assert.deepEqual([hold.id, hold.route, hold.output.state, hold.settled, trader.balances.reserved1],
    [String(t.hold.id), 5, 7, false, String(t.hold.amount)]);
  assert.deepEqual([business.receipts.state.completed, business.receipts.state.acknowledged,
    business.receipts.state.pending, business.receipts.open.length], [32785, 0, 32785, 1]);
  return {triple, hold};
}

async function upgrade(directory, ctx, images, f, result) {
  const [t] = f.targets, pool = t.id.toText(), creation = String(t.creation);
  const base = local(ctx, images, f);
  const approvals = new Map(), observed = {source:0, destination:0};
  const verified = new Set();
  const elapsedMs = [];
  let reference, installed = 0, registered = 0;
  const host = {
    ...base,
    async install(...args) {
      await base.install(...args);
      ++installed;
      console.log('RENEWED_INSTALLED', pool);
    },
    async record(...args) {
      assert.equal(installed, 1);
      assert.ok(verified.has('source') && verified.has('destination'));
      const code = await base.record(...args);
      assert.equal(code, 0);
      ++registered;
      console.log('RENEWED_REGISTERED', f.revision+1);
      return code;
    },
    async observe(id, successor, initial) {
      const start = performance.now();
      const view = await base.observe(id, successor, initial);
      elapsedMs.push(Math.round(performance.now()-start));
      const lanes = collisions(view, t, result);
      reference ??= lanes;
      assert.deepEqual(lanes, reference);
      const key = successor ? 'destination' : 'source';
      ++observed[key];
      if (installed && !registered) verified.add(key);
      console.log('RENEWED_OBSERVATION', observed.source+observed.destination, key,
        'mode', view.mode, 'paused', view.paused, 'records', view.records);
      return view;
    },
  };
  const open = () => coordinator(directory, host, id => approvals.get(id));
  const run = async (id, release, stage) => {
    const plan = await open().review(id, selection(f, release));
    approvals.set(id, plan);
    await open().admit(id);
    const report = await open().run(id);
    assert.deepEqual(open().status(id), report);
    assert.equal(report.tasks.length, 1);
    const [task] = report.tasks;
    const done = stage === 'Done';
    assert.deepEqual([task.stage, task.pool, task.creation, task.revision, task.error,
      report.confirmed, report.waitingFor], [stage, pool, creation, done ? f.revision+1 : null,
      null, Number(done), null], json(report));
    return report;
  };

  const fresh = await run('renewed', images.source, 'Done');
  const status = await host.status(pool);
  const digest = images.destination.wasmSha256;
  assert.deepEqual([status.state, status.digest], ['running', digest]);
  assert.deepEqual(await host.profile(pool, creation), {pool, creation, digest, version:status.version});
  assert.equal(await host.mode(pool), t.mode);
  assert.equal(await host.dispatchPaused(pool, true), false);
  assert.deepEqual(await host.backups(pool), []);
  const counts = {...observed};

  // Reopen the journal on every call. Neither a repeated run nor a new
  // review of the current package may change the pool or the registry.
  assert.deepEqual(await open().run('renewed'), fresh);
  const current = await run('current', images.destination, 'Skipped');
  assert.deepEqual(await open().run('current'), current);
  assert.deepEqual(await host.status(pool), status);
  assert.deepEqual(observed, counts);
  assert.deepEqual([installed, registered], [1, 1]);
  const active = await host.registry(pool, creation);
  assert.deepEqual([active.revision, active.member.hash, active.approved],
    [f.revision+1, digest, digest]);
  assert.deepEqual(await f.govern('pools', 3, 0n, 32), [{...t.entry, hash:images.destination.hash}]);
  console.log('RENEWED_REOPENED', 'observations', observed.source+observed.destination);
  return {observed, elapsedMs, version:status.version, revision:active.revision, installed, registered,
    rerun:current.tasks[0].stage, transactions:reference.triple.map(r => r.transaction)};
}

// Recheck the owner's private receipts on the installed pool with both
// clients. The new mixed page must keep all three copies of ID 1.
async function wallet({pic}, images, t, alice, final = null) {
  const [old, current] = [images.source, images.destination].map(image =>
    client(pic, t.id, image.wire, alice));
  const history = async read => [
    await read('renewal_status', false, 1n),
    await read('renewal_status', true, 1n),
    await read('operation', 1n),
  ];
  const retained = await history(old);
  assert.deepEqual(await history(current), retained);
  const page = (await current('owner_activity', [1n, 1n, 1n], 3, false)).some;
  assert.deepEqual(page.rows.map(r => r.transaction), [32786, 32785, 6]);
  assert.deepEqual(page.rows.map(r => r.operation.status), retained);
  if (final !== null) {
    const newest = (await current('owner_activity', [], 1, false)).some;
    assert.deepEqual(newest.next, [MAX, 1n, 1n]);
    assert.equal(newest.rows[0].transaction, 32787);
    const paid = newest.rows[0].operation.status;
    assert.equal(paid.output.block.some, final);
    for (const read of [old, current]) assert.deepEqual(await read('renewal_status', false, 2n), paid);
  }
  return retained;
}

async function resumeHold({pic}, images, f, renewed) {
  const [t] = f.targets;
  const {id, trader, hold, pending, credit, ledgers:[left, right]} = t;
  const [old, current] = [images.source, images.destination].map(image =>
    client(pic, id, image.wire, trader));
  const admin = client(pic, id, images.destination.wire, f.gov);
  const open = async () => (await current('owner_activity', [], 32, true)).some.rows;
  const start = await height(right), other = await height(left);
  assert.equal(start, renewed+1n);
  assert.equal(await right.admin.icrc1_fee(), right.fee);
  assert.equal(await admin('resume', hold.id), false);
  for (const read of [old, current]) {
    assert.deepEqual(await read('balances'), credit);
    assert.deepEqual(await read('operation', hold.id), pending);
  }
  const held = await open();
  assert.deepEqual(held.map(r => r.transaction), [5]);
  assert.deepEqual(held[0].operation.status, pending);
  assert.equal(await old('resume', hold.id), true);
  const paid = await waitFor(pic, current, hold.id);
  assert.deepEqual([paid.output.state, paid.output.gross, paid.output.fee, paid.output.block.some],
    [4, hold.amount, right.fee, start]);
  for (const read of [old, current]) {
    assert.equal(await read('verify_receipt', hold.id, 1, start), true);
    assert.equal(await read('submit', hold), 0);
    assert.equal(await read('resume', hold.id), false);
    assert.deepEqual(await read('operation', hold.id), paid);
    assert.deepEqual(await read('balances'), {...credit, reserved1:0n});
    assert.deepEqual(await read('position', 1n), t.position);
  }
  await pic.tick(12);
  assert.deepEqual(await open(), []);
  assert.deepEqual([await height(left), await height(right)], [other, start+1n]);
  assert.deepEqual([await left.balance(id), await right.balance(id), await right.balance(trader)],
    [99000n, 99500n-hold.amount, hold.amount-right.fee]);
  const health = await admin('operator_health');
  assert.deepEqual([health.admissions, health.pending_operations, health.workflow_pending,
    health.logical_calls, health.physical_calls], [32787, 0, 0, 0, 0]);

  // The held transaction was admitted fifth, then settled last. The
  // archive and the pending queue still contain every settlement.
  const {state, rows} = await admin('transaction_archive', 32785, null);
  assert.deepEqual([state.completed, state.visible, state.pending, state.acknowledged],
    [32787, 32787, 32787, 0]);
  assert.deepEqual(rows.map(({sequence, transaction, record:r}) =>
    [sequence, transaction, r.route, r.id, r.output.state, r.output.block.some]), [
    [32786, 32787, 7, 2n, 4, renewed],
    [32787, 5, 5, hold.id, 4, start],
  ]);
  assert.equal(rows[1].record.output.fee_refusals, 1);
  return {block:start, gross:hold.amount, fee:right.fee, net:hold.amount-right.fee,
    pendingSync:state.pending, admissions:health.admissions, pendingPayments:health.pending_operations};
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256, V6);
  const images = await releases('direct');
  const f = await fixture(ctx, images, {count:1, modes:[0], hold:true});
  const [t] = f.targets;
  console.log('RENEWED_FIXTURE', t.id.toText(), 'creation', String(t.creation));
  const result = await pressure(ctx, images, f);
  console.log('RENEWED_PREPARED', 'admissions', 32786, 'owners', t.owners.length);
  const directory = mkdtempSync(join(tmpdir(), 'rangeswap-renewed-'));
  let keep;
  try {
    keep = await upgrade(directory, ctx, images, f, result);
  } finally {
    rmSync(directory, {recursive:true, force:true});
  }
  const before = await wallet(ctx, images, t, result.alice);
  const renewed = await finish(ctx, images, f, result);
  console.log('RENEWED_WITHDRAWAL', 'ledger1', String(renewed));
  const hold = await resumeHold(ctx, images, f, renewed);
  assert.deepEqual(await wallet(ctx, images, t, result.alice, renewed), before);
  assert.equal((await f.govern('metadata')).changes, keep.revision);
  const report = {registry:V6, pool:t.id.toText(), creation:t.creation, from:images.source.wasmSha256,
    to:images.destination.wasmSha256, ...keep, observations:keep.observed.source+keep.observed.destination,
    owners:t.owners.length, high:MAX, protectedRefusals:16, blocks:result.blocks, renewed, hold};
  console.log('UPGRADE14_RENEWED', json(report));
  return 'Verified registered KEEP, overlapping withdrawal IDs, one renewed payment after cooldown and owner recovery of the original fee hold.';
}
