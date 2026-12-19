// Use the temporary layout in verification/paths.sh. Only the local ckUSDC
// ledger is upgraded. The exchange and its pinned fee stay unchanged.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync, readFileSync, realpathSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

async function localRelease() {
  const tests = dirname(realpathSync(new URL('../exchange/test/ledgers.mjs', import.meta.url)));
  const root = resolve(tests, '../../ledger-fixtures');
  const {tag, fileHash} = JSON.parse(readFileSync(join(root, 'release.json')));
  const path = name => join(root, '.cache', name);
  // Require the complete local cache before installLedgers runs pin.mjs.
  for (const name of ['SHA256SUMS', 'source.did', 'reference.wasm.gz']) accessSync(path(name));
  const bytes = name => {
    const data = readFileSync(path(name));
    assert.equal(createHash('sha256').update(data).digest('hex'), fileHash[name], name);
    return data;
  };
  const wasmName = 'ic-icrc1-ledger.wasm.gz';
  const wasm = bytes(wasmName);
  bytes('ledger.did');
  const js = execFileSync('didc', ['bind', '--target', 'js', path('ledger.did')]);
  const {init} = await import('data:text/javascript;base64,' + js.toString('base64'));
  const encode = fee => IDL.encode(init({IDL}), [{Upgrade: [{
    transfer_fee: [fee], metadata: [], token_symbol: [], token_name: [],
    change_fee_collector: [], max_memo_length: [], feature_flags: [],
    change_archive_options: [], index_principal: [],
  }]}]);
  return {tag, wasm, hash:fileHash[wasmName], encode};
}

async function changeFee({pic, sender, canisterId:exchange}, ledger, release, next) {
  const {canisterId, actor} = ledger;
  assert.notEqual(canisterId.toText(), exchange.toText());
  const before = await ledger.blocks();
  assert.notEqual(await actor.icrc1_fee(), next);
  await pic.upgradeCanister({canisterId, sender, wasm:release.wasm, arg:release.encode(next)});
  const status = await pic.updateCall({
    canisterId:Principal.managementCanister(), sender, method:'canister_status',
    targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})], [{canister_id:canisterId}]),
  });
  const [{module_hash}] = IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})], status);
  assert.equal(Buffer.from(module_hash[0]).toString('hex'), release.hash);
  assert.equal(await actor.is_ledger_ready(), true);
  assert.equal(await actor.icrc1_fee(), next);
  assert.equal(await actor.icrc1_symbol(), ledger.symbol);
  assert.equal(await actor.icrc1_decimals(), ledger.decimals);
  assert.deepEqual(await ledger.blocks(), before);
}

export async function seed(ctx) {
  const {baseline, pic, sender, canisterId} = ctx;
  const release = await localRelease();
  const [usd] = await installLedgers(ctx);
  const {asset, actor, initial, unit, fee} = usd;
  const raised = 2n * fee + 1n;
  const admin = (...args) => ctx.call(baseline, ...args);
  const user = (...args) => ctx.callAs(alice, baseline, ...args);
  const status = key => user('transfer_status', key);
  const execute = key => user('execute_transfer', key);
  const deadline = async () => await nowNs(pic) + 600_000_000_000n;
  const prepare = async (key, gross) =>
    user('prepare_withdraw', asset, gross - fee, key, await deadline());
  const unchangedTerms = async (ticket, state, attempts) => {
    assert.deepEqual({...await status(ticket.key)}, {...ticket, status:state, attempts});
  };

  // Independent accounting. Only successful ledger instructions can change
  // custody or burn fees, including the approval for a later refused pull.
  let custody = 0n, costs = 0n;
  const audit = async (locked, inFlight = 0n, unresolved = 0) => {
    const {wallet, frozen} = await user('wallet_status');
    const row = wallet.assets[asset];
    assert.deepEqual([wallet.paused, frozen[asset], row.fee, row.free, row.held, row.locked],
      [false, false, fee, custody - locked, 0n, locked]);
    const r = await admin('reserve_status', asset);
    assert.deepEqual([r.valid, r.exact, r.frozen, r.paused, r.liabilities, r.actual, r.fees],
      [true, true, false, false, custody, custody, 0n]);
    assert.deepEqual([r.locked, r.unresolved, r.in_flight_debit, r.floor],
      [locked, unresolved, inFlight, custody - inFlight]);
    assert.equal(await usd.reserve(), custody);
    assert.equal(await usd.balance(alice), initial - custody - costs);
    assert.equal(await usd.balance(bo), initial);
    assert.equal(await actor.icrc1_total_supply(), 2n * initial - costs);
  };
  const paid = async ticket => {
    const index = BigInt((await usd.blocks()).length);
    assert.equal(await execute(ticket.key), 0);
    for (let i = 0; i < 50; i++) {
      const tx = await status(ticket.key);
      if (tx.status === 4) {
        assert.deepEqual({...tx}, {...ticket, status:4, attempts:ticket.attempts + 1, block:index});
        const pull = tx.kind === 1;
        await checkReceipt(usd, index, {
          from:pull ? alice : canisterId, to:pull ? canisterId : alice,
          amount:ticket.amount, key:ticket.key, pull, created:ticket.created,
        });
        custody += pull ? ticket.amount : -(ticket.amount + fee);
        costs += fee;
        assert.equal(await execute(ticket.key), 0);
        assert.deepEqual(await status(ticket.key), tx);
        assert.equal(BigInt((await usd.blocks()).length), index + 1n);
        return;
      }
      assert.equal(tx.status, 2);
      await pic.tick(2);
    }
    assert.fail('No final posting for ' + ticket.key);
  };
  async function approve(key, amount) {
    const until = await deadline();
    assert.equal(await user('prepare_pull', asset, amount, key, until), 0);
    await usd.approve(alice, amount, key, until);
    costs += fee;
    return status(key);
  }

  assert.equal(await admin('configure', asset, usd.canisterId.toUint8Array()), 0);
  const deposit = 15n * unit + 3n;
  await paid(await approve(101n, deposit));
  assert.equal((await usd.allowance(alice, 101n)).allowance, 0n);
  await audit(0n);

  // F-04. Two gross debits reserve part of the wallet. A full exit must
  // fail without a receipt. Reserving exactly the remainder is permitted.
  const a = 4n * unit + 7n, b = 3n * unit + 9n, free = deposit - a - b;
  assert.equal(await prepare(102n, a), 0);
  assert.equal(await prepare(103n, b), 0);
  const first = await status(102n), second = await status(103n);
  assert.equal(await prepare(104n, deposit), 6);
  assert.equal((await status(104n)).status, 0);
  await audit(a + b);
  assert.equal(await prepare(105n, free), 0);
  const payout = await status(105n);
  const pull = await approve(106n, unit + 1n);
  for (const tx of [first, second, payout, pull]) {
    assert.deepEqual([tx.status, tx.attempts, tx.fee], [1, 0, fee]);
  }
  await audit(deposit);
  const clean = await usd.blocks();
  const peer = {canisterId:usd.canisterId, sender};
  await pic.stopCanister(peer);
  try {
    for (const tx of [first, second]) {
      assert.equal(await execute(tx.key), 16);
      await unchangedTerms(tx, 3, 1);
    }
  } finally { await pic.startCanister(peer); }
  await audit(deposit, a + b, 2);

  // G2. Independently observe the ledger's actual BadFee variant. The
  // exchange maps definite first refusals to 11 and an uncertain retry to 16.
  await changeFee(ctx, usd, release, raised);
  const probe = await usd.as(bo).icrc1_transfer({
    from_subaccount:[], to:account(alice), amount:unit, fee:[fee], memo:[], created_at_time:[],
  });
  assert.deepEqual(probe, {Err:{BadFee:{expected_fee:raised}}});
  await audit(deposit, a + b, 2);
  for (const tx of [payout, pull]) {
    assert.equal(await execute(tx.key), 11);
    await unchangedTerms(tx, 5, 1);
    assert.equal(await execute(tx.key), 13);
    await audit(a + b, a + b, 2);
  }
  assert.deepEqual(await usd.allowance(alice, pull.key),
    {allowance:pull.amount + fee, expires_at:[pull.expires]});
  assert.equal(await execute(first.key), 16);
  await unchangedTerms(first, 3, 2);
  assert.equal(await user('cancel_transfer', first.key), 9);
  assert.equal(await user('recover_transfer', first.key), 12);
  await audit(a + b, a + b, 2);
  assert.deepEqual(await usd.blocks(), clean);

  await changeFee(ctx, usd, release, fee);
  // The exhausted retry cannot be sent again. The other uncertain request
  // has one dated attempt left and must use its original fee and timestamp.
  assert.equal(await execute(first.key), 16);
  await unchangedTerms(first, 3, 2);
  assert.equal(await prepare(107n, deposit), 6);
  assert.equal(await prepare(108n, free), 0);
  await paid(await status(108n));
  await audit(a + b, a + b, 2);
  await unchangedTerms(second, 3, 1);
  await paid(await status(second.key));
  await audit(a, a, 1);

  // Seven ledger blocks fit in one complete history page. The second
  // BadFee alone could never prove what happened to the first attempt.
  const history = await usd.blocks();
  assert.equal(history.length, 7);
  await pic.advanceTime(25 * 60 * 60 * 1000);
  await pic.tick(2);
  assert.equal((await usd.allowance(alice, pull.key)).allowance, 0n);
  assert.equal(await user('recover_transfer', first.key), 0);
  await unchangedTerms(first, 7, 2);
  assert.equal(await user('recover_transfer', first.key), 0);
  assert.equal(await execute(first.key), 13);
  await audit(0n);
  assert.deepEqual(await usd.blocks(), history);
  assert.equal(await prepare(109n, a), 0);
  await paid(await status(109n));
  await audit(0n);
  assert.deepEqual([custody, costs], [0n, 6n * fee]);
  const result = {ledger:release.tag, wasm:release.hash, upgrades:2,
    feeAtoms:[fee, raised, fee].map(String), firstRefusals:2, recoveredAbsent:1,
    successfulPayouts:3, totalFees:costs.toString(), finalReserve:custody.toString()};
  console.log(JSON.stringify(result));
  return result;
}
