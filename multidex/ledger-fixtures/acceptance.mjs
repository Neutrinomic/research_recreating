// Local PocketIC fixture only. All mock principals are derived from single
// bytes. No external principals, wallets, token canisters or RPCs are read.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IDL } from '@dfinity/candid';
import { Principal } from '@dfinity/principal';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { init, idlFactory } from './ledger.mjs';

const wasm = readFileSync('ic-icrc1-ledger.wasm.gz');
const principal = n => Principal.selfAuthenticating(Uint8Array.of(n));
const [controller, minter, alice, bo, delegate] = [1, 2, 3, 4, 5].map(principal);
const slot = n => Uint8Array.of(...Array(31).fill(0), n);
const account = (owner, n) => ({ owner, subaccount: n ? [slot(n)] : [] });
const spender = account(delegate, 2);
const initArg = value => IDL.encode(init({ IDL }), [value]);
const duplicate = index => ({ Err: { Duplicate: { duplicate_of: index } } });

async function install(pic, symbol, decimals, fee, owner, recipient) {
  const unit = 10n ** BigInt(decimals);
  const payer = account(owner), receiver = account(recipient, 1);
  const initial = 100n * unit;
  // Archive the first two blocks as soon as the approval is accepted. A test
  // must follow the callback, since the transfer then leaves the ledger.
  const arg = initArg({ Init: {
    token_symbol: symbol, token_name: 'Local test ' + symbol, decimals: [decimals],
    minting_account: account(minter), fee_collector_account: [], transfer_fee: fee,
    initial_balances: [[payer, initial]], feature_flags: [{ icrc2: true }],
    max_memo_length: [32], metadata: [], index_principal: [],
    archive_options: {
      num_blocks_to_archive: 2n, trigger_threshold: 3n,
      controller_id: controller, more_controller_ids: [],
      cycles_for_archive_creation: [30_000_000_000_000n],
      max_transactions_per_response: [], max_message_size_bytes: [],
      node_max_memory_size_bytes: [],
    },
  } });
  const { actor: user, canisterId } = await pic.setupCanister({
    sender: controller, controllers: [controller], cycles: 100_000_000_000_000n,
    wasm, arg, idlFactory,
  });
  user.setPrincipal(owner);
  const puller = pic.createActor(idlFactory, canisterId);
  puller.setPrincipal(spender.owner);
  assert.equal(await user.is_ledger_ready(), true);
  assert.equal(await user.icrc1_symbol(), symbol);
  assert.equal(await user.icrc1_decimals(), decimals);
  assert.equal(await user.icrc1_fee(), fee);
  const standards = new Set((await user.icrc1_supported_standards()).map(x => x.name));
  for (const name of ['ICRC-1', 'ICRC-2', 'ICRC-3']) assert.ok(standards.has(name));
  const balance = x => user.icrc1_balance_of(x);
  const allowance = () => user.icrc2_allowance({ account: payer, spender });
  const balances = async () => ({
    payer: await balance(payer),
    receiver: await balance(receiver),
    receiverDefault: await balance(account(recipient)),
    spender: await balance(spender),
    supply: await user.icrc1_total_supply(),
  });
  assert.equal(await balance(payer), initial);
  assert.equal(await user.icrc1_total_supply(), initial);
  return { pic, symbol, decimals, fee, unit, payer, receiver, initial, balances, allowance,
    user, puller, canisterId };
}

// ICRC-3 account arrays encode an owner blob and an optional 32-byte subaccount.
function expectAccount(value, expected) {
  assert.deepEqual(value.Array.map(field => field.Blob),
    [expected.owner.toUint8Array(), ...expected.subaccount]);
}

async function history(ctx, calls) {
  const { pic, user, initial, payer, receiver, fee } = ctx;
  const page = await user.icrc3_get_blocks([{ start: 0n, length: 10n }]);
  assert.equal(page.log_length, 4n);
  assert.deepEqual(page.blocks.map(block => block.id), [2n, 3n]);
  assert.equal(page.archived_blocks.length, 1);
  const [route] = page.archived_blocks;
  const [cid, method] = route.callback;
  const archives = await user.icrc3_get_archives({ from: [] });
  assert.equal(archives.length, 1);
  assert.equal(cid.toText(), archives[0].canister_id.toText());
  assert.equal(method, 'icrc3_get_blocks');
  assert.deepEqual([archives[0].start, archives[0].end], [0n, 1n]);
  assert.deepEqual(route.args, [{ start: 0n, length: 2n }]);
  // Use only the known method on the ledger's listed archive in this instance.
  const arch = pic.createActor(idlFactory, cid);
  const older = await arch.icrc3_get_blocks(route.args);
  assert.deepEqual(older.archived_blocks, []);
  const blocks = [...older.blocks, ...page.blocks];
  assert.deepEqual(blocks.map(b => b.id), [0n, 1n, 2n, 3n]);
  const tx = blocks.map(b => new Map(new Map(b.block.Map).get('tx').Map));
  assert.deepEqual(tx.map(x => x.get('op').Text), ['mint', 'xfer', 'approve', 'xfer']);
  assert.equal(tx[0].get('amt').Nat, initial);
  expectAccount(tx[0].get('to'), payer);
  for (const [i, args] of calls.entries()) {
    const row = tx[i + 1];
    assert.equal(row.get('amt').Nat, args.amount);
    assert.equal(row.get('fee').Nat, fee);
    assert.equal(row.get('ts').Nat, args.created_at_time[0]);
    assert.deepEqual(row.get('memo').Blob, args.memo[0]);
    expectAccount(row.get('from'), payer);
    if (i !== 1) expectAccount(row.get('to'), receiver);
    if (i !== 0) expectAccount(row.get('spender'), spender);
  }
  assert.equal(tx[1].has('spender'), false);
  assert.equal(tx[2].get('expected_allowance').Nat, 0n);
  assert.equal(tx[2].get('expires_at').Nat, calls[1].expires_at[0]);
  return { ledger: ctx.canisterId.toText(), archive: cid.toText(),
    archived: older.blocks.map(x => x.id), local: page.blocks.map(x => x.id) };
}

async function exercise(ctx) {
  const { pic, user, puller, initial, unit, fee, payer, receiver, allowance, balances } = ctx;
  const now = BigInt(await pic.getTime()) * 1_000_000n;
  const common = { fee: [fee], created_at_time: [now] };
  const transfer = { ...common, from_subaccount: [], to: receiver,
    amount: unit + 1n, memo: [slot(10)] };
  const approval = { ...common, from_subaccount: [], spender, amount: 3n * unit,
    expected_allowance: [0n], expires_at: [now + 120_000_000_000n], memo: [slot(11)] };
  const pull = { ...common, from: payer, spender_subaccount: spender.subaccount,
    to: receiver, amount: 2n * unit + 3n, memo: [slot(12)] };

  // Each successful update has exactly one block. The test intentionally
  // reuses the full request, including created_at_time, on uncertain delivery.
  const before = await balances();
  assert.deepEqual(await user.icrc1_transfer({ ...transfer, fee: [fee + 1n] }),
    { Err: { BadFee: { expected_fee: fee } } });
  assert.deepEqual(await balances(), before);
  assert.deepEqual(await user.icrc1_transfer(transfer), { Ok: 1n });
  assert.deepEqual(await user.icrc1_transfer(transfer), duplicate(1n));
  assert.equal((await balances()).payer, initial - transfer.amount - fee);
  assert.equal((await balances()).receiver, transfer.amount);
  assert.deepEqual(await user.icrc2_approve(approval), { Ok: 2n });
  assert.deepEqual(await user.icrc2_approve(approval), duplicate(2n));
  assert.deepEqual(await allowance(), { allowance: approval.amount, expires_at: approval.expires_at });
  const approved = await balances();
  assert.deepEqual(await user.icrc2_approve({ ...approval, memo: [slot(13)] }),
    { Err: { AllowanceChanged: { current_allowance: approval.amount } } });
  // Consuming the full allowance as principal leaves no fee budget.
  assert.deepEqual(await puller.icrc2_transfer_from({ ...pull, amount: approval.amount }),
    { Err: { InsufficientAllowance: { allowance: approval.amount } } });
  assert.deepEqual(await balances(), approved);
  assert.deepEqual(await puller.icrc2_transfer_from(pull), { Ok: 3n });
  assert.deepEqual(await puller.icrc2_transfer_from(pull), duplicate(3n));

  const credited = transfer.amount + pull.amount;
  const remaining = approval.amount - pull.amount - fee;
  const expectedBalances = { payer: initial - credited - 3n * fee, receiver: credited,
    receiverDefault: 0n, spender: 0n, supply: initial - 3n * fee };
  assert.deepEqual(await balances(), expectedBalances);
  assert.deepEqual(await allowance(), { allowance: remaining, expires_at: approval.expires_at });
  const calls = [transfer, approval, pull];
  const references = await history(ctx, calls);

  await pic.upgradeCanister({
    sender: controller, canisterId: ctx.canisterId, wasm, arg: initArg({ Upgrade: [] }),
  });
  await pic.tick(5);
  assert.equal(await user.is_ledger_ready(), true);
  assert.deepEqual(await user.icrc1_transfer(transfer), duplicate(1n));
  assert.deepEqual(await user.icrc2_approve(approval), duplicate(2n));
  assert.deepEqual(await puller.icrc2_transfer_from(pull), duplicate(3n));
  assert.deepEqual(await history(ctx, calls), references);
  assert.deepEqual(await balances(), expectedBalances);
  assert.equal((await allowance()).allowance, remaining);
  return { ...references, symbol: ctx.symbol, decimals: ctx.decimals, fee, initial,
    direct: transfer.amount, delegated: pull.amount, remainingBeforeExpiry: remaining,
    ...expectedBalances };
}

const server = await PocketIcServer.start();
try {
  const pic = await PocketIc.create(server.getUrl());
  try {
    await pic.setTime(new Date('2026-01-03T00:00:00Z'));
    await pic.tick();
    const x = await install(pic, 'LOCAL8', 8, 10_000n, alice, bo);
    const y = await install(pic, 'LOCAL6', 6, 10n, bo, alice);
    const yInitial = await y.balances();
    const first = await exercise(x);
    assert.deepEqual(await y.balances(), yInitial);
    const xFinal = await x.balances();
    const second = await exercise(y);
    assert.deepEqual(await x.balances(), xFinal);
    assert.equal(new Set([first.ledger, first.archive, second.ledger, second.archive]).size, 4);
    await pic.advanceTime(121_000);
    await pic.tick();
    for (const ctx of [x, y]) {
      assert.equal((await ctx.allowance()).allowance, 0n);
      const before = await ctx.balances();
      const expired = await ctx.puller.icrc2_transfer_from({
        from: ctx.payer, to: ctx.receiver, amount: 1n, fee: [ctx.fee],
        memo: [slot(14)], spender_subaccount: spender.subaccount,
        created_at_time: [BigInt(await pic.getTime()) * 1_000_000n],
      });
      assert.deepEqual(expired, { Err: { InsufficientAllowance: { allowance: 0n } } });
      assert.deepEqual(await ctx.balances(), before);
    }
    const report = { ledgers: [first, second],
      checks: ['ICRC-1 transfer', 'ICRC-2 approval and delegated transfer',
        'bad fee, stale approval and allowance limits', 'expiry', 'subaccount isolation',
        'ICRC-3 local and archived history', 'duplicate receipts before and after upgrade',
        'cross-ledger isolation'] };
    console.log(JSON.stringify(report, (_, v) => typeof v === 'bigint' ? String(v) : v, 2));
  } finally {
    await pic.tearDown();
  }
} finally {
  await server.stop();
}
