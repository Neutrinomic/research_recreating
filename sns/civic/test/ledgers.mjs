// Local PocketIC fixtures. These helpers never connect to a live ledger.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {getCrc32, Principal} from '@icp-sdk/core/principal';

const ICP = 'ledger-canister.wasm.gz';
const CIV = 'ic-icrc1-ledger.wasm.gz';
export const images = Object.freeze({
  [ICP]: '70ac783a6c508fcce72f2107d938ef0b6290837742dc1003d1ad7b76525b4e24',
  [CIV]: '6cbd5b217bfadc7225af9a40295966a8168c63108aeceaf0acf95d6309d10815',
});

const Blob = IDL.Vec(IDL.Nat8);
const Account = IDL.Record({owner: IDL.Principal, subaccount: IDL.Opt(Blob)});
const Tokens = IDL.Record({e8s: IDL.Nat64});
// Use the full record. The ICP ledger can decode a partial optional
// archive configuration as None, leaving every block on the ledger.
const ArchiveOptions = IDL.Record({
  num_blocks_to_archive: IDL.Nat64, trigger_threshold: IDL.Nat64, controller_id: IDL.Principal,
  node_max_memory_size_bytes: IDL.Opt(IDL.Nat64), max_message_size_bytes: IDL.Opt(IDL.Nat64),
  more_controller_ids: IDL.Opt(IDL.Vec(IDL.Principal)), cycles_for_archive_creation: IDL.Opt(IDL.Nat64),
  max_transactions_per_response: IDL.Opt(IDL.Nat64),
});
const IcpInit = IDL.Record({
  minting_account: IDL.Text,
  icrc1_minting_account: IDL.Opt(Account),
  initial_values: IDL.Vec(IDL.Tuple(IDL.Text, Tokens)),
  send_whitelist: IDL.Vec(IDL.Principal),
  transfer_fee: IDL.Opt(Tokens),
  archive_options: IDL.Opt(ArchiveOptions),
});
const CivInit = IDL.Record({
  index_principal: IDL.Opt(IDL.Principal),
  minting_account: Account,
  transfer_fee: IDL.Nat,
  decimals: IDL.Opt(IDL.Nat8),
  token_symbol: IDL.Text,
  token_name: IDL.Text,
  metadata: IDL.Vec(IDL.Tuple(IDL.Text, IDL.Variant({Text: IDL.Text}))),
  initial_balances: IDL.Vec(IDL.Tuple(Account, IDL.Nat)),
  archive_options: ArchiveOptions,
});
const Transfer = IDL.Record({
  from_subaccount: IDL.Opt(Blob), to: Account, amount: IDL.Nat, fee: IDL.Opt(IDL.Nat),
  memo: IDL.Opt(Blob), created_at_time: IDL.Opt(IDL.Nat64),
});
const TransferResult = IDL.Variant({
  Ok: IDL.Nat,
  Err: IDL.Variant({
    BadFee: IDL.Record({expected_fee: IDL.Nat}),
    BadBurn: IDL.Record({min_burn_amount: IDL.Nat}),
    InsufficientFunds: IDL.Record({balance: IDL.Nat}),
    TooOld: IDL.Null,
    CreatedInFuture: IDL.Record({ledger_time: IDL.Nat64}),
    TemporarilyUnavailable: IDL.Null,
    Duplicate: IDL.Record({duplicate_of: IDL.Nat}),
    GenericError: IDL.Record({error_code: IDL.Nat, message: IDL.Text}),
  }),
});

function account(owner, bytes = []) {
  assert.ok(bytes.length === 0 || bytes.length === 32);
  return {owner, subaccount: bytes.length ? [Uint8Array.from(bytes)] : []};
}

// The ICP init interface still uses legacy text account identifiers.
function icpAddress(owner) {
  const hash = createHash('sha224').update('\x0Aaccount-id')
    .update(owner.toUint8Array()).update(new Uint8Array(32)).digest();
  return getCrc32(hash).toString(16).padStart(8, '0') + hash.toString('hex');
}

async function install(pic, sender, canisterId, file, type, init) {
  const wasm = await readFile(new URL('../target/ledgers/' + file, import.meta.url));
  assert.equal(createHash('sha256').update(wasm).digest('hex'), images[file], file);
  const arg = IDL.encode([IDL.Variant({Init: type})], [{Init: init}]);
  await pic.installCode({sender, canisterId, wasm, arg});
  const reply = await pic.updateCall({
    sender, canisterId: Principal.managementCanister(), method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const [status] = IDL.decode([IDL.Record({module_hash: IDL.Opt(Blob)})], new Uint8Array(reply));
  assert.equal(Buffer.from(status.module_hash[0]).toString('hex'), images[file]);
}

export async function readNat(pic, canisterId, method, types = [], args = []) {
  const reply = await pic.queryCall({canisterId, method, arg: IDL.encode(types, args)});
  return IDL.decode([IDL.Nat], new Uint8Array(reply))[0];
}

export const indexHash = 'ae8c1887d0bfdb3d0e162c163941bc8dda0bd5c5223da1a726b7795c1c0b35a2';
export async function indexModule() {
  const wasm = await readFile(new URL('./fixture/ic-icrc1-index-ng.wasm.gz', import.meta.url));
  assert.equal(createHash('sha256').update(wasm).digest('hex'),indexHash);
  return wasm;
}
export async function installIndex(pic,sender,canisterId,ledger_id) {
  const interval = IDL.Opt(IDL.Nat64);
  const init = IDL.Record({
    ledger_id:IDL.Principal, retrieve_blocks_from_ledger_interval_seconds:interval,
    min_retrieve_blocks_from_ledger_interval_seconds:interval,
    max_retrieve_blocks_from_ledger_interval_seconds:interval,
  });
  const arg = IDL.encode([IDL.Opt(IDL.Variant({Init:init}))], [[{Init:{
    ledger_id, retrieve_blocks_from_ledger_interval_seconds:[],
    min_retrieve_blocks_from_ledger_interval_seconds:[],
    max_retrieve_blocks_from_ledger_interval_seconds:[],
  }}]]);
  await pic.installCode({sender, canisterId, wasm:await indexModule(), arg});
}

export async function installLedgers(pic, sender, config, buyers,
  {archive = false, rewards = null, civMint, ledgerIndex = config.index, indexLedger = config.token} = {}) {
  // Only an enabled fresh launch grants CIV issuance to governance, on an
  // account distinct from treasury. The handoff test can inject a wrong mint.
  const mint = Principal.selfAuthenticating(new TextEncoder().encode('civic-local-unused-mint'));
  const {icp, token, swap, governance, icp_fee, token_fee, pool, reserve} = config;
  const issuer = civMint ? account(civMint.owner, civMint.subaccount)
    : rewards?.initial_reward_rate_basis_points > 0n
      ? account(governance, new Uint8Array(32).fill(0x52)) : account(mint);
  for (const principal of [sender, swap, governance, ...buyers]) {
    assert.notEqual(principal.toText(), mint.toText());
    if (principal.toText() === issuer.owner.toText()) {
      assert.equal(principal.toText(), governance.toText());
      assert.ok(issuer.subaccount[0]?.some(byte => byte !== 0), 'CIV mint cannot be the treasury');
    }
  }
  const funded = 50n * 100_000_000n;
  const options = {
    num_blocks_to_archive: archive ? 4n : 10_000n, trigger_threshold: archive ? 6n : 100_000n,
    controller_id: sender, node_max_memory_size_bytes: [], max_message_size_bytes: [],
    more_controller_ids: [], cycles_for_archive_creation: [], max_transactions_per_response: [],
  };
  await install(pic, sender, icp, ICP, IcpInit, {
    minting_account: icpAddress(mint),
    icrc1_minting_account: [account(mint)],
    initial_values: buyers.map(owner => [icpAddress(owner), {e8s: funded}]),
    send_whitelist: [],
    transfer_fee: [{e8s: icp_fee}],
    archive_options: archive ? [options] : [],
  });
  await install(pic, sender, token, CIV, CivInit, {
    index_principal: ledgerIndex ? [ledgerIndex] : [],
    minting_account: issuer,
    transfer_fee: token_fee,
    decimals: [8],
    token_symbol: 'CIV',
    token_name: 'Civic',
    metadata: [],
    initial_balances: [[account(swap), pool], [account(governance), reserve]],
    archive_options: options,
  });
  if (config.index) await installIndex(pic,sender,config.index,indexLedger);
  assert.equal(await readNat(pic, icp, 'icrc1_fee'), icp_fee);
  assert.equal(await readNat(pic, token, 'icrc1_fee'), token_fee);
  const reply = await pic.queryCall({
    canisterId: token, method: 'icrc1_minting_account', arg: IDL.encode([], []),
  });
  const [[installed]] = IDL.decode([IDL.Opt(Account)], new Uint8Array(reply));
  assert.equal(installed?.owner.toText(), issuer.owner.toText());
  assert.deepEqual(installed.subaccount, issuer.subaccount);
  assert.equal(await readNat(pic, icp, 'icrc1_total_supply'), BigInt(buyers.length) * funded);
  assert.equal(await readNat(pic, token, 'icrc1_total_supply'), pool + reserve);
  assert.equal(await balance(pic, token, swap), pool);
  assert.equal(await balance(pic, token, governance), reserve);
}

export async function balance(pic, ledger, owner, subaccountBytes = []) {
  return readNat(pic, ledger, 'icrc1_balance_of', [Account], [account(owner, subaccountBytes)]);
}

// A fresh user transfer. The app's own retriable transfers use the Rust adapter.
export async function transfer(pic, ledger, from, to, subaccountBytes, amount, fee) {
  const request = {
    from_subaccount: [], to: account(to, subaccountBytes), amount, fee: [fee],
    memo: [], created_at_time: [],
  };
  const reply = await pic.updateCall({
    canisterId: ledger, sender: from, method: 'icrc1_transfer', arg: IDL.encode([Transfer], [request]),
  });
  const [result] = IDL.decode([TransferResult], new Uint8Array(reply));
  assert.ok('Ok' in result, 'Ledger transfer failed with ' + Object.keys(result.Err ?? {}).join(', '));
  return result.Ok;
}
