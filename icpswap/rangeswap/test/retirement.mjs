// J22 and A10, on the original ID. The registry principal is a simulated
// caller. Both pools and both ICRC ledgers are installed in PocketIC.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, deadline, install, intent, ledger, named, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const bytes = p => p.toUint8Array();
const registry = named('registry');
const creator = named('creator');
const original = 7n;
const PULL_DEPOSIT = 4, WITHDRAW = 5, UNKNOWN = 3, PAID = 4, REFUSED = 5;
const principal = p => Principal.fromUint8Array(Uint8Array.from(p)).toText();

function client({pic, baseline}, canisterId, sender) {
  return async (name, ...args) => {
    const m = baseline.wire[name];
    const request = {sender, canisterId, method: m.methodName, arg: m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
}

export async function run(ctx, {fresh = false} = {}) {
  const {pic, baseline, sender} = ctx;
  const newPool = () => install(ctx, baseline.wasm, baseline.constructor.encode([null]));
  const pool = fresh ? await newPool() : ctx.canisterId;
  const ledgers = [await ledger(ctx, pool, 2n), await ledger(ctx, pool, 3n)];
  if (ledgers[0].id.toText() > ledgers[1].id.toText()) ledgers.reverse();
  const [a, b] = ledgers;
  const open = async (id, creation) => {
    const controller = client(ctx, id, sender);
    const manager = client(ctx, id, registry);
    assert.equal(await controller('authorize_registry', bytes(registry)), true);
    assert.equal(await manager('activate_pool', creation, bytes(creator), bytes(a.id), bytes(b.id),
      a.fee, b.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
    assert.equal(await controller('set_mode', 0), true);
    return {controller, manager};
  };
  const {controller: admin, manager} = await open(pool, original);
  const desk = client(ctx, pool, alice);
  const other = client(ctx, pool, bob);
  const expires = await deadline(pic);
  const fees = {fee0: a.fee, fee1: b.fee};
  const request = (id, route, amount, asset) => intent(id, route, amount,
    {expires, ...fees, zero_for_one: asset === 0});
  const inventory = (rev = 0n, offset = 0n, limit = 16, creation = original) =>
    admin('retirement_inventory', creation, rev, offset, limit);
  const observed = (owner = bob) => admin('retirement_staging', original, bytes(owner));
  assert.equal(await inventory(), null);
  assert.equal(await observed(), null);
  for (const [asset, t] of ledgers.entries()) {
    await t.mint(alice, 3100n + t.fee * 2n);
    await t.approve(alice, 3100n + t.fee);
    const r = request(asset + 1, PULL_DEPOSIT, 3100, asset);
    assert.equal(await desk('submit', r), 0);
    assert.equal((await waitFor(pic, desk, r.id)).funding.state, PAID);
  }
  const mint = {id: 3n, op: 1, position: 0n, lower: -60, upper: 60,
    desired0: 3000n, desired1: 3000n, liquidity: [], minimum0: 0n, minimum1: 0n,
    other: bytes(Principal.anonymous()), limit: 0, order: 0n, ...fees, expires, subaccount: []};
  assert.equal(await desk('liquidity', mint), 0);
  assert.equal((await waitFor(pic, desk, 3n)).settled, true);
  assert.equal(await other('retire_pool', original), false);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await manager('retire_pool', original), true);
  assert.equal((await desk('metadata')).mode, 2);
  assert.equal(await desk('submit', request(4, WITHDRAW, 100, 0)), 6);
  assert.equal(await admin('set_mode', 1), true);
  await assert.rejects(desk('retirement_inventory', original, 0n, 0n, 2), /controller required/);
  await assert.rejects(desk('retirement_staging', original, bytes(bob)), /controller required/);
  assert.equal(await inventory(0n, 0n, 2, original + 1n), null);
  assert.equal(await inventory(0n, 1n), null);
  assert.equal(await inventory(0n, 0n, 0), null);
  assert.equal(await observed(Principal.anonymous()), null);
  assert.equal(await desk('submit', request(4, PULL_DEPOSIT, 100, 0)), 6);
  assert.equal(await admin('set_mode', 0), false);
  const first = (await inventory(0n, 0n, 1)).some;
  assert.equal(principal(first.pool), pool.toText());
  assert.equal(principal(first.registry), registry.toText());
  assert.equal(first.can_clear, false);
  assert.deepEqual([first.owner_count, first.operation_count, first.position_count], [1n, 3n, 1n]);
  assert.deepEqual([first.inventory0, first.inventory1], [3000n, 3000n]);
  assert.equal(first.next.some, 1n);
  const owner = first.owners[0];
  assert.equal(principal(owner.owner), alice.toText());
  assert.equal(owner.can_exit, true);
  assert.deepEqual([owner.available0, owner.available1], [100n, 100n]);
  assert.deepEqual(owner.staging, await desk('staging_subaccount'));
  const second = (await inventory(first.revision, first.next.some, 3)).some;
  assert.deepEqual(second.operations.map(row => row.id), [1n, 2n, 3n]);
  const last = (await inventory(first.revision, second.next.some, 1)).some;
  assert.equal(last.next, null);
  assert.equal(last.positions[0].id, 1n);
  assert.deepEqual(last.positions[0].liquidity, [1001550n, 0n]);

  // One leg pays. A reply is lost on the other ledger after its effect.
  const exit0 = request(4, WITHDRAW, 100, 0);
  const exit1 = request(5, WITHDRAW, 100, 1);
  assert.equal(await desk('submit', exit0), 0);
  const paid = await waitFor(pic, desk, 4n);
  assert.equal(paid.output.state, PAID);
  assert.equal(await inventory(first.revision, 1n, 3), null);
  await b.fault(2);
  assert.equal(await desk('submit', exit1), 0);
  const unknown = await waitFor(pic, desk, 5n, op => op.output.state === UNKNOWN);
  assert.equal(unknown.settled, false);
  const held = (await inventory()).some;
  assert.equal(held.can_clear, false);
  assert.deepEqual([held.owners[0].reserved0, held.owners[0].reserved1], [0n, 100n]);
  assert.deepEqual(held.operations.slice(-2).map(row => [row.settled, row.output.asset, row.output.state]),
    [[true, 0, PAID], [false, 1, 2]]);
  const block = (await b.history()).log_length - 1n;
  assert.equal(await other('reconcile_at', 5n, 1, block), false);

  // The same pair is now available from a second ID. Neither its account
  // numbers nor the new registry generation can resolve the older transfer.
  const replacement = await newPool();
  const newer = await open(replacement, original + 1n);
  assert.equal(await client(ctx, replacement, alice)('reconcile_at', 5n, 1, block), false);
  assert.equal(await newer.controller('retirement_inventory', original, 0n, 0n, 2), null);
  assert.equal(await desk('reconcile_at', 5n, 1, 0n), false);
  assert.equal(await desk('reconcile_at', 5n, 1, block), true);
  assert.equal((await waitFor(pic, desk, 5n)).output.block.some, block);
  assert.equal(await desk('reconcile_at', 5n, 1, block), false);
  assert.equal(await desk('submit', exit0), 0);
  assert.equal(await desk('submit', exit1), 0);
  assert.deepEqual(await desk('operation', 4n), paid);
  assert.equal(await inventory(held.revision), null);
  for (const t of ledgers) {
    assert.equal(await t.balance(alice), 100n - t.fee);
    assert.equal(await t.balance(pool), 2996n + 3000n);
    assert.equal((await t.history()).log_length, 3n);
  }
  // An LP exit remains possible. One final refusal restores its gross once.
  await a.fault(1);
  const close = {...mint, id: 6n, op: 4, position: 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, liquidity: [1001550n]};
  assert.equal(await desk('liquidity', close), 0);
  const reduced = await waitFor(pic, desk, 6n);
  assert.deepEqual([reduced.output.state, reduced.refund.state], [REFUSED, PAID]);
  assert.equal(await desk('liquidity', close), 0);
  const released = (await inventory()).some;
  assert.equal(released.position_count, 0n);
  assert.equal(released.owners[0].available0, 2999n);
  assert.equal(await desk('submit', request(7, WITHDRAW, 2999, 0)), 0);
  await waitFor(pic, desk, 7n);
  const final = (await inventory()).some;
  assert.equal(final.operations.every(row => row.settled), true);
  assert.deepEqual([final.owners[0].available0, final.owners[0].available1,
    final.owners[0].reserved0, final.owners[0].reserved1], [0n, 0n, 0n, 0n]);
  assert.equal(final.can_clear, false);

  // Bob never opened a pool account. Late inbound transfers are independent
  // of the local Rechain revision. Observe both ledgers on the old ID only.
  const empty = (await observed()).some;
  assert.equal(empty.token0.some.balance, 0n);
  await a.mint(bob, 77n + a.fee);
  await a.stage(bob, 77n);
  const arrival = (await observed()).some;
  assert.equal(principal(arrival.pool), pool.toText());
  assert.equal(arrival.token0.some.balance, 77n);
  assert.equal(arrival.token0.some.fee, a.fee);
  assert.equal(arrival.token1.some.balance, 0n);
  assert.equal(arrival.can_clear, false);
  assert.equal((await inventory(final.revision)).some.owner_count, 1n);
  assert.equal(await newer.manager('retire_pool', original + 1n), true);
  const isolation = (await newer.controller('retirement_staging', original + 1n, bytes(bob))).some;
  assert.equal(isolation.token0.some.balance, 0n);
  assert.equal(await a.balance(pool, Uint8Array.from(arrival.staging)), 77n);
  assert.equal((await other('balances')).available0, 0n);
}

export async function seed(ctx) {
  await run(ctx);
}
