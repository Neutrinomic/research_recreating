// Run with the isolated directory layout in verification/paths.sh. The
// snapshot belongs to the disposable exchange. No ledger is ever rewound.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

async function snapshot({pic, sender, canisterId}, restore) {
  const blob = IDL.Vec(IDL.Nat8);
  const params = {canisterId, sender};
  await pic.stopCanister(params);
  try {
    const type = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const value = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const response = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([type], [value]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], response);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister(params);
  }
}

export async function seed(ctx) {
  const {baseline, pic, sender, canisterId} = ctx;
  const [ledger] = await installLedgers(ctx, [], 0);
  const {asset, initial, unit, fee, actor} = ledger;
  const admin = (...args) => ctx.call(baseline, ...args);
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const key = 501n, amount = 11n * unit + 1n;
  const status = who => as(who, 'transfer_status', key);
  const recover = who => as(who, 'recover_transfer', key);
  const assist = who => admin('recover_overdue', who.toUint8Array(), key);
  const overdue = async (...owners) => {
    // The operator sees only the owner and request key, in any order.
    const rows = await admin('overdue_transfers');
    const actual = rows.map(row => ({...row, owner: Buffer.from(row.owner)}));
    const byOwner = (a, b) => Buffer.compare(a.owner, b.owner);
    const expected = owners.map(who => ({owner: Buffer.from(who.toUint8Array()), key}));
    assert.deepEqual(actual.sort(byOwner), expected.sort(byOwner));
  };
  const grant = async who => (await ledger.allowance(who, key)).allowance;
  const cursor = async (who, next = 0n) => {
    const p = await as(who, 'recovery_progress', key);
    assert.deepEqual([p.next, p.tip], [next, next ? 22n : 0n]);
  };
  const stopped = async (id, work) => {
    const peer = {canisterId: id, sender};
    await pic.stopCanister(peer);
    try { await work(); }
    finally { await pic.startCanister(peer); }
  };
  const advance = async minutes => {
    await pic.advanceTime(minutes * 60_000);
    await pic.tick(2);
  };
  const posted = async () => {
    for (let i = 0; i < 50; i++) {
      const row = await status(alice);
      if (row.status === 4) return row;
      assert.ok(row.status === 2 || row.status === 3);
      await pic.tick(2);
    }
    assert.fail('Paid pull did not settle');
  };

  assert.equal(await admin('configure', asset, ledger.canisterId.toUint8Array()), 0);
  const expires = await nowNs(pic) + 600_000_000_000n;
  for (const who of [alice, bo]) {
    assert.equal(await as(who, 'prepare_pull', asset, amount, key, expires), 0);
    await ledger.approve(who, amount, key, expires);
  }
  // Same payer, amount and destination as Bo's pull. An ordinary ICRC-1
  // payment consumes no allowance and must remain unassigned surplus.
  const direct = await ledger.as(bo).icrc1_transfer({
    from_subaccount: [], to: account(canisterId), amount, fee: [],
    memo: [], created_at_time: [],
  });
  assert.deepEqual(direct, {Ok: 4n});
  // The pinned ledger moves five blocks into its archive at each threshold.
  for (let i = 5n; i <= 16n; i++) {
    assert.equal(await ledger.approve(bo, 1n, 600n + i, expires), i);
  }
  await stopped(ledger.canisterId, async () => {
    for (const who of [alice, bo]) {
      assert.equal(await as(who, 'execute_transfer', key), 16);
      const t = await status(who);
      assert.deepEqual([t.kind, t.status, t.attempts, t.block], [1, 3, 1, 0n]);
    }
  });
  const lost = [await status(alice), await status(bo)];
  // Both approvals are still live. The controller cannot spend either one.
  await overdue();
  for (const who of [alice, bo]) {
    assert.equal(await assist(who), 12);
    await cursor(who);
  }
  assert.deepEqual([await status(alice), await status(bo)], lost);
  assert.equal(await grant(alice), amount + fee);
  assert.equal(await grant(bo), amount + fee);
  assert.equal(await ledger.reserve(), amount);
  assert.equal(await ledger.balance(alice), initial - fee);
  assert.equal(await ledger.balance(bo), initial - amount - 14n * fee);
  assert.equal(await actor.icrc1_total_supply(), 2n * initial - 15n * fee);
  const point = await snapshot(ctx);
  assert.equal(await as(alice, 'execute_transfer', key), 0);
  const payment = await posted();
  assert.deepEqual([payment.block, payment.attempts], [17n, 2]);
  for (let i = 18n; i <= 21n; i++) {
    assert.equal(await ledger.approve(bo, 1n, 600n + i, expires), i);
  }
  const split = await actor.icrc3_get_blocks([{start: 16n, length: 8n}]);
  assert.equal(split.log_length, 22n);
  assert.deepEqual(split.blocks.map(r => r.id), [20n, 21n]);
  assert.equal(split.archived_blocks.length, 1);
  const [route] = split.archived_blocks;
  assert.deepEqual(route.args, [{start: 16n, length: 4n}]);
  const [archive, method] = route.callback;
  assert.equal(method, 'icrc3_get_blocks');
  assert.notEqual(archive.toText(), ledger.canisterId.toText());
  await checkReceipt(ledger, payment.block, {
    from: alice, to: canisterId, amount, key, pull: true, created: lost[0].created,
  });
  const history = await ledger.blocks();
  const directBlock = new Map(history[Number(direct.Ok)].block.Map);
  const tx = new Map(directBlock.get('tx').Map);
  assert.deepEqual([...tx.keys()].sort(), ['amt', 'from', 'op', 'to']);
  assert.equal(tx.get('op').Text, 'xfer');
  assert.equal(tx.get('amt').Nat, amount);
  assert.equal(directBlock.get('fee').Nat, fee);
  for (const [field, owner] of [['from', bo], ['to', canisterId]]) {
    assert.deepEqual(tx.get(field).Array.map(v => Buffer.from(v.Blob)), [Buffer.from(owner.toUint8Array())]);
  }

  // Alice's one real pull and both owners' approval fees survive the restore.
  // A grant can disappear by spending or by expiry. Neither state is evidence
  // of payment without the matching ledger transaction.
  async function audit(credited, unresolved, boGrant = 0n) {
    assert.equal(await grant(alice), 0n);
    assert.equal(await grant(bo), boGrant);
    assert.equal(await ledger.balance(alice), initial - amount - 2n * fee);
    assert.equal(await ledger.balance(bo), initial - amount - 18n * fee);
    assert.equal(await ledger.reserve(), 2n * amount);
    assert.equal(await actor.icrc1_total_supply(), 2n * initial - 20n * fee);
    const a = await admin('reserves', asset);
    assert.deepEqual([a.valid, a.exact, a.actual, a.liabilities, a.locked, a.fees, a.unresolved],
      [true, false, 2n * amount, credited, 0n, 0n, unresolved]);
    for (const who of [alice, bo, cy]) {
      const wallet = await as(who, 'wallet');
      const b = wallet.assets[asset];
      assert.deepEqual([b.free, b.held, b.locked], [who === alice ? credited : 0n, 0n, 0n]);
      assert.equal(wallet.member, who !== cy);
      const own = await as(who, 'my_transfers');
      assert.deepEqual(own, who === cy ? [] : [await status(who)]);
    }
    assert.equal((await status(cy)).status, 0);
    await cursor(cy);
  }
  await audit(amount, 1, amount + fee);
  await snapshot(ctx, point);
  assert.deepEqual([await status(alice), await status(bo)], lost);
  await audit(0n, 2, amount + fee);
  assert.equal(await admin('pause', true), 0);
  await stopped(ledger.canisterId, async () => {
    await advance(24 * 60 + 4);
    await overdue();
    for (const who of [alice, bo]) {
      assert.equal(await recover(who), 12);
      assert.equal(await assist(who), 12);
    }
    await advance(56);
    await overdue(alice, bo);
    for (const who of [alice, bo]) {
      assert.equal(await recover(who), 15);
      assert.equal(await assist(who), 15);
      await cursor(who);
    }
  });
  await audit(0n, 2);
  await assert.rejects(as(alice, 'overdue_transfers'), /controller required/);
  for (const who of [alice, bo]) {
    await assert.rejects(as(alice, 'recover_overdue', who.toUint8Array(), key), /controller required/);
    await cursor(who);
  }
  await overdue(alice, bo);
  assert.equal(await recover(cy), 4);
  assert.equal(await as(bo, 'reconcile', key, direct.Ok), 15);
  assert.equal(await as(bo, 'reconcile', key, payment.block), 15);

  // Each owner shares a cursor with the operator for that one request.
  // Switch roles on the second page and check the other owner never moves.
  for (const next of [8n, 16n]) {
    assert.equal(await (next === 8n ? assist : recover)(alice), 17);
    await cursor(alice, next);
    await cursor(bo, next - 8n);
    assert.equal(await (next === 8n ? recover : assist)(bo), 17);
    await cursor(bo, next);
    await cursor(alice, next);
    await overdue(alice, bo);
    assert.deepEqual([await status(alice), await status(bo)], lost);
    await audit(0n, 2);
  }
  // Without its archived prefix the two live blocks cannot establish absence.
  await stopped(archive, async () => {
    for (const who of [alice, bo]) {
      assert.equal(await recover(who), 15);
      assert.equal(await assist(who), 15);
      await cursor(who, 16n);
    }
  });
  await overdue(alice, bo);
  await audit(0n, 2);
  assert.equal(await assist(bo), 0);
  const absent = await status(bo);
  assert.deepEqual([absent.status, absent.attempts, absent.block], [7, 1, 0n]);
  await cursor(bo);
  await cursor(alice, 16n);
  await overdue(alice);
  await audit(0n, 1);
  assert.equal(await assist(alice), 0);
  const found = await posted();
  assert.deepEqual([found.block, found.created, found.attempts], [17n, payment.created, 1]);
  await cursor(alice);
  await overdue();
  await audit(amount, 0);

  assert.equal(await recover(alice), 0);
  assert.equal(await recover(bo), 0);
  assert.equal(await as(alice, 'execute_transfer', key), 0);
  assert.equal(await as(bo, 'execute_transfer', key), 13);
  assert.deepEqual([await status(alice), await status(bo)], [found, absent]);
  await overdue();
  assert.deepEqual(await ledger.blocks(), history);
  await audit(amount, 0);
}
