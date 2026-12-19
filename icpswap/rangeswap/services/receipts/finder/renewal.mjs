// Local, fresh registry V5 -> provisioned C14. See renewal/fixture.mjs for
// the paid activation, ordinary prefix and eight protected exit refusals.
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob} from '../../../test/rehearse.mjs';
import {releases} from '../../../test/official/release.mjs';
import {ownerActivity} from '../../owner-activity/client.mjs';
import {readTransfer, checkTransfer} from '../registered12v3/official.mjs';
import {icrc3Reader} from '../certified.mjs';
import {receiptFinder} from './finder.mjs';
import {seed as prepare, grant} from './renewal/fixture.mjs';
export {args} from './renewal/fixture.mjs';

const id = 1n, gross = 4000n, fee = 3n, block = 5n;
const transaction = 32768 + 8 + 1;
const account = owner => ({owner, subaccount: []});
const checkpoint = async file => JSON.parse(await readFile(file, 'utf8'));

function localReader(pic) {
  const anonymous = Principal.anonymous();
  return icrc3Reader({
    getPrincipal: async () => anonymous,
    async query(canisterId, {methodName, arg}) {
      assert.ok(['icrc3_get_tip_certificate', 'icrc3_get_blocks'].includes(methodName));
      const reply = await pic.queryCall({canisterId, sender: anonymous, method: methodName, arg});
      return {status: 'replied', reply: {arg: new Uint8Array(reply)}};
    },
  });
}

// Independently read the ordinary deposit and the identically numbered
// token 1 renewal from the wallet display. Every owner row fits one page.
async function display(config, paid) {
  const page = await ownerActivity({...config, ledgers: [config.ledger0, config.ledger1]}).page();
  assert.deepEqual([page.complete, page.rows.length, page.pendingFunding], [true, 10, 0]);
  const row = page.rows[0], deposit = page.rows.at(-1);
  assert.deepEqual([deposit.id, deposit.route, deposit.legs[0].block, deposit.transaction], [id, 4, 4n, 1]);
  assert.deepEqual([row.id, row.route, row.lane, row.transaction, row.settled], [id, 7, 2, transaction, paid]);
  assert.equal(row.legs.length, 1);
  const [leg] = row.legs;
  assert.deepEqual([leg.index, leg.ledger, leg.gross, leg.agreedFee, leg.destination],
    [1, config.ledger.toText(), gross, fee, account(alice.toText())]);
  const {available, reserved} = page.assets[1];
  assert.deepEqual([available, reserved, leg.reserved], paid ? [0n, 0n, 0n] : [0n, gross, gross]);
  assert.deepEqual([leg.state, leg.block, leg.chargedFee, leg.confirmedNet, leg.guidance?.method],
    paid ? ['paid', block, fee, gross - fee, undefined] : ['unknown', null, 0n, 0n, 'reconcile_renewal_at']);
  return {state: leg.state, available, reserved, confirmedNet: leg.confirmedNet, block: leg.block};
}

async function payment(ctx, f, config) {
  const {pic, pool, b, desk, as} = f;
  const {reader, file} = config;
  const {actor, id: ledger} = b;
  const status = () => desk('renewal_status', false, id);
  const history = () => reader.blocks(ledger, {start: block, length: 1n});
  const physical = async (wallet, vault, length) => {
    assert.equal(await actor.icrc1_balance_of(account(alice)), wallet);
    assert.equal(await actor.icrc1_balance_of(account(pool)), vault);
    assert.equal((await history()).log_length, length);
  };
  await physical(8990n, gross, 5n);
  const original = await desk('operation', id);
  const watcher = receiptFinder(config);
  await watcher.start();
  watcher.invalidate();
  assert.equal((await checkpoint(file)).tip.index, '4');
  const q = await desk('renewal_capacity', false);
  const expires = BigInt(Math.floor(await pic.getTime())) * 1000000n + 180000000000n;
  const request = {id, zero_for_one: false, ledger: q.ledger, amount: gross,
    fee0: q.fee0, fee1: q.fee1, epoch: q.epoch, expires};
  assert.deepEqual({...await desk('renew_withdrawal', request)}, {id, code: 0, reason: 'accepted'});

  // Detect commitment in the first archive-creation round. Advance local
  // time while the ICRC reply is outstanding to expire the bounded wait.
  for (let turn = 0; turn < 12 && (await history()).log_length === 5n; turn++) await pic.tick();
  assert.equal((await history()).log_length, 6n);
  assert.equal((await status()).output.state, 2);
  await pic.advanceTime(65_000);
  await pic.tick(20);
  const held = await status();
  assert.deepEqual([held.output.state, held.output.gross, held.output.block, held.settled],
    [3, gross, null, false]);
  await physical(12987n, 0n, 6n);
  const before = await display(config, false);

  // ICRC-2 approval fees cost the owner 15 atoms. The last approval
  // revokes the allowance. The second archive batch includes the payout.
  for (let i = 0n; i < 5n; i++) {
    assert.deepEqual(await grant(actor, pool, fee, i === 4n ? 0n : i + 1n, i), {Ok: 6n + i});
  }
  await pic.tick(20);
  const audit = async () => {
    await physical(12972n, 0n, 11n);
    assert.deepEqual(await desk('operation', id), original);
    assert.equal((await desk('admission_capacity')).admissions, transaction);
  };
  await audit();
  const tx = await readTransfer(ctx, b, block, true);
  checkTransfer(tx, account(pool), account(alice), gross, fee);
  // The slot is zero-based. The first dispatch has no prior fee refusal.
  assert.equal(Buffer.from(tx.memo.Blob).toString('hex'), '727378737761703100000000000000018008010700000000');
  assert.ok(tx.ts.Nat <= expires);
  assert.equal(await as(bob)('verify_renewal_receipt', false, id, block), false);
  assert.equal(await desk('verify_renewal_receipt', true, id, block), false);
  assert.equal(await desk('verify_renewal_receipt', false, id, 4n), false);
  assert.equal(await desk('verify_receipt', id, 1, block), false);
  assert.equal((await desk('renew_withdrawal', request)).reason, 'replayed');
  assert.equal((await desk('renew_withdrawal', {...request, amount: gross - 1n})).code, 2);
  assert.deepEqual(await status(), held);
  return {status, held, before, request, audit};
}

async function recover(f, config, payment) {
  const {pic, pool, wire, desk} = f;
  const {file, rootKey, ledger} = config;
  const {status, held, before, request, audit} = payment;
  const verify = 'verify_renewal_receipt', reconcile = 'reconcile_renewal_at';
  const checkPlan = (plan, method) => {
    assert.deepEqual([plan.action, plan.kind, plan.id, plan.ledger, plan.block, plan.method,
      plan.gross, plan.fee, plan.net], [method === verify ? 'verify' : 'reconcile',
      'renewal', id, ledger.toText(), block, method, gross, fee, gross - fee]);
  };
  // Save the archive match, disconnect and resume from a fresh certified
  // tip. No rescan of the six newly checked blocks is necessary.
  const first = receiptFinder(config);
  checkPlan(await first.review(), verify);
  const saved = await checkpoint(file);
  assert.deepEqual([saved.tip.index, saved.hints, saved.revision], ['10', ['5'], 0]);
  first.invalidate();
  assert.deepEqual(await status(), held);
  const wallet = receiptFinder({...config, reader: {...localReader(pic),
    blocks: async () => assert.fail('rescanned verified history')}});
  const approvals = [], updates = [];
  const signer = {
    rootKey,
    getPrincipal: async () => alice,
    async update(canisterId, {methodName, arg}) {
      const expected = [verify, reconcile][updates.length];
      assert.equal(methodName, expected);
      assert.equal(approvals.length, updates.length + 1);
      assert.equal(approvals.at(-1), expected);
      assert.equal(canisterId.toText(), pool.toText());
      assert.deepEqual(wire[methodName].decodeRequest(arg), [false, id, block]);
      const record = await checkpoint(file);
      assert.deepEqual([record.revision, record.intent.action, record.intent.block],
        [approvals.length, expected === verify ? 'verify' : 'reconcile', '5']);
      updates.push(methodName);
      const reply = await pic.updateCall({canisterId, sender: alice, method: methodName, arg});
      return {reply: new Uint8Array(reply)};
    },
  };
  for (const method of [verify, reconcile]) {
    // Dismiss each action once. Neither refusal may dispatch or record
    // a signing intent, and a dismissed review cannot later be reused.
    const declined = await wallet.review();
    checkPlan(declined, method);
    const beforeDecline = await checkpoint(file);
    assert.equal(await wallet.confirm(declined, signer, async () => false), null);
    await assert.rejects(wallet.confirm(declined, signer, async () => true), /current evidence review/);
    assert.deepEqual(await checkpoint(file), beforeDecline);
    assert.deepEqual(await status(), held);
    const plan = await wallet.review();
    assert.ok(Object.isFrozen(plan));
    checkPlan(plan, method);
    const result = await wallet.confirm(plan, signer, async copy => {
      checkPlan(copy, method);
      approvals.push(method);
      return true;
    });
    assert.equal(result.reply, true);
    if (method === verify) {
      assert.deepEqual([result.accepted, result.state, result.block], [true, 'unknown', null]);
      assert.deepEqual(await status(), held);
      assert.deepEqual(await display(config, false), before);
    } else if (result.state === 'paid') {
      assert.deepEqual([result.accepted, result.block], [true, block]);
    } else {
      // Takt can accept the evidence before its final local step records
      // the block. The wallet must not display delivery in this interval.
      assert.deepEqual([result.accepted, result.state, result.block], [false, 'sent', null]);
      assert.equal((await desk('balances')).reserved1, gross);
      for (let turn = 0; turn < 20 && !(await status()).settled; turn++) await pic.tick();
    }
    await audit();
  }
  assert.deepEqual(approvals, [verify, reconcile]);
  assert.deepEqual(updates, approvals);
  wallet.invalidate();
  const final = await receiptFinder(config).review();
  assert.deepEqual([final.action, final.block], ['paid', block]);
  const after = await display(config, true);
  const paid = await status();
  assert.deepEqual([paid.settled, paid.output.state, paid.output.block.some], [true, 4, block]);
  assert.equal(await desk('reconcile_renewal_at', false, id, block), false);
  assert.equal((await desk('renew_withdrawal', request)).reason, 'replayed');
  assert.deepEqual(await status(), paid);
  await audit();
  return {before, after, checkpoints: [4, 10], approvals: approvals.length, updates};
}

export async function seed(ctx) {
  const f = await prepare(ctx);
  const {pic, pool, registry, creation, wire, a, b, desk} = f;
  // The prefix can take minutes of host time on slower machines.
  await pic.resetCertifiedTime();
  await pic.tick();
  const ledger = b.id;
  const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(ledger)));
  const dir = await mkdtemp(join(tmpdir(), 'rangeswap-renewal-'));
  try {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    const query = (name, ...args) => {
      assert.equal(wire[name].mode, 'query');
      return desk(name, ...args);
    };
    const config = {pool, owner: alice, registry, creation, ledger0: a.id, ledger1: ledger, ledger,
      kind: 'renewal', id, file: join(dir, 'checkpoint'), reader: localReader(pic), rootKey, wire, query, pageSize: 4};
    const transfer = await payment(ctx, f, config);
    const evidence = await recover(f, config, transfer);
    console.log('RENEWAL_FINDER ' + JSON.stringify({
      pool: f.poolHash, registry: f.registryHash, creation, ledgers: releases.map(r => r.ledger),
      archive: b.archiveHash, protectedRefusals: 8, transaction, id, gross, fee, archivedBlock: block,
      ledgerLength: 11, wallet: 12972, vault: 0, ...evidence,
    }, (_, value) => typeof value === 'bigint' ? String(value) : value));
  } finally { await rm(dir, {recursive: true, force: true}); }
}
