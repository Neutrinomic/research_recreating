// One exit receives an identical retry and three ledger lookups in the
// same batch. A separate exit has no receipt when the retry window ends.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const COUNCIL = 1, FUNDS = 3;

async function snapshot({pic, sender, config}, method, id) {
  const shape = IDL.Record({canister_id: IDL.Principal, ...(id ? {snapshot_id: IDL.Vec(IDL.Nat8)} : {})});
  return pic.updateCall({
    sender, canisterId: Principal.managementCanister(), method,
    targetSubnetId: await pic.getCanisterSubnetId(config.governance),
    arg: IDL.encode([shape], [{canister_id: config.governance, snapshot_id: id}]),
  });
}

// Observe the number of blocks and fees burned independently of Civic.
async function ledgerState({pic, config: c}) {
  const range = IDL.Record({start: IDL.Nat, length: IDL.Nat});
  const query = (method, arg) => pic.queryCall({canisterId: c.token, method, arg});
  const log = await query('icrc3_get_blocks', IDL.encode([IDL.Vec(range)], [[]]));
  const [{log_length: blocks}] = IDL.decode([IDL.Record({log_length: IDL.Nat})], log);
  const [supply] = IDL.decode([IDL.Nat], await query('icrc1_total_supply', IDL.encode([], [])));
  return {blocks, supply};
}

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, buyers, outsider, sender, transfer, balance, advance, call} = env;
  const [owner, delayed, donor1, donor2] = buyers;
  const gov = (user, ...args) => call('governance', user, ...args);
  const read = (...args) => gov(outsider, ...args);
  const swap = (...args) => call('swap', outsider, ...args);
  const stop = canisterId => pic.stopCanister({canisterId, sender});
  const start = canisterId => pic.startCanister({canisterId, sender});
  const member = async user => (await read('member', user)).some;
  const exit = async user => (await read('stake_exit', user)).some;
  const capacity = async domain => (await read('history_capacity', domain)).some;
  const journal = async id => (await read('payment', id)).some;
  const status = async id => (await read('payment_status', id)).some;
  const pause = async value => assert.equal((await gov(sender, 'set_dispatch_paused', value)).paused, value);
  async function wait(id, expected) {
    for (let i = 0; i < 120; i++) {
      const row = await status(id);
      assert.equal(row.id, id);
      if (row.status === expected) return row;
      assert.equal(row.status, 'Pending');
      await pic.tick(2);
    }
    assert.fail('payment ' + id + ' did not reach ' + expected);
  }

  assert.equal(new Set([...buyers, outsider, sender].map(p => p.toText())).size, 6);
  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp, buyer, c.swap, await swap('deposit_subaccount', buyer), 3n * UNIT);
    assert.equal(await call('swap', buyer, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const buyer of buyers) ids.push(await swap('settle_buyer', buyer));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  for (const buyer of buyers) await gov(buyer, 'start_dissolving');
  await advance(366n * DAY);

  // The vault can fund two debits. Insufficient funds must not conceal a
  // second transfer. Extra deposits do not change the recorded stake.
  const stake = c.pool / 4n - c.token_fee;
  const account = await read('staking_account', owner);
  const vault = () => balance(c.token, c.governance, account);
  for (const donor of [donor1, donor2]) {
    await wait(await gov(donor, 'disburse'), 'Confirmed');
    await transfer(c.token, donor, c.governance, account, stake / 2n);
  }
  assert.equal(await vault(), 2n * stake);
  assert.equal((await member(owner)).stake, stake);
  assert.equal(await balance(c.token, owner), 0n);
  const initial = await ledgerState(env);
  const exact = initial.blocks;
  const paid = {blocks: exact + 1n, supply: initial.supply - c.token_fee};
  const before = new Map();
  for (const domain of [COUNCIL, FUNDS]) {
    const q = await capacity(domain);
    assert.equal(q.reserved, 0n);
    before.set(domain, q.written);
  }
  await stop(c.token);
  const id = await gov(owner, 'disburse');
  const held = await wait(id, 'Blocked');
  assert.equal(held.stage, 'Transfer');
  const op = held.operation_id;
  const original = await journal(op);
  assert.equal(original.id, op);
  assert.equal(original.attempts, 1);
  assert.equal(original.block, null);
  assert.equal(original.failed, false);
  assert.equal(original.gross, stake);
  assert.equal(original.fee, c.token_fee);
  assert.deepEqual(original.from, account);
  assert.equal(original.sub.length, 0);
  for (const [field, principal] of [['to', owner], ['sender', c.governance], ['ledger', c.token]]) {
    assert.deepEqual(Uint8Array.from(original[field]), principal.toUint8Array());
  }
  const holding = await member(owner);
  assert.equal(holding.withdrawing, true);
  assert.equal(holding.stake, stake);
  const pending = await exit(owner);
  assert.equal(pending.operation_id, op);
  assert.equal(pending.execution, id);
  assert.equal(pending.block, null);

  // Restore governance alone after one real debit. The ledger, its
  // duplicate table and both account balances remain at the paid state.
  await stop(c.governance);
  const saved = await snapshot(env, 'take_canister_snapshot');
  const [{id: key}] = IDL.decode([IDL.Record({id: IDL.Vec(IDL.Nat8)})], saved);
  await start(c.token);
  await start(c.governance);
  await advance(360n);
  await read('resume_payment', id);
  assert.equal((await wait(id, 'Confirmed')).block.some, exact);
  const checkDebit = async () => {
    assert.deepEqual(await ledgerState(env), paid);
    assert.equal(await balance(c.token, owner), stake - c.token_fee);
    assert.equal(await vault(), stake);
  };
  await checkDebit();
  await stop(c.governance);
  await snapshot(env, 'load_canister_snapshot', key);
  await snapshot(env, 'delete_canister_snapshot', key);
  await start(c.governance);
  assert.deepEqual(await status(id), held);
  assert.deepEqual(await journal(op), original);
  assert.deepEqual(await member(owner), holding);
  await checkDebit();

  // All four calls start before the replica advances. Pause only the
  // dispatcher after submission so receipt callbacks can still retire.
  const {resume_payment: resume, reconcile_payment: lookup} = ctx.baseline.wire;
  const batch = [];
  for (const [actor, method, args] of [
    [owner, resume, [id]], [donor1, lookup, [op, exact]], [donor2, lookup, [op, exact]],
    [outsider, lookup, [op, exact - 1n]],
  ]) {
    const ticket = await pic.client.submitCall({
      canisterId: c.governance, sender: actor, method: method.methodName, payload: method.encodeRequest(args),
    });
    batch.push([method, ticket]);
  }
  await pic.tick();
  await pause(true);
  const results = [];
  for (const [method, ticket] of batch) {
    results.push(method.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body)));
  }
  assert.ok('ok' in results[0], results[0].err);
  assert.equal(results[1].ok, exact);
  assert.equal(results[2].ok, exact);
  assert.match(results[3].err, /does not match/);
  const sealed = await journal(op);
  assert.equal(sealed.block.some, exact);
  assert.deepEqual({...sealed}, {...original, attempts: 2, last_attempt: sealed.last_attempt, block: sealed.block});
  assert.ok(sealed.last_attempt - original.created_at_time >= 300_000_000_000n);
  // Takt has queued the resolved reply. Until its next turn the node
  // still exposes Transfer input, although Funds already has the block.
  const queued = await status(id);
  assert.equal(queued.status, 'Pending');
  assert.equal(queued.stage, 'Transfer');
  assert.equal(queued.block.some, exact);
  assert.deepEqual(await exit(owner), pending);
  assert.deepEqual(await member(owner), holding);
  assert.equal((await capacity(FUNDS)).reserved, 0n);
  assert.equal((await capacity(COUNCIL)).reserved, 1n);
  await checkDebit();
  await pause(false);
  const confirmed = await wait(id, 'Confirmed');
  assert.equal(confirmed.block.some, exact);
  assert.equal(await gov(owner, 'disburse'), id);
  assert.equal(await read('reconcile_payment', op, exact), exact);
  await read('resume_payment', id);
  assert.deepEqual(await status(id), confirmed);
  assert.deepEqual(await journal(op), sealed);
  assert.deepEqual({...await exit(owner)}, {...pending, block: sealed.block});
  assert.equal((await member(owner)).stake, 0n);
  assert.equal((await member(owner)).withdrawing, false);
  await checkDebit();
  await checkClosedHistories(env, ctx.baseline, [['governance', COUNCIL], ['governance', FUNDS]]);
  for (const domain of [COUNCIL, FUNDS]) {
    const from = before.get(domain);
    const page = await read('history_page', domain, from, 16);
    const entries = page.blocks.map(({block}) => {
      const p = Buffer.from(block.disclosure.value.payload);
      assert.equal(p.readBigUInt64BE(6), op);
      return [p[5], p.readInt32BE(14)];
    });
    assert.deepEqual(entries, domain === FUNDS ? [[1, 1], [6, 0], [3, -1]] : [[81, 1], [84, -1]]);
    assert.equal(page.log_length, from + BigInt(entries.length));
  }

  // A second member has no debit and no exact receipt. The first
  // millisecond at or beyond 23 hours must already refuse a resend.
  await stop(c.token);
  const other = await gov(delayed, 'disburse');
  const blocked = await wait(other, 'Blocked');
  await start(c.token);
  assert.equal(blocked.stage, 'Transfer');
  const payment = await journal(blocked.operation_id);
  const q = async () => [await capacity(COUNCIL), await capacity(FUNDS)];
  const heldState = async () => [
    await member(delayed), await exit(delayed), await journal(blocked.operation_id), await status(other), await q(),
  ];
  const locked = await heldState();
  assert.equal(locked[0].stake, stake);
  assert.equal(locked[0].withdrawing, true);
  assert.equal(payment.block, null);
  for (const quota of locked[4]) assert.equal(quota.reserved, 1n);
  const expiry = payment.created_at_time + 23n * 3600n * 1_000_000_000n;
  await pic.setTime(Number((expiry + 999_999n) / 1_000_000n));
  await assert.rejects(read('resume_payment', other), /retry expired/);
  await assert.rejects(read('reconcile_payment', payment.id, exact), /does not match/);
  await assert.rejects(read('reconcile_payment', payment.id, paid.blocks), /did not prove/);
  await advance(2n * DAY);
  await assert.rejects(read('resume_payment', other), /retry expired/);
  assert.equal(await gov(delayed, 'disburse'), other);
  assert.deepEqual(await heldState(), locked);
  assert.equal(await balance(c.token, delayed), 0n);
  assert.equal(await balance(c.token, c.governance, payment.from), stake);
  await checkDebit();
  return {confirmed: id, block: exact, heldAfterExpiry: other};
}
