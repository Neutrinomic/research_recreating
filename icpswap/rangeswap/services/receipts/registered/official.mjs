import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {installPeer} from '../../fees/test/registry.mjs';
import {seed as setupRegistry, bytes, digest} from '../../registry/test/wallet.mjs';
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory} from '../../../peers/ledger/idl.mjs';
import {alice, bob, named, deadline, intent, install, waitFor} from '../../../test/rehearse.mjs';
import {releases, verified} from '../../../test/official/release.mjs';
export {args} from '../../../test/chunked.mjs';

// Minimal Candid subtype of the shared ledger.did constructor. Optional
// configuration uses ledger defaults. Calls use only standard ICRC methods.
const lp = named('receipt-lp');
const account = (owner, sub) => ({owner, subaccount: sub ? [sub] : []});
const Account = IDL.Record({owner: IDL.Principal, subaccount: IDL.Opt(IDL.Vec(IDL.Nat8))});
const Init = IDL.Variant({Init: IDL.Record({
  minting_account: Account, transfer_fee: IDL.Nat, token_symbol: IDL.Text, token_name: IDL.Text,
  metadata: IDL.Vec(IDL.Tuple(IDL.Text, IDL.Variant({Text: IDL.Text}))),
  initial_balances: IDL.Vec(IDL.Tuple(Account, IDL.Nat)),
  feature_flags: IDL.Opt(IDL.Record({icrc2: IDL.Bool})),
  archive_options: IDL.Record({num_blocks_to_archive: IDL.Nat64, trigger_threshold: IDL.Nat64,
    controller_id: IDL.Principal, cycles_for_archive_creation: IDL.Opt(IDL.Nat64)}),
})});

export async function deploy({canisterId, sender, pic}, index) {
  const {wasm, archiveHash} = await verified(releases[index]);
  const fee = BigInt(index + 2);
  const arg = IDL.encode([Init], [{Init: {
    minting_account: account(named('minter' + index)), transfer_fee: fee,
    token_name: 'Local Token ' + index, token_symbol: 'TEST' + index, metadata: [],
    initial_balances: index ? [[account(alice), 13_002n]] : [[account(lp), 2996n], [account(alice), 10_000n]],
    feature_flags: [{icrc2: true}],
    archive_options: {num_blocks_to_archive: 5n, trigger_threshold: 6n, controller_id: sender,
      cycles_for_archive_creation: [5_000_000_000_000n]},
  }}]);
  const id = await install({pic, sender}, wasm, arg);
  const actor = pic.createActor(idlFactory, id);
  actor.setPrincipal(alice);
  assert.equal(await actor.icrc1_fee(), fee);
  const standards = (await actor.icrc1_supported_standards()).map(s => s.name);
  for (const name of ['ICRC-1', 'ICRC-2', 'ICRC-3']) assert.ok(standards.includes(name), name);
  return {actor, id, archiveHash};
}

async function archiveActor({pic, sender}, {archiveHash}, route, range) {
  const {args, callback: [id, method]} = route;
  assert.equal(method, 'icrc3_get_blocks');
  assert.deepEqual(args, range);
  const status = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(id),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: id}]),
  });
  const [info] = IDL.decode([IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], status);
  assert.equal(Buffer.from(info.module_hash[0]).toString('hex'), archiveHash);
  return pic.createActor(idlFactory, id);
}

const fields = value => {
  const result = Object.fromEntries(value.Map);
  assert.equal(Object.keys(result).length, value.Map.length);
  return result;
};

export async function readTransfer(ctx, peer, block, archived) {
  const range = [{start: block, length: 1n}];
  let h = await peer.actor.icrc3_get_blocks(range);
  assert.ok(h.log_length > block);
  if (archived) {
    assert.equal(h.archived_blocks.length, 1);
    assert.equal(h.blocks.length, 0);
    const archive = await archiveActor(ctx, peer, h.archived_blocks[0], range);
    h = await archive.icrc3_get_blocks(range);
  }
  assert.equal(h.archived_blocks.length, 0);
  assert.equal(h.blocks.length, 1);
  assert.equal(h.blocks[0].id, block);
  const top = fields(h.blocks[0].block);
  assert.equal(top.phash.Blob.length, 32);
  assert.equal(top.btype, undefined);
  const tx = fields(top.tx);
  assert.equal(tx.op.Text, 'xfer');
  assert.ok(tx.ts.Nat > 0n && top.ts.Nat >= tx.ts.Nat);
  assert.equal(tx.memo.Blob.length, 24);
  return tx;
}

export function checkTransfer(tx, from, to, debit, fee, spender) {
  const encode = ({owner, subaccount}) => ({
    Array: [owner.toUint8Array(), ...subaccount].map(Blob => ({Blob})),
  });
  assert.deepEqual(tx.from, encode(from));
  assert.deepEqual(tx.to, encode(to));
  assert.deepEqual(tx.spender, spender && encode(spender));
  assert.equal(tx.fee.Nat, fee);
  assert.equal(tx.amt.Nat, debit - fee);
}
export async function seed(ctx) {
  const {pic, canisterId: pool, sender, callAs, call, baseline} = ctx;
  const as = who => (name, ...args) => callAs(who, baseline, name, ...args);
  const desk = as(alice), outsider = as(bob);

  assert.equal(baseline.wasmSha256, '688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0');
  assert.equal(baseline.wire.configure, undefined);
  const maker = as(lp);
  const b = await deploy(ctx, 1), a = await deploy(ctx, 0);
  assert.ok(a.id.toText() < b.id.toText());
  const dir=fileURLToPath(new URL('../../../target/reg11-strict/release/build/', import.meta.url));
  assert.equal(digest(await readFile(dir+'registry.manifest.json')), '32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739');
  const {id:registry, wire, hash} = await installPeer(ctx,'registry',dir);
  assert.equal(hash, '17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a');
  const {gov, govern, a:creator, bank, alice:owner, expires:until} =
    await setupRegistry({...ctx,canisterId:registry,baseline:{wire}});
  assert.equal(new Set([alice,bob,lp,registry,pool,sender,a.id,b.id,owner,gov].map(x=>x.toText())).size,10);
  assert.equal(await call(baseline, 'authorize_registry', bytes(registry)), true);
  await pic.updateCanisterSettings({sender,canisterId:pool,controllers:[gov,registry]});
  const price = [0n, 1n << 32n, 0n];
  assert.equal(await outsider('activate_pool', 1n, bytes(lp), bytes(a.id), bytes(b.id), 2n, 3n,
    3000, 60, price), false);
  assert.equal(await govern('set_token',bytes(a.id),2n,true),0);
  assert.equal(await govern('set_token',bytes(b.id),3n,true),0);
  assert.equal(await govern('approve_hash',[...Buffer.from(baseline.wasmSha256,'hex')]),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);
  await bank.mint(owner,12n);
  await bank.approve(owner,10n);
  assert.equal((await creator('move_funds',6n,2,8n,2n,until)).state,2);
  const issued = await creator('issue',7n,bytes(a.id),bytes(b.id),3000,3n,until);
  assert.equal(issued.state,4);
  const submitted = await creator('create_pool',8n,issued.ticket,price,until);
  const current = (await creator('pool_by_creation',submitted.creation)).some;
  assert.equal(current.phase,3);
  assert.equal(Principal.fromUint8Array(current.id).toText(),pool.toText());
  assert.equal(Buffer.from(current.hash).toString('hex'),baseline.wasmSha256);
  assert.deepEqual(await creator('create_pool',8n,issued.ticket,price,until),submitted);
  assert.equal(await as(gov)('set_mode',0),true);
  console.log('REGISTERED_ICRC', JSON.stringify({pool:baseline.wasmSha256, registry:hash,
    creation:String(submitted.creation), priceLedger:bank.hash}));
  const expires = await deadline(pic);
  const empty = await desk('metadata');
  assert.deepEqual([empty.inventory0, empty.inventory1], [0n, 0n]);
  for (const token of [a, b]) assert.equal(await token.actor.icrc1_balance_of(account(pool)), 0n);

  // The maker has no unsolicited vault credit. Alice pays the maker's
  // staging subaccount. The maker then deposits and opens a one-sided range.
  const makerStage = account(pool, Uint8Array.from(await maker('staging_subaccount')));
  assert.deepEqual(await b.actor.icrc1_transfer({
    to: makerStage, amount: 2999n, fee: [3n], from_subaccount: [], memo: [], created_at_time: [],
  }), {Ok: 1n});
  assert.equal((await maker('balances')).available1, 0n);
  assert.equal(await maker('submit', intent(1, 3, 2999, {zero_for_one:false, expires})), 0);
  const depositLP = await waitFor(pic, maker, 1n);
  assert.equal(depositLP.funding.block.some, 2n);
  assert.equal(await maker('verify_receipt', 1n, 0, 2n), true);
  assert.equal((await maker('balances')).available1, 2996n);
  assert.equal(await maker('liquidity', {
    id: 2n, op: 1, position: 0n, lower: -60, upper: 0,
    desired0: 0n, desired1: 2996n, minimum0: 0n, minimum1: 0n, liquidity: [1000215n],
    limit: 0, order: 0n, other: Principal.anonymous().toUint8Array(), subaccount: [],
    fee0:2n, fee1:3n, expires,
  }), 0);
  const position = await maker('position', 1n);
  assert.deepEqual([position.lower, position.upper, position.liquidity], [-60, 0, [1000215n, 0n]]);
  assert.equal((await maker('balances')).available1, 0n);
  assert.equal(await b.actor.icrc1_balance_of(makerStage), 0n);
  console.log('Activated empty pool', JSON.stringify({
    pool: baseline.wasmSha256, initialInventory:[0,0], initialVaults:[0,0], lpAmount:2996,
    range:[-60,0], liquidity:1000215, registry: registry.toText(),
  }));
  const wallet = account(alice), vault = account(pool);
  const destination = account(alice, Uint8Array.from({length: 32}, (_, i) => i + 1));
  const staging = account(pool, Uint8Array.from(await desk('staging_subaccount')));
  const probe = async (id, leg, block) => {
    const before = await desk('operation', id);
    assert.equal(await desk('verify_receipt', id, leg, block), true);
    assert.equal(await desk('verify_receipt', id, leg, block - 1n), false);
    assert.equal(await desk('verify_receipt', id, leg, 100000n), false);
    assert.equal(await outsider('verify_receipt', id, leg, block), false);
    assert.equal(await desk('reconcile_at', id, leg, block), false);
    assert.deepEqual(await desk('operation', id), before);
  };
  const submit = async (request, decision, owner = desk) => {
    assert.equal(await owner('submit', request), 0);
    const result = await waitFor(pic, owner, request.id);
    assert.equal(result.decision, decision);
    return result;
  };
  const approval = (amount, expected) => a.actor.icrc2_approve({
    spender: vault, amount, fee: [2n], expected_allowance: [expected], expires_at: [expires],
    from_subaccount: [], memo: [], created_at_time: [],
  });
  const grant = async () => (await a.actor.icrc2_allowance({account: wallet, spender: vault})).allowance;
  async function audit(expected, free, paidFees, held = 0n) {
    const accounts = [wallet, staging, vault, destination];
    const balances = await Promise.all(accounts.map(ac => a.actor.icrc1_balance_of(ac)));
    balances.push(await b.actor.icrc1_balance_of(wallet), await b.actor.icrc1_balance_of(vault));
    assert.deepEqual(balances, expected);
    for (const [i, token] of [a, b].entries()) {
      const total = await token.actor.icrc1_total_supply();
      assert.equal(total, 12_996n - paidFees[i]);
      const lpBalance = await token.actor.icrc1_balance_of(account(lp));
      assert.equal(lpBalance, i ? 0n : 2996n);
      assert.equal(total, (i ? balances.slice(4) : balances.slice(0,4)).reduce((x,y) => x + y) + lpBalance);
    }
    const meta = await desk('metadata');
    const funds = await desk('balances');
    assert.deepEqual([funds.available0, funds.available1, funds.reserved0, funds.reserved1], [free, 0n, held, 0n]);
    assert.deepEqual([meta.inventory0 + free + held, meta.inventory1], [balances[2], balances[5]]);
  }

  await audit([10000n, 0n, 0n, 0n, 10000n, 2996n], 0n, [0n, 0n]);
  // ICRC-1. Top-up, refused foreign sweep, the correct owner's sweep.
  assert.deepEqual(await a.actor.icrc1_transfer({
    to: staging, amount: 100n, fee: [2n], from_subaccount: [], memo: [], created_at_time: [],
  }), {Ok: 2n});
  const sweep = intent(1, 3, 100, {expires});
  if (baseline.wire.operator_limits) {
    const before = await desk('metadata');
    assert.equal(await outsider('submit', sweep), 5);
    assert.deepEqual(await outsider('list_operations', 0n, 32), []);
    assert.deepEqual(await desk('metadata'), before);
  } else {
    const denied = await submit(sweep, 4, outsider);
    assert.equal(denied.funding.state, 5);
  }
  await audit([9898n, 100n, 0n, 0n, 10000n, 2996n], 0n, [2n, 0n]);
  const staged = await submit(sweep, 5);
  assert.equal(staged.funding.block.some, 3n);
  const sweepTx = await readTransfer(ctx, a, 3n, false);
  checkTransfer(sweepTx, staging, vault, 100n, 2n);
  await probe(1n, 0, 3n);
  await audit([9898n, 0n, 98n, 0n, 10000n, 2996n], 98n, [4n, 0n]);

  // ICRC-2. An outdated expected allowance cannot overwrite the grant.
  assert.deepEqual(await approval(102n, 0n), {Ok: 4n});
  assert.equal((await approval(42n, 0n)).Err.AllowanceChanged.current_allowance, 102n);
  const deposit = await submit(intent(2, 4, 100, {expires}), 5);
  assert.equal(deposit.funding.block.some, 5n);
  assert.equal(await grant(), 0n);
  await audit([9794n, 0n, 198n, 0n, 10000n, 2996n], 198n, [8n, 0n]);
  await pic.tick(20);
  assert.deepEqual(await readTransfer(ctx, a, 3n, true), sweepTx);
  await probe(1n, 0, 3n);
  const paid = await submit(intent(3, 5, 198, {expires, subaccount: [...destination.subaccount[0]]}), 6);
  assert.equal(paid.output.block.some, 6n);
  checkTransfer(await readTransfer(ctx, a, 6n, false), vault, destination, 198n, 2n);
  await audit([9794n, 0n, 0n, 196n, 10000n, 2996n], 0n, [10n, 0n]);
// Both ledgers commit, and replay leaves both physical token histories unchanged.
  assert.deepEqual(await approval(4002n, 0n), {Ok: 7n});
  const request = intent(4, 2, 4000, {expires, partial: true, minimum: 2995n});
  const swap = await submit(request, 2);
  assert.deepEqual([swap.used, swap.gross, swap.fee], [3015n, 2995n, 10n]);
  assert.deepEqual([swap.funding, swap.output, swap.refund].map(x => x.block.some), [8n, 3n, 9n]);
  assert.equal(await grant(), 0n);
  const funding = await readTransfer(ctx, a, 8n, false);
  const refund = await readTransfer(ctx, a, 9n, false);
  const output = await readTransfer(ctx, b, 3n, false);
  checkTransfer(funding, wallet, vault, 4002n, 2n, vault);
  checkTransfer(refund, vault, wallet, 985n, 2n);
  checkTransfer(output, vault, wallet, 2995n, 3n);
  assert.equal(new Set([funding, refund, output].map(tx => Buffer.from(tx.memo.Blob).toString('hex'))).size, 3);
  assert.deepEqual(await submit(request, 2), swap);
  assert.equal(await desk('submit', {...request, amount: 4001n}), 2);
  await probe(4n, 0, 8n);
  await probe(4n, 1, 3n);
  await probe(4n, 2, 9n);
  await audit([6773n, 0n, 3015n, 196n, 12992n, 1n], 0n, [16n, 3n]);

  // A second archive batch moves the pull and refund. Revoke a fresh grant
  // before spending it and require refusal with no additional ledger debit.
  assert.deepEqual(await approval(102n, 0n), {Ok: 10n});
  assert.deepEqual(await approval(0n, 102n), {Ok: 11n});
  if (baseline.wire.operator_limits) {
    assert.equal(await desk('submit',intent(5,4,100,{expires})),5);
    assert.equal((await desk('operation',5n)).id,0n);
  } else {
    assert.equal((await submit(intent(5, 4, 100, {expires}), 4)).funding.state, 5);
  }
  await pic.tick(20);
  assert.deepEqual(await readTransfer(ctx, a, 8n, true), funding);
  assert.deepEqual(await readTransfer(ctx, a, 9n, true), refund);
  await probe(4n, 0, 8n);
  await probe(4n, 2, 9n);
  await probe(3n, 1, 6n);
  await audit([6769n, 0n, 3015n, 196n, 12992n, 1n], 0n, [20n, 3n]);
  // Recreate the same gross withdrawal, fee, owner, ledger and subaccount
  // with a new request number. Stop the local ledger before dispatch so
  // the user has no decision, then offer the first withdrawal's real block.
  assert.deepEqual(await approval(200n, 0n), {Ok: 12n});
  assert.equal((await submit(intent(6, 4, 198, {expires}), 5)).funding.block.some, 13n);
  await audit([6567n, 0n, 3213n, 196n, 12992n, 1n], 198n, [24n, 3n]);
  const second = intent(7, 5, 198, {expires, subaccount: [...destination.subaccount[0]]});
  const control = {canisterId: a.id, sender};
  await pic.stopCanister(control);
  let held;
  try {
    assert.equal(await desk('submit', second), 0);
    held = await waitFor(pic, desk, 7n, op => op.output.state === 3);
    assert.equal(held.settled, false);
  } finally {
    await pic.startCanister(control);
  }
  assert.equal(await desk('verify_receipt', 3n, 1, 6n), true);
  assert.equal(await desk('verify_receipt', 7n, 1, 6n), false);
  assert.equal(await desk('reconcile_at', 7n, 1, 6n), false);
  assert.equal(await desk('reconcile_at', 7n, 1, 13n), false);
  assert.equal(await desk('reconcile_at', 7n, 1, 14n), false);
  assert.equal(await desk('submit', second), 0);
  assert.equal(await desk('resume', 7n), false);
  assert.deepEqual(await desk('operation', 7n), held);
  await audit([6567n, 0n, 3213n, 196n, 12992n, 1n], 0n, [24n, 3n], 198n);
  for (const [peer, length] of [[a, 14n], [b, 4n]]) {
    assert.equal((await peer.actor.icrc3_get_blocks([{start: 0n, length: 1n}])).log_length, length);
  }
  console.log('Official ICRC ledgers', JSON.stringify({
    pool: baseline.wasmSha256, releases, ledgerBlocks: [14, 4], heldAfterForeignReceipt: 198,
  }));
}
