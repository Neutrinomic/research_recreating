// Lost receipt recovery against the pinned ledger images and their real archives.
// Run with cdk-rsx test --scenario test/archive.mjs and the regular Civic artifact.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const principalText = bytes => Principal.fromUint8Array(Uint8Array.from(bytes)).toText();

// The test controller snapshots only the swap. Each ledger retains every debit.
async function snapshotCall({pic, sender, config}, method, id) {
  const snapshot = id ? {snapshot_id: IDL.Vec(IDL.Nat8)} : {};
  const request = IDL.Record({canister_id: IDL.Principal, ...snapshot});
  const arg = IDL.encode([request], [{canister_id: config.swap, snapshot_id: id}]);
  return pic.updateCall({
    sender, canisterId: Principal.managementCanister(), method, arg,
    targetSubnetId: await pic.getCanisterSubnetId(config.swap),
  });
}

// Independently check which exact receipt indices require archive callbacks.
// A change to either ledger's archive configuration must fail the scenario
// if it no longer exercises both live and archived reads.
async function isArchived({pic, config}, ledger, start) {
  const icp = ledger === 'icp';
  const index = icp ? IDL.Nat64 : IDL.Nat;
  const type = IDL.Record({start: index, length: index});
  const range = {start, length: 1n};
  const reply = await pic.queryCall({
    canisterId: config[ledger], method: icp ? 'query_blocks' : 'icrc3_get_blocks',
    arg: icp ? IDL.encode([type], [range]) : IDL.encode([IDL.Vec(type)], [[range]]),
  });
  const list = IDL.Vec(IDL.Reserved);
  const [page] = IDL.decode([IDL.Record({blocks: list, archived_blocks: list})], reply);
  assert.equal(page.blocks.length + page.archived_blocks.length, 1);
  return page.archived_blocks.length === 1;
}

export async function seed(ctx) {
  return archiveRecovery(ctx, false);
}

export async function archiveRecovery(ctx, scan) {
  const env = await setup(ctx, {count: 8, archive: true});
  const {pic, config: c, sender, buyers, call, transfer, balance, advance} = env;
  const swap = (...args) => call('swap', sender, ...args);
  const gov = (...args) => call('governance', sender, ...args);
  const stop = canisterId => pic.stopCanister({canisterId, sender});
  const start = canisterId => pic.startCanister({canisterId, sender});
  const bid = c.cap / BigInt(buyers.length);
  const gross = c.pool / BigInt(buyers.length);
  await swap('open_sale');
  for (const buyer of buyers) {
    const sub = await swap('deposit_subaccount', buyer);
    await transfer(c.icp, buyer, c.swap, sub, bid);
    assert.equal(await call('swap', buyer, 'confirm_bid'), bid);
  }
  await stop(c.token);
  assert.equal(await swap('close_sale'), 'Committed');
  const executions = [];
  for (const owner of buyers) executions.push(await swap('settle_buyer', owner));
  const wait = stage => waitForSettlements(pic, swap, buyers, executions, stage);
  const archived = {}, receipts = [];
  for (const ledger of ['token', 'icp']) {
    const funding = ledger === 'token';
    const stage = funding ? 'Fund' : 'Collect';
    const records = async () => (await swap('payments', 1n, 64)).filter(p =>
      principalText(p.ledger) === c[ledger].toText());
    // An unavailable ledger leaves the original request in the journal.
    const blocked = await wait(stage);
    const pending = await records();
    assert.equal(pending.length, buyers.length);
    assert.ok(pending.every(p => p.attempts === 1 && p.block === null && !p.failed));
    assert.deepEqual(new Set(blocked.map(s => s.operation_id.some)), new Set(pending.map(p => p.id)));
    for (const [i, owner] of buyers.entries()) {
      const p = pending.find(p => p.id === blocked[i].operation_id.some);
      assert.equal(p.gross, funding ? gross : bid);
      assert.equal(p.fee, funding ? c.token_fee : c.icp_fee);
      assert.equal(principalText(p.sender), c.swap.toText());
      assert.equal(principalText(p.to), c.governance.toText());
      if (funding) {
        assert.equal(p.from.length, 0);
        assert.deepEqual(p.sub, await gov('staking_account', owner));
      } else {
        assert.deepEqual(p.from, await swap('deposit_subaccount', owner));
        assert.equal(p.sub.length, 0);
      }
    }
    assert.equal((await swap('sale')).settled, 0n);
    assert.equal((await gov('stats')).live, false);
    await assert.rejects(swap('resume_settlement', executions[0]), /retry delay/);
    if (!funding) {
      // Replaying a verified funding receipt must never resolve an ICP hold.
      const old = receipts[0];
      assert.equal(await swap('reconcile_payment', old.id, old.block.some), old.block.some);
      assert.deepEqual(await wait(stage), blocked);
    }
    assert.deepEqual(await records(), pending);
    await stop(c.swap);
    const response = await snapshotCall(env, 'take_canister_snapshot');
    const [{id}] = IDL.decode([IDL.Record({id: IDL.Vec(IDL.Nat8)})], response);

    // Keep sale registration paused while testing the first debit. The
    // second debit may proceed only after the first has been recovered.
    if (funding) await stop(c.governance);
    await start(c[ledger]);
    await start(c.swap);
    await advance(360n);
    async function retry() {
      for (const execution of executions) await swap('resume_settlement', execution);
      await wait(funding ? 'Register' : 'Done');
      const paid = await records();
      assert.equal(paid.length, buyers.length);
      for (const [i, p] of paid.entries()) {
        assert.ok(p.last_attempt - pending[i].last_attempt >= 300_000_000_000n);
        assert.deepEqual({...p}, {...pending[i], attempts: 2, last_attempt: p.last_attempt, block: p.block});
      }
      return paid;
    }
    const committed = await retry();
    const indices = committed.map(p => p.block.some);
    assert.equal(new Set(indices).size, buyers.length);
    const routes = await Promise.all(indices.map(index => isArchived(env, ledger, index)));
    archived[ledger] = routes.filter(Boolean).length;
    assert.ok(archived[ledger] > 0 && archived[ledger] < buyers.length);

    // Drop the callbacks once inside the deduplication window. The same
    // transfer must now return the original block, even for archived debits.
    await stop(c.swap);
    await snapshotCall(env, 'load_canister_snapshot', id);
    await start(c.swap);
    assert.deepEqual(await wait(stage), blocked);
    assert.deepEqual(await records(), pending);
    assert.deepEqual((await retry()).map(p => p.block.some), indices);
    if (funding) {
      assert.equal(await balance(c.token, c.swap), 0n);
      assert.equal(await balance(c.icp, c.governance), 0n);
      for (const owner of buyers) {
        assert.equal(await balance(c.icp, c.swap, await swap('deposit_subaccount', owner)), bid);
      }
    } else {
      assert.equal(await balance(c.icp, c.governance), c.cap - BigInt(buyers.length) * c.icp_fee);
    }

    // Drop them again and age beyond the deduplication window before any
    // timer can retry the debit. Only verified history may settle it now.
    await stop(c.swap);
    await snapshotCall(env, 'load_canister_snapshot', id);
    await snapshotCall(env, 'delete_canister_snapshot', id);
    await advance(2n * DAY);
    if (funding) {
      await stop(c.icp);
      await start(c.governance);
    }
    await start(c.swap);
    assert.deepEqual(await wait(stage), blocked);
    assert.deepEqual(await records(), pending);
    await assert.rejects(swap('resume_settlement', executions[0]), /history/);
    await assert.rejects(swap('reconcile_payment', pending[0].id, indices[1]), /does not match/);
    await assert.rejects(swap('reconcile_payment', pending[0].id, 999_999n), /did not prove/);
    assert.deepEqual(await records(), pending);
    assert.deepEqual(await wait(stage), blocked);
    assert.equal((await swap('sale')).settled, 0n);
    assert.equal((await gov('stats')).live, false);
    for (const p of committed) {
      if (scan) {
        const execution = blocked.find(row=>row.operation_id.some===p.id).id;
        const recovered=await swap('recover_settlement',execution,p.id,p.created_at_time);
        assert.equal(recovered.status,'Receipt');
        assert.equal(recovered.operation,p.id);
        assert.equal(recovered.next_end,0n);
        assert.equal(recovered.block.some,p.block.some);
      }
      assert.equal(await swap('reconcile_payment', p.id, p.block.some), p.block.some);
    }
    const recovered = pending.map((p, i) => ({__proto__: null, ...p, block: committed[i].block}));
    assert.deepEqual(await records(), recovered);
    receipts.push(...recovered);
  }

  const settled = await wait('Done');
  assert.equal(new Set(settled.map(row => row.neuron)).size, buyers.length);
  for (const [i, owner] of buyers.entries()) {
    assert.equal(await swap('settle_buyer', owner), executions[i]);
    const member = (await gov('member', owner)).some;
    assert.equal(member.id, settled[i].neuron);
    assert.equal(member.stake, gross - c.token_fee);
    assert.equal(await balance(c.token, c.governance, await gov('staking_account', owner)), member.stake);
    assert.equal(await balance(c.icp, c.swap, await swap('deposit_subaccount', owner)), 0n);
  }
  assert.deepEqual(await swap('payments', 1n, 64), receipts);
  assert.equal((await swap('sale')).settled, BigInt(buyers.length));
  assert.equal(await swap('launch'), null);
  assert.equal((await swap('sale')).phase, 'Live');
  assert.equal((await gov('stats')).live, true);
  assert.equal(await balance(c.token, c.swap), 0n);
  assert.equal(await balance(c.token, c.governance), c.reserve);
  assert.equal(await balance(c.icp, c.governance), c.cap - BigInt(buyers.length) * c.icp_fee);
  return {recovered: 2 * buyers.length, archived};
}

