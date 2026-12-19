// Exercise the Candid boundary independently of the pool.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {idlFactory, init} from './idl.mjs';

const require = createRequire(new URL('../../test/package.json', import.meta.url));
const {PocketIc} = require('@dfinity/pic');
const {Principal} = require('@icp-sdk/core/principal');
const {IDL} = require('@icp-sdk/core/candid');
const wasm = await readFile(new URL('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm', import.meta.url));
const role = name => Principal.selfAuthenticating(new TextEncoder().encode(name));
const sender = role('controller');
const alice = {owner: role('trader'), subaccount: []};
const pool = {owner: role('pool'), subaccount: []};

async function install(pic, fee) {
  const canisterId = await pic.createCanister({sender, controllers: [sender]});
  await pic.installCode({sender, canisterId, wasm, arg: IDL.encode(init({IDL}), [fee])});
  const reply = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
  assert.deepEqual(Buffer.from(status.module_hash[0]), createHash('sha256').update(wasm).digest());
  const as = principal => {
    const actor = pic.createActor(idlFactory, canisterId);
    actor.setPrincipal(principal);
    return actor;
  };
  const deferred = pic.createDeferredActor(idlFactory, canisterId);
  deferred.setPrincipal(pool.owner);
  return {admin: as(sender), trader: as(alice.owner), vault: as(pool.owner), deferred};
}

async function check(pic) {
  const input = await install(pic, 2n);
  const output = await install(pic, 3n);
  const now = BigInt(await pic.getTime()) * 1_000_000n;
  assert.equal(await input.admin.icrc1_fee(), 2n);
  assert.equal(await output.admin.icrc1_fee(), 3n);
  await assert.rejects(input.trader.mint(alice, 1n), /controller required/);
  await assert.rejects(input.trader.set_fault(1), /controller required/);
  await input.admin.mint(alice, 4004n);
  await output.admin.mint(pool, 2996n);
  const approve = {
    from_subaccount: [], spender: pool, amount: 4002n, fee: [2n], memo: [],
    expected_allowance: [0n], expires_at: [now + 600_000_000_000n], created_at_time: [now],
  };
  assert.deepEqual(await input.trader.icrc2_approve(approve), {Ok: 0n});
  assert.deepEqual(await input.trader.icrc2_approve(approve), {Err: {Duplicate: {duplicate_of: 0n}}});
  const memo = Uint8Array.of(4, 2);
  const pull = {
    from: alice, spender_subaccount: [], to: pool, amount: 4000n,
    fee: [2n], memo: [memo], created_at_time: [now],
  };
  const allowance = async () => (await input.admin.icrc2_allowance({account: alice, spender: pool})).allowance;
  await input.admin.set_fault(1);
  assert.ok((await input.vault.icrc2_transfer_from(pull)).Err.GenericError);
  assert.equal(await allowance(), 4002n);
  assert.equal(await input.admin.icrc1_balance_of(alice), 4002n);
  assert.deepEqual(await input.vault.lookup_transfer(memo), []);
  await input.admin.set_delay(255);
  const receive = await input.deferred.icrc2_transfer_from(pull);
  await pic.tick();
  assert.equal(await allowance(), 0n);
  assert.equal(await input.admin.icrc1_balance_of(alice), 0n);
  assert.equal(await input.admin.icrc1_balance_of(pool), 4000n);
  assert.equal(await input.admin.icrc1_total_supply(), 4000n);
  const [funding] = await input.vault.lookup_transfer(memo);
  assert.equal(funding.block, 1n);
  assert.equal(funding.spender[0].owner.toText(), pool.owner.toText());
  assert.deepEqual(await input.trader.lookup_transfer(memo), []);
  assert.deepEqual(await receive(), {Ok: 1n});

  const refund = {
    from_subaccount: [], to: alice, amount: 983n, fee: [2n],
    memo: [Uint8Array.of(4, 3)], created_at_time: [now],
  };
  await input.admin.set_fee(3n);
  assert.deepEqual(await input.vault.icrc1_transfer(refund), {Err: {BadFee: {expected_fee: 3n}}});
  await input.admin.set_fee(2n);
  assert.deepEqual(await input.vault.icrc1_transfer(refund), {Ok: 2n});
  assert.equal(await input.admin.icrc1_balance_of(pool), 3015n);
  assert.equal(await input.admin.icrc1_balance_of(alice), 983n);
  assert.equal(await input.admin.icrc1_total_supply(), 3998n);

  const payout = {
    from_subaccount: [], to: {...alice, subaccount: [new Uint8Array(32)]},
    amount: 2992n, fee: [3n], memo: [memo], created_at_time: [now],
  };
  await output.admin.set_fault(2);
  await assert.rejects(output.vault.icrc1_transfer(payout), /magic|DIDL/i);
  const [paid] = await output.vault.lookup_transfer(memo);
  assert.equal(paid.block, 0n);
  assert.equal(paid.amount, 2992n);
  assert.equal(paid.fee, 3n);
  assert.deepEqual(paid.to.subaccount, payout.to.subaccount);
  assert.deepEqual(paid.spender, []);
  assert.deepEqual(await output.vault.icrc1_transfer(payout), {Err: {Duplicate: {duplicate_of: 0n}}});
  assert.equal(await output.admin.icrc1_balance_of(alice), 2992n);
  assert.equal(await output.admin.icrc1_balance_of(pool), 1n);
  const page = await output.admin.icrc3_get_blocks([{start: 0n, length: 10n}]);
  assert.equal(page.log_length, 1n);
  assert.deepEqual(page.archived_blocks, []);
  assert.equal(page.blocks[0].id, 0n);
  const tx = new Map(new Map(page.blocks[0].block.Map).get('tx').Map);
  assert.deepEqual(tx.get('memo').Blob, memo);
  assert.deepEqual(tx.get('to').Array[1].Blob, payout.to.subaccount[0]);
  assert.equal(tx.get('amt').Nat, 2992n);
  assert.equal(tx.get('fee').Nat, 3n);
  console.log('Ledger checks passed on two PocketIC installations, sha256', createHash('sha256').update(wasm).digest('hex'));
}

const portFile = fileURLToPath(new URL('../../target/ledger/pic-' + process.pid + '.port', import.meta.url));
const server = spawn(process.env.POCKET_IC_BIN || 'pocket-ic', ['--port-file', portFile], {stdio: ['ignore', 'ignore', 'inherit']});
let pic;
try {
  let port;
  for (let i = 0; i < 200 && !port; ++i) {
    await wait(50);
    port = Number(await readFile(portFile, 'utf8').catch(() => ''));
  }
  assert.ok(port, 'PocketIC server did not start');
  pic = await PocketIc.create('http://127.0.0.1:' + port);
  await check(pic);
} finally {
  try {
    await pic?.tearDown();
  } finally {
    server.kill();
    await rm(portFile, {force: true});
  }
}
