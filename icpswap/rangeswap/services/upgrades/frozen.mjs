// A compatibility experiment on unseeded pools. The factory identity is a
// PocketIC caller fixture. This scenario cannot authorize a registry change.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory, init} from '../../peers/ledger/idl.mjs';
import {alice, bob, deadline, install, intent, named, waitFor} from '../../test/rehearse.mjs';
import {pocket, sha} from './pocket.mjs';
export {args} from '../../test/chunked.mjs';

const factory = named('compatibility-factory'), operator = named('compatibility-operator');
const creation = 79n;
const bytes = p => p.toUint8Array();
const account = owner => ({owner, subaccount: []});
const as = (ctx, image, principal) => (...args) => ctx.callAs(principal, image, ...args);

// The standard trading harness preloads vaults. Here the only minted tokens
// go to traders. Every atom held by a vault came through an actual pull.
async function emptyLedger(ctx, wasm, fee) {
  const {pic, canisterId: pool} = ctx;
  const id = await install(ctx, wasm, IDL.encode(init({IDL}), [fee]));
  const actor = principal => {
    const api = pic.createActor(idlFactory, id);
    api.setPrincipal(principal);
    return api;
  };
  const admin = actor(ctx.sender);
  const balance = owner => admin.icrc1_balance_of(account(owner));
  const allowance = owner => admin.icrc2_allowance({account: account(owner), spender: account(pool)});
  assert.equal(await balance(pool), 0n);
  assert.equal(await admin.icrc1_fee(), fee);
  return {
    id, fee, balance,
    async fund(owner, amount, expires) {
      await admin.mint(account(owner), amount + 2n * fee);
      const approval = await actor(owner).icrc2_approve({
        spender: account(pool), amount: amount + fee, expected_allowance: [0n],
        expires_at: [expires], from_subaccount: [], memo: [], fee: [fee], created_at_time: [],
      });
      assert.equal(approval.Err, undefined);
    },
    async snapshot() {
      const history = await admin.icrc3_get_blocks([{start: 0n, length: 10n}]);
      assert.equal(history.log_length, BigInt(history.blocks.length));
      return {id: id.toText(), pool: await balance(pool), alice: await balance(alice), bob: await balance(bob),
        approvals: [await allowance(alice), await allowance(bob)], blocks: history.blocks};
    },
  };
}

async function history(admin, length) {
  assert.ok(length > 8n && length < 128n);
  const blocks = [];
  while (BigInt(blocks.length) < length) {
    const page = (await admin('history_page', BigInt(blocks.length), 8)).ok;
    assert.equal(page.log_length, length);
    assert.ok(page.blocks.length > 0);
    for (const row of page.blocks) {
      assert.equal(row.id, BigInt(blocks.length));
      blocks.push(row);
    }
  }
  assert.equal(BigInt(blocks.length), length);
  return blocks;
}

async function snapshot(ctx, image, ledgers) {
  const lp = as(ctx, image, alice), trader = as(ctx, image, bob);
  const admin = as(ctx, image, ctx.sender);
  const metadata = await lp('metadata');
  const authority = await admin('operator_health');
  assert.deepEqual([authority.workflow_pending, authority.logical_calls, authority.physical_calls,
    authority.reactor_outgoing, authority.pending_operations], [0, 0, 0, 0n, 0]);
  assert.deepEqual(await admin('open_obligations', 0, 16), []);
  const custody = [await ledgers[0].snapshot(), await ledgers[1].snapshot()];
  const owner = await lp('balances'), taker = await trader('balances');
  assert.equal(custody[0].pool, metadata.inventory0 + owner.available0 + taker.available0);
  assert.equal(custody[1].pool, metadata.inventory1 + owner.available1 + taker.available1);
  return {
    metadata, custody, owner, taker, terms: await lp('pool_terms'),
    registry: await as(ctx, image, factory)('registry_status', creation),
    role: (await as(ctx, image, operator)('pool_terms')).role,
    ticks: await lp('tick_infos', -887273, 32), bitmaps: await lp('tick_bitmaps'),
    active: await lp('position', 1n), resting: await lp('position', 2n),
    lpIds: await lp('positions', bytes(alice), 0n, 32),
    privateOrders: await lp('limit_orders', true), others: await trader('limit_orders', true),
    records: await history(admin, metadata.records), ownerIds: await lp('list_operations', 0n, 32),
    pulls: [await lp('operation', 1n), await lp('operation', 2n)],
    receipt: await lp('liquidity_receipt', 5n), swap: await trader('operation', 1n),
    activity: await lp('activity_status'), fill: await lp('activity_record', 1n),
  };
}

export async function seed(ctx) {
  const {pic, baseline, canisterId, sender} = ctx;
  const island = pocket(ctx);
  assert.equal(baseline.wire.configure, undefined, 'baseline must be unseeded');
  const wasm = await readFile(new URL('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm', import.meta.url));
  const ledgers = [await emptyLedger(ctx, wasm, 2n), await emptyLedger(ctx, wasm, 3n)]
    .sort((a, b) => a.id.toText() < b.id.toText() ? -1 : 1);
  const [left, right] = ledgers;
  const target = canisterId.toText();
  await pic.updateCanisterSettings({sender, canisterId, controllers: [sender, factory]});
  const admin = as(ctx, baseline, sender), lp = as(ctx, baseline, alice);
  const trader = as(ctx, baseline, bob), manager = as(ctx, baseline, factory);
  assert.equal(await admin('authorize_registry', bytes(factory)), true);
  assert.equal(await manager('activate_pool', creation, bytes(alice), bytes(left.id), bytes(right.id),
    left.fee, right.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  const empty = await lp('metadata');
  assert.deepEqual([empty.inventory0, empty.inventory1], [0n, 0n]);
  assert.equal(await admin('set_access', bytes(operator), 3), true);
  assert.equal(await admin('set_mode', 0), true);
  const fees = {fee0: left.fee, fee1: right.fee, expires: await deadline(pic)};
  const requests = [];
  for (const [asset, amount] of [7000n, 3600n].entries()) {
    await ledgers[asset].fund(alice, amount, fees.expires);
    const request = intent(asset + 1, 4, amount, {...fees, zero_for_one: asset === 0});
    assert.equal(await lp('submit', request), 0);
    assert.equal((await waitFor(pic, lp, request.id)).funding.state, 4);
    requests.push(request);
  }
  const mint = {id: 3n, op: 1, position: 0n, lower: -60, upper: 60, desired0: 3000n, desired1: 3000n,
    liquidity: [], minimum0: 0n, minimum1: 0n, other: bytes(Principal.anonymous()),
    limit: 0, order: 0n, subaccount: [], ...fees};
  for (const request of [mint, {...mint, id: 4n, lower: 60, upper: 180, desired1: 0n}]) {
    assert.equal(await lp('liquidity', request), 0);
    await waitFor(pic, lp, request.id);
  }
  const order = {...mint, id: 5n, op: 7, position: 2n, lower: 0, upper: 0, desired0: 0n, desired1: 0n, limit: 120};
  assert.equal(await lp('liquidity', order), 0);
  await left.fund(bob, 1000n, fees.expires);
  const sale = intent(1, 2, 1000, fees);
  assert.equal(await trader('submit', sale), 0);
  assert.equal((await waitFor(pic, trader, sale.id)).output.state, 4);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await island.pause(target, true), true);
  assert.equal(await island.dispatchPaused(target, false), true);
  const before = await snapshot(ctx, baseline, ledgers);
  assert.deepEqual(before.lpIds, [1n, 2n]);
  assert.deepEqual([before.owner.high, before.taker.high, before.resting.order, before.role,
    before.registry, before.activity.count], [5n, 1n, 1n, 3, 1, 1n]);
  assert.equal(before.privateOrders.upper.length, 1);
  assert.equal(before.others.upper.length, 0);
  assert.equal(before.custody[1].bob, before.swap.gross - right.fee);
  assert.equal(before.custody[0].pool, 8000n);
  assert.ok(before.owner.available0 >= 500n);
  return {target, ledgers, fees, requests, order, sale, before, ledgerDigest: sha(wasm)};
}

async function restored(ctx, rejected) {
  const {baseline, current, sender, pic} = ctx;
  const {target, ledgers, fees, requests, order, sale, before, ledgerDigest} = ctx.state;
  const island = pocket(ctx);
  assert.equal(current.wire.configure, undefined);
  const installed = await island.status(target);
  assert.equal(installed.digest, current.wasmSha256);
  assert.deepEqual(installed.controllers, [sender.toText(), factory.toText()].sort());
  assert.equal(installed.state, 'running');
  assert.equal(await island.dispatchPaused(target, true), rejected);
  const clients = rejected ? [baseline] : [baseline, current];
  for (const image of clients) assert.deepEqual(await snapshot(ctx, image, ledgers), before);
  if (rejected) assert.equal(await island.pause(target, false), true);
  const old = as(ctx, baseline, alice), trader = as(ctx, baseline, bob);
  await assert.rejects(old('set_mode', 0), /controller required/);
  assert.equal(await old('submit', requests[0]), 0);
  assert.equal(await old('liquidity', order), 0);
  assert.equal(await trader('submit', sale), 0);
  assert.equal(await trader('submit', {...sale, amount: 999n}), 2);
  assert.deepEqual(await snapshot(ctx, current, ledgers), before);
  await island.setMode(target, 0);
  const withdrawal = intent(6, 5, 500, fees);
  assert.equal(await old('submit', withdrawal), 0);
  const op = await waitFor(pic, old, 6n);
  assert.equal(op.output.state, 4);
  assert.equal(await old('submit', withdrawal), 0);
  const after = await snapshot(ctx, current, ledgers);
  assert.deepEqual(after.records.slice(0, before.records.length), before.records);
  assert.ok(after.records.length > before.records.length);
  assert.equal(after.owner.high, 6n);
  assert.equal(after.owner.available0, before.owner.available0 - 500n);
  assert.equal(after.custody[0].pool, before.custody[0].pool - 500n);
  assert.equal(after.custody[0].alice, 500n - ledgers[0].fee);
  assert.equal(after.custody[0].blocks.length, before.custody[0].blocks.length + 1);
  assert.deepEqual(after.custody[1], before.custody[1]);
  assert.deepEqual(after.resting, before.resting);
  assert.deepEqual(after.active, before.active);
  for (const image of clients) {
    assert.deepEqual(await snapshot(ctx, image, ledgers), after);
    assert.deepEqual(await as(ctx, image, alice)('operation', 6n), op);
  }
  return (rejected ? 'Rejection preserved old image and dispatch pause. ' : 'KEEP retained both client views and resumed dispatch. ')
    + 'Zero-seed activation, two LP positions, open order, paid swap, both ledgers and '
    + before.records.length + ' original Rechain blocks verified. Old-client withdrawal paid once. Ledger ' + ledgerDigest;
}

export const rollback = ctx => restored(ctx, true);
export const verify = ctx => restored(ctx, false);
