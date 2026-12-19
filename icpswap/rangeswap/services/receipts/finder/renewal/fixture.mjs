// Real C14 activation and admissions only. The auxiliary registry bank is
// the existing local fixture. Both assets of the pool are published Wasms.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, named, intent, deadline, waitFor} from '../../../../test/rehearse.mjs';
import {verified, releases} from '../../../../test/official/release.mjs';
import {seed as setupRegistry, bytes, client, digest} from '../../../registry/test/wallet.mjs';
import {loadPool} from '../../../registry/test/rehearse.mjs';
import {provision} from '../../../registry/test/provision.mjs';
import {deploy} from '../../registered12v3/official.mjs';
export {args} from '../../../../test/chunked.mjs';

const REGISTRY = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const C14 = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const MANIFEST = '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a';
const PREFIX = 32768, MAX = (1n << 64n) - 1n;
const maker = named('receipt-lp');
const account = owner => ({owner, subaccount: []});

async function activate(ctx) {
  const {pic, canisterId: registry} = ctx;
  assert.equal(ctx.baseline.wasmSha256, REGISTRY);
  const b = await deploy(ctx, 1), a = await deploy(ctx, 0);
  assert.ok(a.id.toText() < b.id.toText());
  const dir = fileURLToPath(new URL('../../../../target/candidate14/', import.meta.url));
  assert.equal(digest(await readFile(dir + 'rangeswap.manifest.json')), MANIFEST);
  const image = await loadPool(dir);
  assert.equal(digest(image.wasm), C14);
  const {wire} = image;
  assert.equal(wire.configure, undefined);
  const accounts = await setupRegistry(ctx);
  const {gov, govern, a: creator, bank, alice: payer, expires} = accounts;
  const pool = await provision(ctx, accounts, image);
  const roles = [ctx.sender, registry, pool, gov, payer, maker, alice, bob, a.id, b.id];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const as = who => client(pic, pool, wire, who);
  assert.equal(await govern('set_token', bytes(a.id), 2n, true), 0);
  assert.equal(await govern('set_token', bytes(b.id), 3n, true), 0);
  await bank.mint(payer, 12n);
  await bank.approve(payer, 10n);
  assert.equal((await creator('move_funds', 6n, 2, 8n, 2n, expires)).state, 2);
  const issued = await creator('issue', 7n, bytes(a.id), bytes(b.id), 3000, 3n, expires);
  assert.equal(issued.state, 4);
  const made = await creator('create_pool', 8n, issued.ticket, [0n, 1n << 32n, 0n], expires);
  const current = (await creator('pool_by_creation', made.creation)).some;
  assert.deepEqual([made.state, current.phase, current.id], [2, 3, bytes(pool)]);
  assert.equal(Buffer.from(current.hash).toString('hex'), C14);
  assert.equal(await as(gov)('set_mode', 0), true);
  return {pic, pool, wire, as, desk: as(alice), registry, creation: made.creation, a, b,
    poolHash: C14, registryHash: REGISTRY};
}

// A same-module upgrade changes just the fee in the published ledger.
// Keep the pool's signed fees unchanged throughout the eight refusals.
async function setFee({pic, sender}, {id, actor}, fee) {
  const {wasm} = await verified(releases[1]);
  const Upgrade = IDL.Variant({Upgrade: IDL.Opt(IDL.Record({transfer_fee: IDL.Opt(IDL.Nat)}))});
  const arg = IDL.encode([Upgrade], [{Upgrade: [{transfer_fee: [fee]}]}]);
  await pic.upgradeCanister({canisterId: id, sender, wasm, arg});
  assert.equal(await actor.icrc1_fee(), fee);
}

export function grant(actor, pool, fee, amount, expected) {
  return actor.icrc2_approve({spender: account(pool), amount, fee: [fee], expected_allowance: [expected],
    from_subaccount: [], expires_at: [], created_at_time: [], memo: []});
}

// Leave the February ledger one block short of creating its first archive.
// All subsequent prefix activity uses token 0 only.
async function fund({pic, pool, a, b, desk, as}) {
  const expires = await deadline(pic);
  assert.deepEqual(await grant(b.actor, pool, 3n, 1n, 0n), {Ok: 1n});
  assert.deepEqual(await grant(b.actor, pool, 3n, 2n, 1n), {Ok: 2n});
  assert.deepEqual(await grant(b.actor, pool, 3n, 4003n, 2n), {Ok: 3n});
  assert.equal(await desk('submit', intent(1, 4, 4000, {zero_for_one: false, expires})), 0);
  assert.equal((await waitFor(pic, desk, 1)).funding.block.some, 4n);
  assert.equal((await desk('balances')).available1, 4000n);
  const lp = as(maker);
  a.actor.setPrincipal(maker);
  assert.deepEqual(await grant(a.actor, pool, 2n, 2994n, 0n), {Ok: 2n});
  assert.equal(await lp('submit', intent(1, 4, 2992, {expires})), 0);
  assert.equal((await waitFor(pic, lp, 1)).funding.block.some, 3n);
}

// As in the populated C13 -> C14 activity rehearsal, submit independent
// position approvals in the same round. Check every individual response.
async function fillPrefix({pic, pool, wire, as, desk}) {
  const lp = as(maker);
  const owners = Array.from({length: 32}, (_, i) => named('renewal-lp-' + i));
  const none = bytes(Principal.anonymous());
  const base = {fee0: 2n, fee1: 3n, expires: await deadline(pic),
    position: 0n, lower: 0, upper: 0, desired0: 0n, desired1: 0n, liquidity: [],
    minimum0: 0n, minimum1: 0n, other: none, limit: 0, order: 0n, subaccount: []};
  for (const [i, owner] of owners.entries()) {
    const id = BigInt(2 + 2 * i);
    assert.equal(await lp('liquidity', {...base, id, op: 1, lower: 60, upper: 180, desired0: 90n}), 0);
    assert.equal(await lp('liquidity', {...base, id: id + 1n, op: 6, position: BigInt(i + 1), other: bytes(owner)}), 0);
  }
  const method = wire.liquidity, service = Buffer.from(bytes(pool)).toString('base64');
  let total = (await desk('admission_capacity')).admissions;
  assert.equal(total, 2 + 2 * owners.length);
  for (let id = 1n; total < PREFIX; id++) {
    const tickets = [];
    for (let i = 0; i < owners.length && total + tickets.length < PREFIX; i++) {
      const args = {...base, id, op: 5, position: BigInt(i + 1), other: id % 2n ? bytes(bob) : none};
      tickets.push(await pic.client.submitCall({canisterId: pool, sender: owners[i], method: method.methodName,
        payload: method.encodeRequest([args])}));
    }
    const last = await pic.client.awaitCall(tickets.at(-1));
    for (const [i, t] of tickets.entries()) {
      const r = i === tickets.length - 1 ? last : await pic.client.ingressStatus({
        messageId: {effective_principal: {CanisterId: service}, message_id: t.messageId},
      }) ?? await pic.client.awaitCall(t);
      assert.equal(method.decodeResponse(new Uint8Array(r.body)), 0);
    }
    total += tickets.length;
    if (id === 1n || id % 256n === 0n || total === PREFIX) console.log('RENEWAL_PREFIX', total);
  }
  assert.equal((await desk('admission_capacity')).admissions, PREFIX);
}

export async function seed(ctx) {
  await ctx.pic.resetCertifiedTime();
  const f = await activate(ctx);
  const {pic, b, desk, pool} = f;
  await fund(f);
  await setFee(ctx, b, 4n);
  await fillPrefix(f);
  const expires = await deadline(pic);
  for (let i = 0; i < 8; i++) {
    const id = MAX - 15n + BigInt(i);
    const q = await desk('renewal_capacity', false);
    assert.deepEqual([q.reason, q.attempts, q.available, q.reserved], ['not_exhausted', 8 - i, 4000n, 0n]);
    // The high ID enters the protected path after prefix exhaustion.
    // Subsequent IDs are consecutive, so guard every remaining attempt.
    const request = intent(id, 5, 4000, {expires, zero_for_one: false});
    if (i === 0) assert.equal(await desk('submit', request), 0);
    else {
      const guard = {id, zero_for_one: false, ledger: bytes(b.id), amount: 4000n,
        fee0: q.fee0, fee1: q.fee1, expires, epoch: q.epoch, storage_mode: 2, attempts: 8 - i,
        available: 4000n, reserved: 0n, pending: 0};
      assert.equal((await desk('withdraw_guarded', guard)).code, 0);
    }
    const held = await waitFor(pic, desk, id, r => r.output.state === 7);
    assert.deepEqual([held.settled, held.output.gross, held.output.block], [false, 4000n, null]);
    assert.equal(await desk('return_refused', id, 1), true);
    const released = await desk('operation', id);
    assert.deepEqual([released.settled, released.output.state], [true, 5]);
    assert.equal(await desk('submit', request), 0);
  }
  await setFee(ctx, b, 3n);
  const q = await desk('renewal_capacity', false);
  assert.deepEqual([q.reason, q.attempts, q.next, q.available, q.ledger, q.fee1],
    ['ready', 0, 1n, 4000n, bytes(b.id), 3n]);
  assert.equal(await b.actor.icrc1_balance_of(account(pool)), 4000n);
  assert.equal((await b.actor.icrc3_get_blocks([{start: 4n, length: 1n}])).log_length, 5n);
  assert.equal((await desk('admission_capacity')).admissions, PREFIX + 8);
  console.log('RENEWAL_READY', PREFIX + 8);
  return f;
}
