import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {seed as setupRegistry, bytes, client, digest, install} from '../../registry/test/wallet.mjs';
import {idlFactory} from '../../../peers/ledger/idl.mjs';
import {verified, releases} from '../../../test/official/release.mjs';
import {formatAmount, openFundingJournal, pair, reviewStandard, route, standardWallet} from '../../standard-review/review.mjs';
export {args} from '../../registry/test/wallet.mjs';

const POOL = '688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0';
const REGISTRY = '17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a';
const fixture = fileURLToPath(new URL('../../../target/candidate11/', import.meta.url));
const account = owner => ({owner, subaccount: []});
const Account = IDL.Record({owner: IDL.Principal, subaccount: IDL.Opt(IDL.Vec(IDL.Nat8))});
const flags = IDL.Opt(IDL.Record({icrc2: IDL.Bool}));
const Init = IDL.Variant({Init: IDL.Record({
  minting_account: Account, transfer_fee: IDL.Nat, token_symbol: IDL.Text, token_name: IDL.Text,
  metadata: IDL.Vec(IDL.Tuple(IDL.Text, IDL.Variant({Text: IDL.Text}))),
  initial_balances: IDL.Vec(IDL.Tuple(Account, IDL.Nat)), feature_flags: flags,
  archive_options: IDL.Record({num_blocks_to_archive: IDL.Nat64, trigger_threshold: IDL.Nat64,
    controller_id: IDL.Principal}),
})});

async function official(ctx, owner) {
  const {sender, pic} = ctx;
  const {wasm} = await verified(releases[0]);
  const arg = IDL.encode([Init], [{Init: {
    minting_account: account(sender), transfer_fee: 2n,
    token_name: 'Local Token', token_symbol: 'TEST', metadata: [],
    initial_balances: [[account(owner), 10000n]], feature_flags: [{icrc2: true}],
    archive_options: {num_blocks_to_archive: 50n, trigger_threshold: 100n, controller_id: sender},
  }}]);
  const id = await install(ctx, wasm, arg);
  const actor = pic.createActor(idlFactory, id);
  actor.setPrincipal(owner);
  return {id, actor};
}

export async function seed(ctx) {
  const {baseline, canisterId: registry, sender, pic} = ctx;
  assert.equal(baseline.wasmSha256, REGISTRY);
  assert.equal(digest(await readFile(fixture + 'rangeswap.manifest.json')),
    'd4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64');
  const prepared = await loadPool(fixture);
  assert.equal(digest(prepared.wasm), POOL);
  const {gov, govern, alice, a, bank, expires} = await setupRegistry(ctx);
  const token = await official(ctx, alice);
  const pool = await install(ctx, prepared.wasm, prepared.arg);
  const as = who => client(pic, pool, prepared.wire, who);
  const admin = as(gov), user = as(alice);
  assert.equal(await as(sender)('authorize_registry', bytes(registry)), true);
  await pic.updateCanisterSettings({sender, canisterId: pool, controllers:[gov, registry]});
  assert.equal(await govern('set_token', bytes(token.id), 2n, true), 0);
  assert.equal(await govern('approve_hash', prepared.hash), 0);
  assert.equal(await govern('queue_pool', bytes(pool)), 0);
  await bank.mint(alice, 12n);
  await bank.approve(alice, 10n);
  assert.equal((await a('move_funds', 6n, 2, 8n, 2n, expires)).state, 2);
  const ticket = await a('issue', 7n, bytes(token.id), bytes(bank.id), 3000, 3n, expires);
  assert.equal(ticket.state, 4);
  const creation = (await a('create_pool', 8n, ticket.ticket, [0n, 1n<<32n, 0n], expires)).creation;
  const entry = await a('pool_by_creation', creation);
  assert.equal(entry.some.phase, 3);
  assert.equal(Principal.fromUint8Array(entry.some.id).toText(), pool.toText());
  assert.equal(await admin('set_mode', 0), true);
  const market = pair({ledger: token.id, decimals: 8}, {ledger: bank.id, decimals: 8}, 3000);
  const network = digest(new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(pool))));
  const now = async () => BigInt(Math.floor(await pic.getTime())) * 1000000n;
  const directory = await mkdtemp(fileURLToPath(new URL("./target/run-", import.meta.url)));
  const journal = openFundingJournal(directory + "/private.db", {create:true});
  let lost = false, calls = 0;
  const options = {network, registry, pool, poolHash: POOL, creation, pair: market, owner: alice, journal, now,
    session: () => ({network, owner: alice}),
    ledger(id) {
      if (id.toText() === token.id.toText()) return token.actor;
      assert.equal(id.toText(), bank.id.toText());
      return bank.as(alice);
    },
    registryCall(id, ...args) {
      assert.equal(id.toText(), registry.toText());
      return a(...args);
    },
    async call(id, method, ...args) {
      assert.equal(id.toText(), pool.toText());
      const result = await user(method, ...args);
      if (method === 'submit_detailed') {
        calls++;
        if (lost) throw new Error('dropped admission reply');
      }
      return result;
    },
  };
  const draft = (id, method, input = token.id) => ({input, id, amount: formatAmount(100n, 8), expires, route: method});
  const wait = async (id, test) => {
    for (let i=0; i<100; ++i) {
      const row = await user('operation', id);
      if (test(row)) return row;
      await pic.advanceTime(250);
      await pic.tick(2);
    }
    assert.fail('No expected observation for ' + id);
  };
  const desk = standardWallet(options);
  const stage = async (id, input) => {
    const request = draft(id, route.stagedDeposit, input);
    const plan = await desk.preview(request);
    assert.equal(plan.plan.budget.topUp, 100n);
    await desk.confirm(plan, 'stage');
    const sweep = await desk.preview(request);
    assert.equal(sweep.plan.budget.credit, 98n);
    assert.equal((await desk.confirm(sweep, 'submit')).code, 0);
    return wait(id, row => row.settled);
  };
  try {
    const first = await stage(1n, token.id);
    assert.equal(first.route, route.stagedDeposit);
    assert.equal((await desk.status(1n)).availableCredit, 98n);
    await bank.mint(alice, 102n);
    await stage(2n, bank.id);
    // Keep an unrelated ambiguous withdrawal open across the route switch.
    await bank.admin.set_fault(2);
    const pay = {id: 3n, route: route.withdraw, zero_for_one: market.ledger0.toText() === bank.id.toText(),
      amount: 70n, minimum: 0n, partial: false, expires, fee0:2n, fee1:2n, subaccount:[]};
    assert.equal(await user('submit', pay), 0);
    const held = await wait(3n, row => row.output.state === 3);
    const snapshot = async () => [await user('metadata'), await user('balances'), await a('pool_by_creation', creation),
      await a('metadata'), await user('operation', 1n), await user('operation', 3n)];
    const before = await snapshot();
    const operator = await reviewStandard({...options,
      registryCall: (_, ...args) => govern(...args), call: (_, ...args) => admin(...args)}, token.id);
    assert.ok(operator.supportsPull && operator.feesMatch && !operator.mutationRequired);
    assert.equal(operator.pool, pool.toText());
    await assert.rejects(reviewStandard({...options, creation: creation + 1n}, token.id), /creation/);
    await assert.rejects(reviewStandard(options, registry), /outside/);
    assert.deepEqual(await snapshot(), before);
    const request = draft(4n, route.pullDeposit);
    const proposal = await desk.preview(request);
    assert.equal(proposal.market.spender, pool.toText());
    assert.equal(proposal.market.allowance, 0n);
    assert.equal(proposal.plan.budget.approve, 102n);
    assert.equal(proposal.plan.budget.walletCost, 104n);
    assert.equal(proposal.plan.budget.credit, 100n);
    await assert.rejects(desk.confirm(proposal, 'submit'), /consent/);
    assert.deepEqual(await snapshot(), before);
    await desk.confirm(await desk.preview(request), 'approve');
    const approved = await desk.inspect(token.id);
    assert.equal(approved.market.allowance, 102n);
    assert.equal(approved.market.allowanceExpires, expires);
    await assert.rejects(desk.preview({...request, route:route.stagedDeposit}), /original terms/);
    assert.deepEqual(await snapshot(), before);
    const submit = await desk.preview(request);
    assert.equal(submit.plan.budget.action, null);
    lost = true;
    await assert.rejects(desk.confirm(submit, 'submit'), /dropped admission/);
    const reconnect = standardWallet(options);
    assert.equal(reconnect.pendingSubmission().id, 4n);
    await assert.rejects(reconnect.preview(draft(5n, route.pullDeposit)), /uncertain|unresolved/);
    await wait(4n, row => row.settled);
    assert.equal((await reconnect.inspectSubmission()).state, 'admitted');
    assert.equal(reconnect.pendingSubmission(), null);
    assert.equal((await reconnect.status(4n)).availableCredit, 100n);
    assert.equal(calls, 3);
    const final = await reconnect.inspect(token.id);
    const bankToken = final.view.tokens[1 - final.market.index];
    const asset = final.view.tokens[final.market.index];
    assert.deepEqual([asset.wallet, asset.staged, asset.available, asset.allowance], [9794n, 0n, 198n, 0n]);
    assert.deepEqual([bankToken.available, bankToken.reserved], [28n, 70n]);
    assert.equal(await token.actor.icrc1_balance_of(account(pool)), 198n);
    assert.equal(await token.actor.icrc1_total_supply(), 9992n);
    assert.deepEqual(await user('operation', 1n), first);
    assert.deepEqual(await user('operation', 3n), held);
    assert.deepEqual(await a('pool_by_creation', creation), entry);
    assert.deepEqual(await a('metadata'), before[3]);
    console.log('STANDARD', JSON.stringify({pool: POOL, registry: REGISTRY, ledger: releases[0].ledger,
      creation: String(creation), stagingCredit:98, pullCredit:100, newAllowance:102,
      wallet:9794, vault:198, reservedOther:70, admissionCalls:calls, retries:0}));
  } finally { journal.close(); await rm(directory, {recursive:true}); }
}
