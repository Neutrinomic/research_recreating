// The trace follows a single payout after the controller restores just
// governance to simulate a missing reply. The actual CIV ledger keeps its
// debit. A separate recovery branch checks replay inside the duplicate window.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {IDL, lebEncode} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {networkBytes} from './cert/network.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
export {args} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const STAKE = 17n * UNIT;
const SURPLUS = UNIT / 10n;
const COUNCIL = 1, FUNDS = 3;
const bytes = p => Buffer.from(p.toUint8Array?.() ?? p);
const nat = n => lebEncode(BigInt(n));
const blob = value => Buffer.concat([nat(bytes(value).length), bytes(value)]);

async function snapshot(env, method, id) {
  const {pic, config: c, sender} = env;
  const type = IDL.Record({canister_id: IDL.Principal, ...(id ? {snapshot_id: IDL.Vec(IDL.Nat8)} : {})});
  return pic.updateCall({
    sender, canisterId: Principal.managementCanister(), method,
    targetSubnetId: await pic.getCanisterSubnetId(c.governance),
    arg: IDL.encode([type], [{canister_id: c.governance, snapshot_id: id}]),
  });
}

// Independently encode the two funds commands in Postcard field order.
// The public Rechain envelopes must commit to these exact terms and block.
function checkCommitments(c, owner, execution, p, payloads) {
  const config = networkBytes(c);
  const key = [nat(1), blob(owner), nat(2)]; // Disburse(owner, second generation)
  const flow = [nat(0), nat(execution)];
  const hold = [nat(0), nat(p.id), ...flow, blob(c.governance), ...config,
    ...key, blob(c.token), blob(p.from), blob(owner), blob([]), nat(p.gross),
    nat(p.fee), nat((1n << 64n) - 1n), nat(1), nat(p.created_at_time)];
  const finish = [nat(2), nat(p.id), ...key, ...flow, nat(1), nat(p.block.some)];
  for (const [i, command] of [hold, finish].entries()) {
    const payload = payloads[i];
    const expected = createHash('sha256').update('civic/action/v1\0')
      .update(payload.subarray(4, 18)).update(Buffer.concat(command)).digest();
    assert.deepEqual(payload.subarray(18), expected, 'payment commitment ' + i);
  }
}

// Launch with four equal buyers. A new member obtains liquid CIV from a
// voted, timelocked grant so claim uses an ordinary wallet deposit.
async function launchAndGrant(env, wait) {
  const {pic, buyers, outsider, config: c, call, balance, advance, transfer} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const gov = (...args) => call('governance', buyers[0], ...args);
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
  const gross = 18n * UNIT;
  const proposal = await gov('propose', 'Fund member', {
    tag: 'Grant', value: {icp: false, recipient: outsider, gross},
  });
  assert.equal(await gov('continue_roll', proposal, 0n), 4n);
  for (const voter of buyers.slice(1)) await call('governance', voter, 'vote', proposal, true);
  await advance(5n * DAY + 1n);
  assert.equal(await gov('finalize', proposal), 'Adopted');
  await advance(DAY + 1n);
  await wait(await gov('execute_grant', proposal), 'Confirmed');
  assert.equal(await balance(c.token, outsider), gross - c.token_fee);
  assert.equal(await balance(c.token, c.governance), c.reserve - gross);
}

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, buyers, sender, outsider: owner, config: c, call, balance, advance, transfer} = env;
  const gov = (...args) => call('governance', owner, ...args);
  const other = (...args) => call('governance', buyers[0], ...args);
  const member = async () => (await gov('member', owner)).some;
  const exit = async () => (await gov('stake_exit', owner)).some;
  const journal = async id => (await gov('payment', id)).some;
  const capacity = async domain => (await gov('history_capacity', domain)).some;
  const stop = canisterId => pic.stopCanister({canisterId, sender});
  const start = canisterId => pic.startCanister({canisterId, sender});
  const wallet = () => balance(c.token, owner);
  const treasury = () => balance(c.token, c.governance);
  assert.equal(new Set([owner, sender, ...buyers].map(p => p.toText())).size, 6);
  async function wait(id, status) {
    for (let i = 0; i < 120; i++) {
      const row = (await gov('payment_status', id)).some;
      assert.equal(row.id, id);
      if (row.status !== 'Pending') {
        assert.equal(row.status, status);
        return row;
      }
      await pic.tick(4);
    }
    assert.fail('payment ' + id + ' remained pending');
  }
  await launchAndGrant(env, wait);
  const account = await gov('staking_account', owner);
  assert.deepEqual(bytes(account), createHash('sha256').update('civic/stake/v1\0').update(bytes(owner)).digest());
  const vault = () => balance(c.token, c.governance, account);
  await assert.rejects(gov('claim', YEAR), /stake out of range/i);
  assert.equal(await gov('member', owner), null);
  await transfer(c.token, owner, c.governance, account, STAKE);
  const deposit = await vault();
  assert.equal(deposit, STAKE);
  const neuron = await gov('claim', YEAR);
  const initial = await member();
  assert.equal(neuron, 5n);
  assert.deepEqual(bytes(initial.owner), bytes(owner));
  assert.equal(initial.stake, deposit);
  await transfer(c.token, owner, c.governance, account, SURPLUS);
  assert.equal(await vault(), deposit + SURPLUS);
  await assert.rejects(gov('claim', YEAR), /in progress/i);
  assert.deepEqual(await member(), initial);

  const proposal = await gov('propose', 'Rejected motion', {tag: 'Motion', value: null});
  const reserved = await member();
  assert.equal(reserved.held, UNIT);
  assert.equal(reserved.stake, deposit);
  assert.equal(reserved.fees, 0n);
  await gov('continue_roll', proposal, 0n);
  const ballot = (await gov('ballots', proposal, neuron - 1n, 1))[0];
  const created = (await gov('proposal', proposal)).some.created;
  const base = deposit + deposit / 8n;
  assert.equal(ballot.id, neuron);
  assert.equal(ballot.power, base + base * (created - initial.since) / (16n * YEAR));
  await advance(4n * DAY + 1n);
  assert.equal(await gov('finalize', proposal), 'Rejected');
  assert.equal(await gov('finalize', proposal), 'Rejected');
  const charged = await member();
  assert.equal(charged.held, 0n);
  assert.equal(charged.fees, reserved.held);
  assert.equal(charged.stake, deposit);

  await gov('start_dissolving');
  const {unlock} = await member();
  assert.ok(unlock > BigInt(Math.floor(await pic.getTime() / 1000)));
  await assert.rejects(gov('disburse'), /locked/i);
  assert.equal(await gov('stake_exit', owner), null);
  await advance(YEAR + 1n);
  await assert.rejects(other('disburse'), /locked/i);
  assert.equal(await gov('voting_power', neuron), 0n);
  const before = await treasury();
  const prior = await wallet();
  const fee = await wait(await gov('disburse'), 'Confirmed');
  const fees = await journal(fee.operation_id);
  const feeCredit = await treasury() - before;
  assert.equal(feeCredit, UNIT - c.token_fee);
  assert.equal(fees.gross, UNIT);
  assert.equal(fees.fee, c.token_fee);
  assert.ok(fees.created_at_time / 1_000_000_000n >= unlock);
  assert.deepEqual(bytes(fees.to), bytes(c.governance));
  assert.deepEqual(fees.from, account);
  assert.deepEqual(fees.block, fee.block);
  assert.equal((await exit()).stage, 'Fees');
  const paired = await member();
  assert.equal(paired.fees, 0n);
  assert.equal(paired.stake, deposit - UNIT);
  assert.equal(paired.withdrawing, true);
  assert.equal(await wallet(), prior);
  const atFee = new Map();
  for (const domain of [COUNCIL, FUNDS]) {
    const q = await capacity(domain);
    assert.equal(q.reserved, 2n);
    atFee.set(domain, q.written);
  }

  await stop(c.token);
  const id = await gov('disburse');
  assert.notEqual(id, fee.id);
  const held = await wait(id, 'Blocked');
  assert.equal(held.stage, 'Transfer');
  const original = await journal(held.operation_id);
  assert.equal(original.gross, paired.stake);
  assert.equal(original.fee, c.token_fee);
  assert.equal(original.block, null);
  assert.equal(original.attempts, 1);
  assert.deepEqual(original.from, account);
  assert.equal(original.sub.length, 0);
  assert.deepEqual(bytes(original.sender), bytes(c.governance));
  assert.deepEqual(bytes(original.ledger), bytes(c.token));
  assert.equal(await gov('disburse'), id);
  await assert.rejects(gov('resume_payment', id), /retry delay/);
  await assert.rejects(call('governance', Principal.anonymous(), 'resume_payment', id), /authentication/);

  await stop(c.governance);
  const snap = await snapshot(env, 'take_canister_snapshot');
  const [{id: saved}] = IDL.decode([IDL.Record({id: IDL.Vec(IDL.Nat8)})], snap);
  await start(c.token);
  await start(c.governance);
  await advance(360n);
  async function replay() {
    await other('resume_payment', id);
    const row = await wait(id, 'Confirmed');
    const p = await journal(held.operation_id);
    assert.deepEqual({...p}, {...original, attempts: 2, last_attempt: p.last_attempt, block: row.block});
    assert.ok(p.last_attempt - p.created_at_time >= 300_000_000_000n);
    assert.equal(await wallet(), prior + paired.stake - c.token_fee);
    assert.equal(await vault(), SURPLUS);
    return p.block.some;
  }
  const exact = await replay();
  assert.notEqual(exact, fees.block.some);
  async function loseReply(expired) {
    await stop(c.governance);
    await snapshot(env, 'load_canister_snapshot', saved);
    if (expired) {
      await snapshot(env, 'delete_canister_snapshot', saved);
      await advance(2n * DAY);
    }
    await start(c.governance);
    assert.deepEqual(await wait(id, 'Blocked'), held);
    assert.deepEqual(await journal(held.operation_id), original);
    assert.equal(await wallet(), prior + paired.stake - c.token_fee);
    assert.equal(await vault(), SURPLUS);
  }
  // Alternate branch. The identical debit returns its original block.
  await loseReply(false);
  assert.equal(await replay(), exact);

  // The trace starts on this branch. At expiry no replay is permitted.
  await loseReply(true);
  await assert.rejects(other('resume_payment', id), /history/);
  await assert.rejects(other('reconcile_payment', held.operation_id, fees.block.some), /does not match/);
  await assert.rejects(gov('claim', YEAR), /in progress/);
  await assert.rejects(gov('refund_unstaked'), /in progress/);
  assert.equal(await gov('disburse'), id);
  assert.deepEqual(await member(), paired);
  const checkpoints = [];
  async function observe(status) {
    const row = await wait(id, status);
    const n = await member();
    const x = await exit();
    const p = await journal(row.operation_id);
    assert.equal(x.stage, 'Disburse');
    assert.equal(x.execution, row.id);
    assert.equal(x.operation_id, row.operation_id);
    assert.equal(x.generation, 2n);
    assert.equal(x.failed, false);
    assert.deepEqual(x.block, row.block);
    assert.deepEqual({...p}, {...original, block: row.block});
    const memo = Buffer.alloc(16);
    memo.write('Civic-v1');
    memo.writeBigUInt64BE(p.id, 8);
    const cq = await capacity(COUNCIL), fq = await capacity(FUNDS);
    assert.equal(await treasury(), before + feeCredit);
    checkpoints.push({
      step: row.stage, execution: String(row.id), operation: String(row.operation_id),
      status: row.status, deposit: Number(deposit), credited: Number(initial.stake),
      reservedFee: Number(reserved.held), assessed: Number(charged.fees), feeCredit: Number(feeCredit),
      gross: Number(p.gross), network: Number(p.fee), unlocked: p.created_at_time / 1_000_000_000n >= unlock,
      principalMatches: bytes(p.to).equals(bytes(owner)), memoMatches: bytes(p.memo).equals(memo),
      gain: Number(await wallet() - prior), vault: Number(await vault()), stake: Number(n.stake),
      withdrawing: n.withdrawing, receipt: p.block !== null, accounted: x.block !== null,
      councilReserved: Number(cq.reserved), fundsReserved: Number(fq.reserved), attempts: p.attempts,
      councilRows: Number(cq.written - atFee.get(COUNCIL)), fundsRows: Number(fq.written - atFee.get(FUNDS)),
    });
  }
  await observe('Blocked');
  assert.equal(await other('reconcile_payment', held.operation_id, exact), exact);
  const confirmed = await wait(id, 'Confirmed');
  assert.equal(confirmed.block.some, exact);
  assert.equal(await gov('disburse'), id);
  assert.equal(await other('reconcile_payment', held.operation_id, exact), exact);
  await observe('Confirmed');
  assert.equal((await member()).stake, 0n);
  assert.equal(await vault(), SURPLUS);
  assert.equal(await wallet(), prior + paired.stake - c.token_fee);

  await checkClosedHistories(env, ctx.baseline, [['governance', COUNCIL], ['governance', FUNDS]]);
  for (const domain of [COUNCIL, FUNDS]) {
    const start = atFee.get(domain);
    const history = await gov('history_page', domain, start, 16);
    assert.equal(history.log_length, start + 2n);
    const payloads = history.blocks.map(({block}) => Buffer.from(block.disclosure.value.payload));
    assert.deepEqual(payloads.map(p => p[5]), domain === FUNDS ? [1, 3] : [81, 84]);
    for (const p of payloads) {
      assert.equal(p.readBigUInt64BE(6), held.operation_id);
      assert.equal(p.readInt32BE(14), -1);
    }
    if (domain === FUNDS) {
      const paid = await journal(held.operation_id);
      checkCommitments(c, owner, id, paid, payloads);
      if (c.index) {
        for (const index of [null,c.root]) {
          assert.throws(() => checkCommitments({...c,index}, owner, id, paid, payloads),
            /payment commitment 0/);
        }
      }
      assert.throws(() => checkCommitments(c, owner, id, {...paid, gross: paid.gross + 1n}, payloads),
        /payment commitment 0/);
      assert.throws(() => checkCommitments(c, owner, id, {...paid, block: {some: exact + 1n}}, payloads),
        /payment commitment 1/);
    }
  }
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow: 'civic.payment', version: 1, execution: String(id), checkpoints,
    }), {flag: 'wx'});
  }
  return {id, exact};
}
