// Test-only peers. Each simulated symbol is an independent official ledger in
// the same PocketIC instance as the RSX canister. No public ledger IDs are used.
import './chunked.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

export const identity = n => Principal.selfAuthenticating(Uint8Array.of(n));
export const [alice, bo, cy] = [2, 3, 4].map(identity);
export const assets = [
  ['ckUSDC', 6, 1_000n],
  ['ckBTC', 8, 10n],
  ['ckETH', 18, 2_000_000_000_000n],
  ['ICP', 8, 10_000n],
  ['ckSOL', 9, 5_000n],
];
export const account = owner => ({owner, subaccount: []});
export const nowNs = async pic => BigInt(Math.trunc(await pic.getTime())) * 1_000_000n;

export function memo(key) {
  const bytes = Buffer.alloc(12);
  bytes.write('MDX1', 0, 'ascii');
  bytes.writeBigUInt64BE(key, 4);
  return new Uint8Array(bytes);
}

export function spender(owner, key) {
  const bytes = Buffer.alloc(32);
  bytes.writeBigUInt64BE(key, 24);
  return {owner, subaccount: [new Uint8Array(bytes)]};
}

function pinnedLedger() {
  const path = name => fileURLToPath(new URL('../../ledger-fixtures/' + name, import.meta.url));
  const pin = JSON.parse(readFileSync(path('release.json')));
  const verified = JSON.parse(execFileSync(process.execPath, [path('pin.mjs')]));
  assert.deepEqual(verified, pin, 'ledger pin and recorded release must agree');
  const wasm = readFileSync(path('.cache/ic-icrc1-ledger.wasm.gz'));
  const hash = pin.fileHash['ic-icrc1-ledger.wasm.gz'];
  assert.equal(createHash('sha256').update(wasm).digest('hex'), hash);
  const candid = readFileSync(path('.cache/ledger.did'));
  assert.equal(createHash('sha256').update(candid).digest('hex'), pin.fileHash['ledger.did']);
  const js = execFileSync('didc', ['bind', '--target', 'js', path('.cache/ledger.did')]);
  return {wasm, hash, binding: import('data:text/javascript;base64,' + js.toString('base64'))};
}

async function checkHash(pic, sender, canisterId, expected) {
  const reply = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], reply);
  assert.equal(Buffer.from(status.module_hash[0]).toString('hex'), expected, 'installed ledger hash');
}

export async function installLedgers({pic, sender, canisterId: exchange}, extraOwners = [], archiveAsset = -1) {
  const {wasm, hash, binding} = pinnedLedger();
  const {init, idlFactory} = await binding;
  const peers = [];
  for (const [asset, [symbol, decimals, fee]] of assets.entries()) {
    const unit = 10n ** BigInt(decimals);
    // Keep the 18-decimal fixture below the standard ledger's supply limit.
    const initial = (asset === 0 ? 50_000n : 3n) * unit;
    const owners = asset < 2 ? [alice, bo, ...extraOwners] : [alice, bo];
    assert.equal(new Set(owners.map(who => who.toText())).size, owners.length);
    const arg = IDL.encode(init({IDL}), [{Init: {
      token_symbol: symbol, token_name: 'Local test ' + symbol, decimals: [decimals],
      transfer_fee: fee, fee_collector_account: [], feature_flags: [{icrc2: true}],
      minting_account: account(identity(99)), max_memo_length: [32], metadata: [],
      initial_balances: owners.map(who => [account(who), initial]),
      archive_options: {
        trigger_threshold: asset === archiveAsset ? 5n : 100n,
        num_blocks_to_archive: asset === archiveAsset ? 5n : 50n,
        controller_id: sender,
        cycles_for_archive_creation: [30_000_000_000_000n], more_controller_ids: [],
        max_transactions_per_response: [], max_message_size_bytes: [], node_max_memory_size_bytes: [],
      },
      index_principal: [],
    }}]);
    const {actor, canisterId} = await pic.setupCanister({
      sender, controllers: [sender], cycles: 100_000_000_000_000n, wasm, idlFactory, arg,
    });
    await checkHash(pic, sender, canisterId, hash);
    assert.equal(await actor.is_ledger_ready(), true);
    assert.equal(await actor.icrc1_symbol(), symbol);
    assert.equal(await actor.icrc1_decimals(), decimals);
    assert.equal(await actor.icrc1_fee(), fee);
    const as = who => {
      const client = pic.createActor(idlFactory, canisterId);
      client.setPrincipal(who);
      return client;
    };
    const balance = who => actor.icrc1_balance_of(account(who));
    const reserve = () => balance(exchange);
    const allowance = (who, key) => actor.icrc2_allowance({
      account: account(who), spender: spender(exchange, key),
    });
    const blocks = async () => {
      const page = await actor.icrc3_get_blocks([{start: 0n, length: 100n}]);
      const all = [...page.blocks];
      for (const route of page.archived_blocks) {
        assert.equal(asset, archiveAsset);
        const [cid, method] = route.callback;
        const directory = await actor.icrc3_get_archives({from: []});
        assert.ok(directory.some(r => r.canister_id.toText() === cid.toText()));
        assert.equal(method, 'icrc3_get_blocks');
        const archive = pic.createActor(idlFactory, cid);
        const older = await archive.icrc3_get_blocks(route.args);
        assert.deepEqual(older.archived_blocks, []);
        all.push(...older.blocks);
      }
      all.sort((a, b) => Number(a.id - b.id));
      assert.equal(page.log_length, BigInt(all.length));
      assert.ok(all.every((block, i) => block.id === BigInt(i)));
      return all;
    };
    const approve = async (who, amount, key, expires) => {
      const request = {
        from_subaccount: [], spender: spender(exchange, key), fee: [fee],
        expected_allowance: [0n], amount: amount + fee, expires_at: [expires],
        memo: [memo(key)], created_at_time: [await nowNs(pic)],
      };
      const result = await as(who).icrc2_approve(request);
      assert.ok('Ok' in result, 'ledger refused approval for ' + symbol);
      assert.deepEqual(await allowance(who, key), {allowance: amount + fee, expires_at: [expires]});
      return result.Ok;
    };
    const push = async (who, amount, key) => {
      const result = await as(who).icrc1_transfer({
        from_subaccount: [], to: account(exchange), amount, fee: [fee],
        memo: [memo(key)], created_at_time: [await nowNs(pic)],
      });
      assert.ok('Ok' in result, 'ledger refused push for ' + symbol);
      return result.Ok;
    };
    assert.equal(await reserve(), 0n);
    assert.equal(await balance(alice), initial);
    assert.equal(await balance(bo), initial);
    peers.push({asset, symbol, decimals, unit, fee, initial, canisterId, actor, as,
      approve, push, blocks, balance, reserve, allowance});
  }
  assert.equal(new Set(peers.map(ledger => ledger.canisterId.toText())).size, assets.length);
  return peers;
}

// Inspect the ledger's own ICRC-3 receipt, independent of the exchange's view.
export async function checkReceipt(ledger, index, {from, to, amount, key, pull, created}) {
  const block = (await ledger.blocks()).find(b => b.id === index);
  assert.ok(block, ledger.symbol + ' block ' + index);
  const tx = new Map(new Map(block.block.Map).get('tx').Map);
  const blobs = name => tx.get(name).Array.map(field => Buffer.from(field.Blob));
  const owner = principal => Buffer.from(principal.toUint8Array());
  assert.equal(tx.get('op').Text, 'xfer');
  assert.equal(tx.get('amt').Nat, amount);
  assert.equal(tx.get('fee').Nat, ledger.fee);
  assert.deepEqual(blobs('from'), [owner(from)]);
  assert.deepEqual(blobs('to'), [owner(to)]);
  assert.deepEqual(Buffer.from(tx.get('memo').Blob), Buffer.from(memo(key)));
  if (created !== undefined) assert.equal(tx.get('ts').Nat, created);
  if (pull) {
    assert.deepEqual(blobs('spender'), [owner(to), Buffer.from(spender(to, key).subaccount[0])]);
  } else {
    assert.equal(tx.has('spender'), false);
  }
}

// Obtain the balance and withdrawal restrictions in one owner query. The
// previous client continues to decode wallet() as it did before the upgrade.
export async function guardedWallet(call) {
  const {wallet,frozen}=await call('wallet_status');
  assert.equal(wallet.assets.length, frozen.length);
  return {...wallet,assets:wallet.assets.map((a,i)=>({...a,frozen:frozen[i]}))};
}
