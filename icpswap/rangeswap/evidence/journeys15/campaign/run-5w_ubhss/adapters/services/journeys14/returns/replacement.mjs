// Exercise two real generations of one registry key. A transfer on one
// generation must never resolve a return on the other, even with the same
// owner, ledger, subaccount bytes, memo, amount, fee and request number.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {active, loadPool} from '../../registry/test/rehearse.mjs';
import {bytes, client, digest, install} from '../../registry/test/wallet.mjs';
import {alice, bob, deadline, intent, ledger, named, waitFor} from '../../../test/rehearse.mjs';
import {idlFactory} from '../../../peers/ledger/idl.mjs';
export {args} from '../../../test/chunked.mjs';

const sameId = (actual, principal) => assert.deepEqual([...actual], [...bytes(principal)]);
const sub = async call => Uint8Array.from(await call('staging_subaccount'));
const gross = 100n;

async function replace(ctx, image, {govern, creation, gov, id, bank, token}) {
  const {pic, canisterId, sender, baseline} = ctx;
  const x = bytes(bank.id), y = bytes(token.id);
  assert.equal(await govern('retire', creation), true);
  const old = (await govern('pool_by_creation', creation)).some;
  assert.equal(old.phase, 5);
  sameId(old.id, id);
  const next = await install(ctx, image.wasm, image.arg);
  assert.notEqual(next.toText(), id.toText());
  assert.equal(await client(pic, next, image.wire, sender)('authorize_registry', bytes(canisterId)), true);
  await pic.updateCanisterSettings({sender, canisterId:next, controllers:[gov, canisterId]});
  assert.equal(await govern('queue_pool', bytes(next)), 0);
  const member = named('replacement-creator'), expires = await deadline(pic);
  const asMember = client(pic, canisterId, baseline.wire, member);
  await bank.mint(member, 12n);
  await bank.approve(member, 10n);
  assert.equal((await asMember('move_funds', 1n, 2, 8n, 2n, expires)).state, 2);
  const grant = await asMember('issue', 2n, x, y, 3000, 3n, expires);
  assert.equal(grant.state, 4);
  const created = await asMember('create_pool', 3n, grant.ticket, [0n, 1n << 32n, 0n], expires);
  assert.equal(created.state, 2);
  assert.ok(created.creation > creation);
  const current = (await govern('get_pool', y, x, 3000)).some;
  assert.equal(current.phase, 3);
  assert.equal(current.creation, created.creation);
  sameId(current.id, next);
  assert.deepEqual((await govern('pool_by_creation', creation)).some, old);
  assert.equal(await bank.balance(canisterId), 24n);
  return next;
}

async function stage(pic, t, pool, who, amount) {
  const actor = pic.createActor(idlFactory, t.id);
  actor.setPrincipal(who);
  const result = await actor.icrc1_transfer({
    to:{owner:pool.id, subaccount:[await sub(pool.as(who))]}, amount,
    fee:[t.fee], from_subaccount:[], memo:[], created_at_time:[],
  });
  assert.ok('Ok' in result);
}

// Independent of pool receipts and wallet rendering.
async function receipt(actor, index, pool, staging, fee) {
  const log = await actor.icrc3_get_blocks([{start:index, length:1n}]);
  assert.equal(log.blocks.length, 1);
  const [entry] = log.blocks;
  assert.equal(entry.id, index);
  const block = Object.fromEntries(entry.block.Map);
  assert.equal(block.btype.Text, '1xfer');
  const tx = Object.fromEntries(block.tx.Map);
  assert.deepEqual([tx.op.Text, tx.amt.Nat, tx.fee.Nat, tx.spender],
    ['xfer', gross - fee, fee, undefined]);
  assert.equal(tx.from.Array.length, 2);
  sameId(tx.from.Array[0].Blob, pool.id);
  assert.deepEqual([...tx.from.Array[1].Blob], [...staging]);
  assert.equal(tx.to.Array.length, 1);
  sameId(tx.to.Array[0].Blob, alice);
  const memo = Buffer.from(tx.memo.Blob);
  assert.equal(memo.length, 24);
  assert.equal(memo.subarray(0, 8).toString(), 'rsxback1');
  assert.equal(memo.readBigUInt64BE(16), 1n);
  return memo;
}

async function open(admin) {
  const rows = [];
  let version, start = 0;
  do {
    const page = await admin('recovery_obligations', start);
    version ??= page.version;
    assert.equal(page.version, version);
    rows.push(...page.open);
    const next = page.next?.some;
    if (next !== undefined) assert.ok(next > start && next <= 160);
    start = next;
  } while (start !== undefined);
  return rows;
}

async function exercise(ctx, pools, t, paired, registryBalance) {
  const {pic, canisterId} = ctx;
  const [old, fresh] = pools, id = bytes(t.id), fee = t.fee;
  const expectedVault = paired ? gross - fee : 2996n;
  const actor = pic.createActor(idlFactory, t.id);
  actor.setPrincipal(ctx.sender);
  const height = async () => (await actor.icrc3_get_blocks([])).log_length;
  const method = paired ? 'return_staged' : 'withdraw_mistransfer';
  const reconcile = paired ? 'reconcile_staged_return_at' : 'reconcile_mistransfer_at';
  const status = paired ? 'staged_return_status' : 'mistransfer_status';
  const expires = await deadline(pic);
  const send = (p, seq = 1n, amount = gross) => p.desk(method, id, seq, amount, fee, expires);
  const staging = await sub(old.desk), other = await sub(old.as(bob));
  assert.deepEqual(staging, await sub(fresh.desk));
  assert.notDeepEqual(staging, other);
  await t.mint(alice, 500n);
  await t.mint(bob, 21n + fee);
  await stage(pic, t, old, bob, 21n);
  for (const p of pools) await stage(pic, t, p, alice, gross);
  if (!paired) {
    // The old trust set survives retirement. The new ID starts empty.
    assert.equal(await old.desk('is_canister_trusted', id), true);
    assert.equal(await fresh.desk('is_canister_trusted', id), false);
    assert.equal((await send(fresh)).code, 3);
    assert.equal(await fresh.admin('trust_foreign', id, true), true);
  }
  const start = await height(), supply = await actor.icrc1_total_supply();
  const wallet = await t.balance(alice), protectedWallet = await t.balance(bob);
  assert.equal(wallet, 500n - 2n * (gross + fee));
  async function balances(sent) {
    assert.equal(await height(), start + sent);
    assert.equal(await actor.icrc1_total_supply(), supply - sent * fee);
    assert.equal(await t.balance(alice), wallet + sent * (gross - fee));
    assert.equal(await t.balance(bob), protectedWallet);
    assert.equal(await t.balance(old.id, other), 21n);
    assert.equal(await t.balance(fresh.id, other), 0n);
    assert.equal(await t.balance(old.id, staging), sent > 0n ? 0n : gross);
    assert.equal(await t.balance(fresh.id, staging), sent > 1n ? 0n : gross);
    assert.equal(await t.balance(old.id), expectedVault);
    assert.equal(await t.balance(fresh.id), 0n);
    assert.equal(await t.balance(canisterId), registryBalance);
  }
  await balances(0n);
  const memos = [];
  for (const [i, p] of pools.entries()) {
    await actor.set_fault(2); // applied transfer with missing reply
    const uncertain = await send(p);
    assert.deepEqual([uncertain.code, uncertain.state, uncertain.block], [0, 2, null]);
    assert.deepEqual(await send(p), uncertain);
    assert.equal((await send(p, 2n)).code, 7);
    await balances(BigInt(i + 1));
    memos.push(await receipt(actor, start + BigInt(i), p, staging, fee));
    const pending = await open(p.admin);
    assert.equal(pending.length, 1);
    sameId(pending[0].owner, alice);
    sameId(pending[0].ledger, t.id);
    assert.equal(pending[0].paired, paired);
    assert.deepEqual(pending[0].status, uncertain);
  }
  assert.deepEqual(memos[0], memos[1]);
  for (const [i, p] of pools.entries()) {
    const at = start + BigInt(i);
    assert.equal(await p.desk(reconcile, id, 1n, start + BigInt(1 - i)), false);
    assert.equal(await p.as(bob)(reconcile, id, 1n, at), false);
    assert.equal((await p.desk(status, id)).state, 2);
    assert.equal(await p.desk(reconcile, id, 1n, at), true);
    assert.equal(await p.desk(reconcile, id, 1n, at), false);
    const paid = await p.desk(status, id);
    assert.deepEqual([paid.state, paid.block.some, paid.gross, paid.fee], [3, at, gross, fee]);
    assert.deepEqual(await send(p), paid);
    assert.deepEqual(await open(p.admin), []);
  }
  await balances(2n);
  // A later dust deposit stays staged. It cannot consume a new return ID.
  await stage(pic, t, old, alice, fee);
  assert.equal((await send(old, 2n, fee)).code, 1);
  assert.equal((await old.desk(status, id)).id, 1n);
  assert.equal(await t.balance(old.id, staging), fee);
  assert.equal(await t.balance(old.id), expectedVault);
  assert.equal(await t.balance(alice), 500n - 6n * fee);
  assert.equal(await actor.icrc1_total_supply(), supply - 3n * fee);
  assert.equal(await height(), start + 3n);
  console.log('Verified both return blocks', t.id.toText(), start, start + 1n, 'net each', gross - fee);
}

export async function seed(ctx) {
  const {pic} = ctx;
  const image = await loadPool(fileURLToPath(new URL('../../../services/protocol-claims/target/exact/fresh/', import.meta.url)));
  assert.equal(digest(image.wasm), '6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  assert.equal(digest(ctx.baseline.wasm), '041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c');
  const f = await active(ctx, image);
  const pool = id => {
    const as = who => client(pic, id, image.wire, who);
    return {id, as, admin:as(f.gov), desk:as(alice)};
  };
  const old = pool(f.id);
  const pair = [f.bank, f.token];
  if (pair[0].id.toText() > pair[1].id.toText()) pair.reverse();
  const foreign = await ledger(ctx, f.id, 4n);
  assert.equal(await old.admin('trust_foreign', bytes(foreign.id), true), true);
  assert.equal(await old.admin('set_mode', 0), true);
  // Keep actual liabilities on the retired ID. Alice never opens an
  // ordinary account. Bob is both creditor and independent staged owner.
  const owner = old.as(bob);
  const fees = {fee0:pair[0].fee, fee1:pair[1].fee, expires:await deadline(pic)};
  for (const [i, t] of pair.entries()) {
    await t.mint(bob, gross + t.fee);
    await stage(pic, t, old, bob, gross);
    const req = intent(i + 1, 3, gross, {...fees, zero_for_one:i === 0});
    assert.equal(await owner('submit', req), 0);
    assert.equal((await waitFor(pic, owner, req.id)).funding.state, 4);
    assert.equal(await t.balance(old.id), gross - t.fee);
  }
  const held = await owner('balances');
  assert.deepEqual([held.available0, held.available1], pair.map(t => gross - t.fee));
  const fresh = pool(await replace(ctx, image, f));
  assert.equal((await old.desk('pool_terms')).retired, true);
  assert.equal((await fresh.desk('pool_terms')).retired, false);
  assert.equal(await old.admin('set_mode', 0), false);
  const snapshot = () => old.admin('retirement_inventory', f.creation, 0n, 0n, 16);
  const first = (await snapshot()).some;
  assert.equal(first.can_clear, false);
  assert.equal(first.owner_count, 1n);
  await assert.rejects(old.desk('recovery_obligations', 0), /controller required/);
  const empty = await old.desk('balances');
  for (const t of [...pair, foreign]) {
    await pic.advanceTime(60_001);
    await exercise(ctx, [old, fresh], t, t !== foreign, t === f.bank ? 24n : 0n);
    assert.deepEqual(await owner('balances'), held);
    assert.deepEqual(await old.desk('balances'), empty);
    assert.deepEqual(await fresh.desk('balances'), empty);
  }
  const end = (await snapshot()).some;
  assert.equal(end.can_clear, false);
  assert.deepEqual(end.owners, first.owners);
  const observed = (await old.admin('retirement_staging', f.creation, bytes(bob))).some;
  assert.deepEqual([observed.token0.some.balance, observed.token1.some.balance], [21n, 21n]);
  assert.equal(observed.can_clear, false);
  assert.equal(await fresh.admin('retirement_staging', f.creation, bytes(bob)), null);
  sameId((await f.govern('pool_by_creation', f.creation)).some.id, f.id);
  sameId((await f.govern('get_pool', bytes(f.token.id), bytes(f.bank.id), 3000)).some.id, fresh.id);
  console.log('Verified V7 same-pair replacement with both generations funded', f.id.toText(), fresh.id.toText());
}
