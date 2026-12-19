// One CIV treasury at its rolling cap. An adopted grant consumes 5% of
// the opening balance. A second grant must keep the remaining 5% reserved
// through an uncertain reply, even after its dispatch authority expires.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const principal = bytes => Principal.fromUint8Array(Uint8Array.from(bytes)).toText();

export async function seed(ctx) {
  const {pic, config: c, sender, buyers, outsider, call, transfer, balance, advance} =
    await setup(ctx, {count: 4});
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', outsider, ...args);
  const member = (owner, ...args) => call('governance', owner, ...args);
  const proposal = async id => (await gov('proposal', id)).some;
  const budget = () => gov('budget', false);
  const treasury = () => balance(c.token, c.governance);
  const recipient = () => balance(c.token, outsider);
  const stop = canisterId => pic.stopCanister({canisterId, sender});
  const start = canisterId => pic.startCanister({canisterId, sender});

  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), c.max_bid);
    assert.equal(await call('swap', owner, 'confirm_bid'), c.max_bid);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const settlements = [];
  for (const owner of buyers) settlements.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, settlements);
  assert.equal(await swap('launch'), null);
  assert.equal((await gov('stats')).live, true);
  assert.equal(await treasury(), c.reserve);
  assert.equal(await recipient(), 0n);

  const gross = c.reserve / 20n;
  const net = gross - c.token_fee;
  const action = amount => ({tag: 'Grant', value: {icp: false, recipient: outsider, gross: amount}});
  await assert.rejects(member(buyers[0], 'propose', 'Over single cap', action(gross + 1n)), /5%/);
  async function wait(id, status) {
    for (let round = 0; round < 120; round++) {
      const row = (await gov('payment_status', id)).some;
      assert.equal(row.id, id);
      if (row.status !== 'Pending') {
        assert.equal(row.status, status);
        return row;
      }
      await pic.tick(2);
    }
    assert.fail('payment did not reach ' + status);
  }

  const execute = id => gov('execute_grant', id);
  async function propose(owner, name, request = action(gross)) {
    const id = await member(owner, 'propose', name, request);
    await gov('continue_roll', id, 0n);
    if (request.tag === 'Grant') {
      for (const voter of buyers) if (voter !== owner) await member(voter, 'vote', id, true);
    }
    return id;
  }
  // First establish an actual charge, then fill the next voting window.
  // The earlier authorization has first claim on the remaining allowance.
  const prior = await propose(buyers[0], 'Prior grant');
  await advance(5n * DAY + 1n);
  assert.equal(await gov('finalize', prior), 'Adopted');
  await advance(DAY + 1n);
  const previous = await wait(await execute(prior), 'Confirmed');
  assert.equal((await budget()).spent, gross);
  assert.equal(await treasury(), c.reserve - gross);
  assert.equal(await recipient(), net);
  const active = await propose(buyers[1], 'Active grant');
  const rival = await propose(buyers[2], 'Later grant');
  const rejected = await propose(buyers[3], 'Unopposed fee change',
    {tag:'ChangeFee',value:{fee:200_000_000n,revision:0n}});
  await advance(5n * DAY + 1n);
  for (const id of [active,rival,rejected]) {
    assert.equal(await gov('finalize', id), id === rejected ? 'Rejected' : 'Adopted');
  }
  await assert.rejects(execute(rejected), /no execution authority/);
  await assert.rejects(execute(active), /timelock/);
  assert.equal(await gov('grant', active), null);
  const decided = (await proposal(active)).decided;
  const deadline = decided + 8n * DAY;
  await advance(DAY + 1n);
  await assert.rejects(execute(rival), new RegExp('earlier grant '+active+' first'));
  assert.equal(await gov('grant',rival),null);
  const execution = await execute(active);
  await stop(c.token);
  const held = await wait(execution, 'Blocked');
  await start(c.token);
  assert.equal(held.stage, 'Transfer');
  assert.equal(held.block, null);
  assert.notEqual(held.operation_id, previous.operation_id);
  await assert.rejects(execute(rival), /pending grant/);
  await assert.rejects(gov('resume_payment', execution), /retry delay/);
  assert.equal(await execute(active), execution);
  assert.equal((await budget()).reserved, gross);
  assert.equal(await recipient(), net);
  // On this disposable installation only, keep the ledger debit but
  // restore governance to its blocked payment. All checkpoints are taken
  // after restoration. The clock moves forward and the ledger never resets.
  async function snapshot(method, id) {
    const field = id ? {snapshot_id: IDL.Vec(IDL.Nat8)} : {};
    const request = IDL.Record({canister_id: IDL.Principal, ...field});
    return pic.updateCall({
      sender, canisterId: Principal.managementCanister(), method,
      targetSubnetId: await pic.getCanisterSubnetId(c.governance),
      arg: IDL.encode([request], [{canister_id: c.governance, snapshot_id: id}]),
    });
  }
  const original = (await gov('payment', held.operation_id)).some;
  await stop(c.governance);
  const bytes = await snapshot('take_canister_snapshot');
  const [{id}] = IDL.decode([IDL.Record({id: IDL.Vec(IDL.Nat8)})], bytes);
  await start(c.governance);
  await advance(360n);
  await gov('resume_payment', execution);
  const committed = await wait(execution, 'Confirmed');
  const block = committed.block.some;
  assert.notEqual(block, previous.block.some);
  const retry = (await gov('payment', held.operation_id)).some;
  assert.ok(retry.last_attempt - original.last_attempt >= 300_000_000_000n);
  assert.ok(retry.last_attempt / 1_000_000_000n < deadline);
  assert.deepEqual({...retry}, {...original, attempts: 2, last_attempt: retry.last_attempt, block: committed.block});
  await assert.rejects(execute(rival), /rolling seven-day treasury cap/);
  assert.equal((await budget()).spent, 2n * gross);
  assert.equal(await treasury(), c.reserve - 2n * gross);
  assert.equal(await recipient(), 2n * net);
  await stop(c.governance);
  await snapshot('load_canister_snapshot', id);
  await snapshot('delete_canister_snapshot', id);
  await start(c.governance);
  assert.deepEqual(await wait(execution, 'Blocked'), held);
  assert.deepEqual((await gov('payment', held.operation_id)).some, original);

  const checkpoints = [];
  function units(amount, unit = gross) {
    assert.equal(amount % unit, 0n);
    return Number(amount / unit);
  }
  async function observe(step) {
    const done = step === 'Accounted';
    const row = await wait(execution, done ? 'Confirmed' : 'Blocked');
    const grant = (await gov('grant', active)).some;
    const receipt = (await gov('payment', row.operation_id)).some;
    const decision = await proposal(active);
    const book = await budget();
    const cash = await treasury();
    const proceeds = await recipient();
    const now = BigInt(Math.floor(await pic.getTime() / 1000));
    const expired = now >= deadline;
    assert.equal(expired, step !== 'MissingReply');
    assert.equal(decision.status, done ? 'Executed' : 'Adopted');
    assert.equal(decision.decided, decided);
    assert.equal(grant.id, active);
    assert.ok(grant.admitted >= decided + DAY && grant.admitted < deadline);
    assert.equal(grant.execution, row.id);
    assert.equal(grant.operation_id.some, held.operation_id);
    assert.equal(grant.icp, false);
    assert.equal(grant.status, done ? 'Confirmed' : 'Pending');
    if (done) assert.ok(grant.confirmed >= deadline && grant.confirmed <= now);
    else assert.equal(grant.confirmed, 0n);
    assert.equal(receipt.id, held.operation_id);
    assert.equal(receipt.attempts, 1, 'restored governance must not resend');
    assert.equal(receipt.failed, false);
    assert.equal(receipt.created_at_time / 1_000_000_000n, grant.admitted);
    assert.deepEqual(grant.block, row.block);
    assert.deepEqual(receipt.block, done ? committed.block : null);
    assert.deepEqual(receipt.block, row.block);
    assert.equal(principal(receipt.sender), c.governance.toText());
    assert.equal(principal(receipt.ledger), c.token.toText());
    assert.equal(receipt.from.length + receipt.sub.length, 0);
    for (const [payee, p] of [[grant.recipient, grant], [receipt.to, receipt]]) {
      assert.equal(principal(payee), outsider.toText());
      assert.equal(p.gross, gross);
      assert.equal(p.fee, c.token_fee);
    }
    assert.equal(book.pending?.some ?? null, done ? null : active);
    assert.equal(book.opening, c.reserve);
    assert.equal(book.single, gross);
    assert.equal(book.limit, 2n * gross);
    assert.equal(book.spent, (expired ? 0n : gross) + (done ? gross : 0n));
    assert.equal(book.reserved, done ? 0n : gross);
    assert.ok(book.spent + book.reserved <= book.limit);
    assert.equal(cash, c.reserve - 2n * gross);
    assert.equal(proceeds, 2n * net);
    assert.equal(await gov('grant', rival), null);
    assert.equal(await gov('grant', rejected), null);
    checkpoints.push({
      step, execution: String(row.id), stage: row.stage, status: row.status,
      decision: decision.status, expired, receipt: receipt.block !== null,
      sentDay: 1 + Number((receipt.created_at_time / 1_000_000_000n - decided) / DAY),
      opening: units(book.opening), cap: units(book.limit), single: units(book.single),
      spent: units(book.spent), reserved: units(book.reserved), cash: units(cash),
      credits: units(proceeds, net),
    });
  }

  await assert.rejects(execute(rival), /pending grant/);
  await observe('MissingReply');
  await advance(7n * DAY);
  await assert.rejects(execute(rival), /window expired/);
  await assert.rejects(gov('resume_payment', execution), /retry expired/);
  await assert.rejects(gov('reconcile_payment', held.operation_id, previous.block.some), /does not match/);
  await observe('ExpiredHold');
  assert.equal(await gov('reconcile_payment', held.operation_id, block), block);
  await observe('Accounted');
  assert.equal(await execute(active), execution);
  assert.equal(await gov('reconcile_payment', held.operation_id, block), block);
  assert.equal((await budget()).spent, gross);
  assert.equal(await recipient(), 2n * net);
  await advance(7n * DAY);
  assert.equal((await budget()).spent, 0n);
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow: 'civic.payment', version: 1, execution: String(execution), checkpoints,
    }), {flag: 'wx'});
  }
  return {execution, block};
}
