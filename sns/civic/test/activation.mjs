// Confirm a single activation across the floor-allocation fee boundary.
// Fault injection restores only swap. Both ledgers and governance keep all
// committed effects while the caller loses its view of the latest receipt.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {reachManualClose, waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const key = p => Buffer.from(p.toUint8Array?.() ?? p).toString('hex');

async function saveSwap({pic, sender, config}) {
  const canister_id = config.swap;
  const targetSubnetId = await pic.getCanisterSubnetId(canister_id);
  async function snapshot(method, id) {
    const field = id ? {snapshot_id: IDL.Vec(IDL.Nat8)} : {};
    const request = IDL.Record({canister_id: IDL.Principal, ...field});
    return pic.updateCall({
      sender, targetSubnetId, canisterId: Principal.managementCanister(), method,
      arg: IDL.encode([request], [{canister_id, snapshot_id: id}]),
    });
  }
  const swap = {canisterId: canister_id, sender};
  await pic.stopCanister(swap);
  const bytes = await snapshot('take_canister_snapshot');
  const [{id}] = IDL.decode([IDL.Record({id: IDL.Vec(IDL.Nat8)})], bytes);
  await pic.startCanister(swap);
  return async () => {
    await pic.stopCanister(swap);
    await snapshot('load_canister_snapshot', id);
    await snapshot('delete_canister_snapshot', id);
    await pic.startCanister(swap);
  };
}

async function exercise(ctx, residue) {
  const pool = 1_000_000n * UNIT - 1n + residue;
  const env = await setup(ctx, {count: 3, token_fee: 1n, pool});
  const {config: c, pic, sender, buyers, outsider, call, transfer, balance, advance} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const launch = () => swap('launch');
  const sale = () => swap('sale');
  const account = async (read, chain) => (await read('history_capacity', chain)).some;
  const payments = () => swap('payments', 1n, 64);
  const stop = canisterId => pic.stopCanister({canisterId, sender});
  const start = canisterId => pic.startCanister({canisterId, sender});
  const count = BigInt(buyers.length);
  const bid = UNIT;
  const net = count * (bid - c.icp_fee);
  const gross = pool / count;
  const due = residue > c.token_fee;
  assert.equal(pool - count * gross, residue);
  assert.equal(bid, 10000n * c.icp_fee);
  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), bid);
    assert.equal(await call('swap', owner, 'confirm_bid'), bid);
  }
  await reachManualClose(pic, c, swap);
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, ids);
  const settled = await sale();
  assert.equal(settled.raised, count * bid);
  assert.equal(settled.settled, count);
  assert.equal(settled.allocated, count * gross);
  assert.equal(await balance(c.token, c.swap), residue);
  assert.equal(await balance(c.token, c.governance), c.reserve);
  assert.equal(await balance(c.icp, c.governance), net);
  assert.equal((await payments()).length, 6);
  for (const owner of buyers) {
    const member = (await gov('member', owner)).some;
    assert.equal(member.stake, gross - c.token_fee);
    assert.equal(await balance(c.token, c.governance, await gov('staking_account', owner)), member.stake);
  }
  const before = await account(gov, 1);
  assert.equal((await gov('stats')).live, false);
  await assert.rejects(gov('activate', count, net), /only swap/);

  if (due) {
    await stop(c.token);
    const execution = (await launch()).some;
    async function wait(status) {
      for (let round = 0; round < 120; round++) {
        const row = (await swap('payment_status', execution)).some;
        if (row.status === status) return row;
        assert.equal(row.status, 'Pending');
        await pic.tick(2);
      }
      assert.fail('treasury transfer never reached ' + status);
    }
    const held = await wait('Blocked');
    assert.equal(held.stage, 'Transfer');
    assert.equal(held.block, null);
    const payment = async () => (await swap('payment', held.operation_id)).some;
    const original = await payment();
    assert.equal(original.gross, residue);
    assert.equal(original.fee, c.token_fee);
    assert.equal(key(original.ledger), key(c.token));
    assert.equal(key(original.sender), key(c.swap));
    assert.equal(key(original.to), key(c.governance));
    assert.equal(original.from.length + original.sub.length, 0);
    const pending = await sale();
    assert.equal(pending.residue_pending, residue);
    assert.equal(pending.residue_paid, false);
    assert.equal(pending.activating, false);
    assert.equal((await launch()).some, execution);
    await start(c.token);
    const restorePayment = await saveSwap(env);
    await advance(360n);
    await swap('resume_payment', execution);
    const block = (await wait('Confirmed')).block.some;
    assert.equal((await payment()).block.some, block);
    await restorePayment();
    await advance(2n * DAY);
    assert.deepEqual(await wait('Blocked'), held);
    assert.deepEqual(await payment(), original);
    assert.equal(await balance(c.token, c.swap), 0n);
    assert.equal(await balance(c.token, c.governance), c.reserve + residue - c.token_fee);
    assert.equal((await launch()).some, execution);
    await assert.rejects(swap('resume_payment', execution), /retry expired/);
    const priorBlock = (await payments()).find(p => key(p.ledger) === key(c.token)).block.some;
    await assert.rejects(swap('reconcile_payment', held.operation_id, priorBlock), /does not match/);
    assert.deepEqual(await sale(), pending);
    assert.deepEqual(await account(gov, 1), before);
    assert.equal((await gov('stats')).live, false);
    assert.equal(await swap('reconcile_payment', held.operation_id, block), block);
    assert.equal((await wait('Confirmed')).block.some, block);
    assert.equal((await sale()).residue_operation.some, held.operation_id);
  }

  const ready = await sale();
  const receipts = await payments();
  const funds = await account(swap, 3);
  const records = await account(swap, 2);
  assert.equal(ready.residue_paid, due);
  assert.equal(ready.residue_pending, 0n);
  assert.equal(ready.residue_operation !== null, due);
  assert.equal(receipts.length, due ? 7 : 6);
  assert.equal(funds.reserved, 0n);
  assert.equal(records.reserved, 2n);
  if (due) {
    // Commit the swap's intent while the peer is unreachable. After activation,
    // undo only the reply at swap. Governance must accept an exact retry once.
    await stop(c.governance);
    await assert.rejects(launch(), /peer response unavailable/);
    const intent = await sale();
    assert.equal(intent.phase, 'Committed');
    assert.equal(intent.activating, true);
    assert.equal((await account(swap, 2)).reserved, 1n);
    const restoreIntent = await saveSwap(env);
    await start(c.governance);
    assert.equal(await launch(), null);
    const active = await account(gov, 1);
    assert.equal(active.written, before.written + 1n);
    await restoreIntent();
    assert.deepEqual(await sale(), intent);
    assert.equal((await gov('stats')).live, true);
    // Simulate the authenticated swap sender only for these conflict probes.
    for (const pair of [[count - 1n, net], [count, net - 1n]]) {
      await assert.rejects(call('governance', c.swap, 'activate', ...pair), /conflicting activation/);
    }
    assert.deepEqual(await account(gov, 1), active);
  } else if (residue === 0n) {
    // Submit two users' calls before driving either to completion. The
    // scheduler chooses delivery order. Both replies must report success.
    const wire = ctx.baseline.wire.launch;
    const tickets = [];
    for (const actor of [buyers[0], outsider]) {
      tickets.push(await pic.client.submitCall({
        canisterId: c.swap, sender: actor, method: wire.methodName, payload: wire.encodeRequest([]),
      }));
    }
    for (const ticket of tickets) {
      const result = await pic.client.awaitCall(ticket);
      assert.equal(wire.decodeResponse(new Uint8Array(result.body)).ok, null);
    }
    assert.equal((await sale()).phase, 'Live');
  }
  assert.equal(await launch(), null);
  assert.equal(await launch(), null);
  const live = await sale();
  assert.equal(live.phase, 'Live');
  assert.equal(live.activating, false);
  assert.equal(live.residue_paid, due);
  const stats = await gov('stats');
  assert.equal(stats.live, true);
  assert.equal(stats.neurons, count);
  assert.equal(stats.icp_treasury, net);
  assert.equal((await account(gov, 1)).written, before.written + 1n);
  assert.equal((await account(swap, 2)).written, records.written + 2n);
  assert.equal((await account(swap, 2)).reserved, 0n);
  assert.deepEqual(await account(swap, 3), funds);
  assert.deepEqual(await payments(), receipts);
  assert.equal(await balance(c.icp, c.governance), net);
  assert.equal(await balance(c.token, c.swap), due ? 0n : residue);
  assert.equal(await balance(c.token, c.governance), c.reserve + (due ? residue - c.token_fee : 0n));
  return {residue, transferred: due, receipts: receipts.length, recovered: due};
}

export async function seed(ctx) {
  const runs = [];
  for (const residue of [2n, 1n, 0n]) runs.push(await exercise(ctx, residue));
  return {runs};
}
