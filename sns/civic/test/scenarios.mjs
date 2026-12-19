// End-to-end acceptance cases for the invariants in proof/verification.toml.
// The ledgers, all three Civic instances and the managed app are installed Wasm.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import {checkClosedHistories} from './cert/history.mjs';
import {fixture} from './fixture/load.mjs';
import {setup, UNIT, DAY} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const anonymous = Principal.anonymous();
const motion = {tag: 'Motion', value: null};
const feeChange = fee => ({tag: 'ChangeFee', value: {fee, revision: 0n}});
const grant = (recipient, gross, icp = false) => ({tag: 'Grant', value: {icp, recipient, gross}});
const digest = data => new Uint8Array(createHash('sha256').update(data).digest());
const principalText = bytes => Principal.fromUint8Array(Uint8Array.from(bytes)).toText();
const some = result => {
  assert.ok(result && 'some' in result, 'expected a retained record');
  return result.some;
};

function actors(env) {
  const {call, buyers, outsider, sender} = env;
  const identities = [...buyers, outsider, sender, anonymous];
  assert.equal(new Set(identities.map(p => p.toText())).size, identities.length);
  // Keep the business assertions in ledger units. The initial result of an
  // effectful endpoint is a workflow ID. Check that very execution's receipt.
  async function completion(role, query, id, final) {
    for (let round = 0; round < 500; round++) {
      const row = some(await call(role, anonymous, query, id));
      assert.equal(row.id, id);
      if (row.status !== 'Pending') {
        assert.equal(row.status, final, query + ' #' + id + ' reached ' + row.status);
        return row;
      }
      await env.pic.tick(2);
    }
    assert.fail(query + ' #' + id + ' did not finish in 1,000 rounds');
  }
  async function paid(role, id) {
    const row = await completion(role, 'payment_status', id, 'Confirmed');
    const receipt = some(await call(role, anonymous, 'payment', row.operation_id));
    assert.deepEqual(receipt.block, row.block);
    return some(receipt.block);
  }
  async function swap(user, method, ...args) {
    const id = await call('swap', user, method, ...args);
    if (method === 'settle_buyer') {
      const receipt = await completion('swap', 'settlement_status', id, 'Settled');
      assert.equal(principalText(receipt.owner), args[0].toText());
      return receipt.neuron;
    }
    if (method === 'refund') {
      await paid('swap', id);
      return (await call('swap', user, 'buyer', user)).last_refund;
    }
    if (method === 'launch' && id !== null) {
      await paid('swap', some(id));
      assert.equal(await call('swap', user, 'launch'), null);
      return null;
    }
    return id;
  }
  async function gov(user, method, ...args) {
    const id = await call('governance', user, method, ...args);
    if (method === 'execute_grant' || method === 'refund_unstaked') {
      return paid('governance', id);
    }
    if (method === 'disburse') {
      const block = await paid('governance', id);
      if ((await member(user)).stake === 0n) return block;
      const payout = await call('governance', user, 'disburse');
      assert.notEqual(payout, id, 'fees and net payout need separate receipts');
      return paid('governance', payout);
    }
    if (method === 'execute_upgrade') {
      for (let round = 0; round < 500; round++) {
        const job = some(await root(anonymous, 'upgrade_job', args[0]));
        assert.equal(job.execution, id);
        if (['Done','Rejected','Stale','Expired'].includes(job.status)) {
          return call('governance', user, 'resume_upgrade', args[0]);
        }
        await env.pic.tick(2);
      }
      assert.fail('root upgrade #' + id + ' did not finish');
    }
    return id;
  }
  const root = (user, ...args) => call('root', user, ...args);
  const read = (...args) => gov(anonymous, ...args);
  const proposal = async id => some(await read('proposal', id));
  const member = async owner => some(await read('member', owner));
  async function deposit(owner, amount) {
    const sub = await swap(anonymous, 'deposit_subaccount', owner);
    assert.equal(sub.length, 32);
    await env.transfer(env.config.icp, owner, env.config.swap, sub, amount);
    return sub;
  }
  return {...env, gov, swap, root, read, proposal, member, deposit, completion};
}

// SaleSafe. An accepted owner is repaid automatically even when the raise
// is met but the headcount is too low. A deposit without a confirmation
// does not enter the automatic queue. Both payments go only to the owner.
async function abortedSale(s) {
  const {buyers: [a, b], swap, gov, read, outsider, balance, advance, deposit, config: c} = s;
  await swap(a, 'open_sale');
  const first = await deposit(a, c.min_raise);
  const second = await deposit(b, 2n * UNIT);
  const wallets = await Promise.all([a, b].map(p => balance(c.icp, p)));
  assert.equal(await swap(a, 'confirm_bid'), c.min_raise);
  await assert.rejects(swap(a, 'refund'), /pending sale/i);
  await advance(7n * DAY + 1n);
  await s.pic.tick(12);
  assert.equal((await swap(anonymous, 'sale')).phase, 'Aborted');
  await assert.rejects(swap(b, 'confirm_bid'), /closed|open|ended|due/i);
  assert.equal(await swap(outsider, 'close_sale'), 'Aborted');
  await assert.rejects(swap(outsider, 'launch'), /commit|abort|settle/i);
  await assert.rejects(swap(outsider, 'settle_buyer', a), /commit|abort/i);
  await assert.rejects(swap(outsider, 'refund'), /above fee|empty/i);
  assert.equal(await swap(anonymous, 'refund_execution', b), null);
  assert.equal(await balance(c.icp, c.swap, second), 2n * UNIT);
  const credits = new Set();
  for (const [user, sub, gross, initial] of [[a, first, c.min_raise, wallets[0]],
                                            [b, second, 2n * UNIT, wallets[1]]]) {
    if (user === b) assert.equal(await swap(user, 'refund'), gross - c.icp_fee);
    const execution = some(await swap(anonymous, 'refund_execution', user));
    const done = await s.completion('swap', 'payment_status', execution, 'Confirmed');
    const buyer = await swap(anonymous, 'buyer', user);
    assert.equal(buyer.refund_generation, 1n);
    assert.equal(buyer.refund_pending, 0n);
    assert.equal(buyer.last_refund, gross - c.icp_fee);
    assert.equal(some(buyer.refund_operation), done.operation_id);
    const payment = some(await swap(anonymous, 'payment', done.operation_id));
    assert.equal(payment.id, done.operation_id);
    assert.equal(principalText(payment.ledger), c.icp.toText());
    assert.equal(principalText(payment.sender), c.swap.toText());
    assert.equal(principalText(payment.to), user.toText());
    assert.deepEqual(payment.from, sub);
    assert.equal(payment.sub.length, 0);
    assert.equal(payment.gross, gross);
    assert.equal(payment.fee, c.icp_fee);
    assert.equal(payment.failed, false);
    assert.equal(payment.attempts, 1);
    assert.equal(some(payment.block), some(done.block));
    credits.add(some(done.block));
    assert.equal(await balance(c.icp, user), initial + gross - c.icp_fee);
    assert.equal(await balance(c.icp, c.swap, sub), 0n);
    await assert.rejects(swap(user, 'refund'), /above fee|empty/i);
  }
  assert.equal(credits.size, 2);
  assert.equal(await balance(c.icp, c.governance), 0n);
  assert.equal(await balance(c.token, c.swap), c.pool);
  assert.equal((await read('stats')).live, false);
  assert.equal((await read('stats')).neurons, 0n);
  await assert.rejects(gov(a, 'propose', 'Premature vote', motion), /live|active|launch/i);
}

// Submit both ingress messages before the first tick. Neither order may
// overfill the sale. Read back the accepted bids to identify the winner.
async function compete(ctx, s) {
  const method = ctx.baseline.wire.confirm_bid;
  const submit = sender => s.pic.client.submitCall({
    canisterId: s.config.swap, sender, method: method.methodName,
    payload: method.encodeRequest([]),
  });
  const first = await submit(s.buyers[4]);
  const second = await submit(s.buyers[5]);
  const result = [];
  for (const ticket of [first, second]) {
    const response = await s.pic.client.awaitCall(ticket);
    const reply = method.decodeResponse(new Uint8Array(response.body));
    assert.ok('ok' in reply, reply.err);
    result.push(reply.ok);
  }
  assert.deepEqual([...result].sort(), [3n * UNIT / 2n, 5n * UNIT / 2n]);
  return result;
}

async function successfulSale(ctx, s) {
  const {buyers, config: c, gov, swap, deposit, read, outsider, balance, member} = s;
  const [a] = buyers;
  await assert.rejects(swap(anonymous, 'open_sale'), /anonymous|auth/i);
  await assert.rejects(gov(a, 'activate', 6n, c.cap), /swap/i);
  await assert.rejects(gov(a, 'open_sale'), /wrong role/i);
  await assert.rejects(swap(a, 'claim', YEAR), /wrong role/i);
  await assert.rejects(gov(a, 'register_sale', a, c.pool), /swap/i);
  await swap(outsider, 'open_sale');
  const sale = () => swap(anonymous, 'sale');
  assert.equal((await sale()).phase, 'Open');
  await assert.rejects(swap(a, 'close_sale'), /still accepting bids/i);
  const small = await deposit(outsider, c.min_bid - 1n);
  await assert.rejects(swap(outsider, 'confirm_bid'), /minimum/i);
  assert.equal((await sale()).raised, 0n);

  const accepted = [];
  for (const user of buyers.slice(0, 4)) {
    await deposit(user, 2n * UNIT);
    accepted.push(await swap(user, 'confirm_bid'));
    assert.equal(await swap(user, 'confirm_bid'), 2n * UNIT);
  }
  for (const user of buyers.slice(4)) await deposit(user, 5n * UNIT / 2n);
  accepted.push(...await compete(ctx, s));
  assert.equal((await sale()).raised, c.cap);
  assert.equal((await sale()).buyers, 6n);
  assert.equal(await swap(outsider, 'close_sale'), 'Committed');
  await assert.rejects(swap(a, 'launch'), /settle|sweep|buyer|complete/i);

  for (const [index, owner] of buyers.entries()) {
    const expected = c.pool * accepted[index] / c.cap - c.token_fee;
    const sub = await read('staking_account', owner);
    const id = await swap(outsider, 'settle_buyer', owner);
    assert.equal(id, BigInt(index + 1));
    assert.equal(await swap(a, 'settle_buyer', owner), id);
    const buyer = await swap(anonymous, 'buyer', owner);
    assert.equal(buyer.accepted, accepted[index]);
    assert.equal(buyer.neuron, id);
    assert.equal(buyer.swept, true);
    assert.equal(buyer.stake, expected);
    assert.equal(await balance(c.token, c.governance, sub), expected);
    const neuron = await member(owner);
    assert.equal(neuron.stake, expected);
    assert.equal(neuron.id, id);
    assert.equal(principalText(neuron.owner), owner.toText());
    assert.equal(neuron.delay, YEAR);
    assert.equal((await read('stats')).live, false);
    await assert.rejects(gov(owner, 'claim', YEAR), /live|active|launch/i);
    if (index >= 4 && accepted[index] < 5n * UNIT / 2n) {
      const start = await balance(c.icp, owner);
      assert.equal(await swap(owner, 'refund'), UNIT - c.icp_fee);
      assert.equal(await balance(c.icp, owner), start + UNIT - c.icp_fee);
    }
  }
  const proceeds = c.cap - 6n * c.icp_fee;
  assert.equal(await balance(c.icp, c.governance), proceeds);
  assert.equal(await balance(c.token, c.governance), c.reserve);
  assert.equal((await sale()).settled, 6n);
  const rows = [...await swap(a, 'buyers_page', 0n, 3), ...await swap(a, 'buyers_page', 3n, 3)];
  assert.equal(new Set(rows.map(row => principalText(row.owner))).size, 6);
  assert.equal(rows.reduce((sum, row) => sum + row.accepted, 0n), c.cap);

  // TransferSafe. Authenticate the exact ledger block for both legs of a
  // settlement, including the staking and escrow subaccounts.
  const first = rows[0];
  const funding = some(await swap(a, 'payment', some(first.funding_operation)));
  const sweep = some(await swap(a, 'payment', some(first.sweep_operation)));
  assert.equal(funding.gross, first.stake + c.token_fee);
  assert.equal(sweep.gross, first.accepted);
  assert.deepEqual(funding.sub, await read('staking_account', a));
  assert.deepEqual(sweep.from, await swap(a, 'deposit_subaccount', a));
  for (const payment of [funding, sweep]) {
    const block = some(payment.block);
    assert.equal(await swap(a, 'reconcile_payment', payment.id, block), block);
    assert.equal(payment.attempts, 1);
    assert.equal(principalText(payment.to), c.governance.toText());
  }
  assert.equal(await balance(c.icp, c.governance), proceeds);
  await swap(outsider, 'launch');
  await swap(a, 'launch');
  assert.equal((await sale()).phase, 'Live');
  const stats = await read('stats');
  assert.equal(stats.live, true);
  assert.equal(stats.icp_treasury, proceeds);
  assert.equal(stats.neurons, 6n);
  assert.equal(stats.fee, UNIT);
  assert.equal(await swap(outsider, 'refund'), c.min_bid - 1n - c.icp_fee);
  assert.equal(await balance(c.icp, c.swap, small), 0n);
  assert.deepEqual((await read('neurons', 0n, 3)).map(n => n.id), [1n, 2n, 3n]);
  assert.deepEqual((await read('neurons', 3n, 3)).map(n => n.id), [4n, 5n, 6n]);
}

async function publish(s, id) {
  let p = await s.proposal(id);
  if (p.status === 'Building') {
    assert.equal(await s.gov(s.outsider, 'continue_roll', id, p.cursor), p.high);
    p = await s.proposal(id);
  }
  assert.equal(p.status, 'Open');
  assert.equal(p.high, 6n);
  assert.equal(p.cursor, p.high);
  return p;
}

// RollSafe, BallotSafe and StakeSafe. Change both a vote weight and a
// following edge during construction. Neither edit belongs to this roll.
async function contestedMotion(ctx, s) {
  const {gov, read, member, proposal, buyers: [a, b, d, e], outsider, advance} = s;
  const title = 'x'.repeat(256);
  const original = await read('stats');
  await assert.rejects(gov(a, 'propose', title + 'x', motion), /title/i);
  await assert.rejects(gov(anonymous, 'propose', title, motion), /anonymous|auth/i);
  const wire = ctx.baseline.wire.propose;
  const truncated = wire.encodeRequest([title, motion]).slice(0, -1);
  await assert.rejects(s.pic.updateCall({
    canisterId: s.config.governance, sender: a, method: wire.methodName, arg: truncated,
  }), /invalid or excessive evolving Wire arguments/);
  await assert.rejects(s.pic.updateCall({
    canisterId: s.config.governance, sender: a, method: wire.methodName, arg: new Uint8Array(2049),
  }), /raw request exceeds endpoint byte allowance/);
  assert.deepEqual(await read('stats'), original);

  await gov(d, 'follow', 2n);
  const originals = await read('neurons', 0n, 6);
  const id = await gov(a, 'propose', title, motion);
  const initial = await proposal(id);
  assert.equal(initial.title, title);
  assert.equal(initial.status, 'Building');
  assert.equal((await member(a)).held, UNIT);
  await assert.rejects(gov(b, 'continue_roll', id, 1n), /cursor/i);
  await gov(d, 'follow', 0n);
  await gov(e, 'extend_delay', 2n * YEAR);
  const open = await publish(s, id);
  const ballots = () => read('ballots', id, 0n, 6);
  const snapshot = await ballots();
  assert.equal(snapshot.length, 6);
  assert.equal(snapshot[0].vote, 1);
  assert.equal(snapshot[2].follow, 2n);
  for (const [i, n] of originals.entries()) {
    const base = n.stake + n.stake * n.delay / (8n * YEAR);
    assert.equal(snapshot[i].power, base + base * (open.created - n.since) / (16n * YEAR));
  }
  assert.ok(snapshot[3].power < await read('voting_power', 4n));
  assert.equal(snapshot.reduce((sum, row) => sum + row.power, 0n), open.total);
  assert.equal(open.yes, snapshot[0].power);
  assert.equal(open.deadline - open.opened, 4n * DAY);
  await assert.rejects(gov(a, 'vote', id, false), /already voted/i);
  await assert.rejects(gov(outsider, 'vote', id, true), /eligible|neuron/i);
  await advance(4n * DAY - 3600n);
  await gov(b, 'vote', id, false);
  const extended = await proposal(id);
  assert.ok(extended.deadline > open.deadline);
  assert.ok(extended.deadline <= open.opened + 6n * DAY);
  assert.equal(extended.no, snapshot[1].power + snapshot[2].power);
  assert.equal((await ballots())[2].copied, true);
  await assert.rejects(gov(d, 'vote', id, true), /already voted/i);
  await advance(2n * DAY + 3601n);
  await assert.rejects(gov(e, 'vote', id, true), /not open|deadline/i);
  await gov(outsider, 'finalize', id);
  assert.equal((await proposal(id)).status, 'Rejected');
  assert.equal((await member(a)).held, 0n);
  assert.equal((await member(a)).fees, UNIT);
  assert.equal((await read('stats')).open, 0n);

  // A motion with irrevocable majority closes early, unlike critical votes.
  const majority = await gov(b, 'propose', 'Publish the minutes', motion);
  await publish(s, majority);
  for (const owner of [a, d, e]) {
    if ((await proposal(majority)).status === 'Open') await gov(owner, 'vote', majority, true);
  }
  const done = await proposal(majority);
  assert.equal(done.status, 'Adopted');
  assert.ok(done.yes * 2n > done.total && done.decided < done.deadline);
  assert.equal((await member(b)).held, 0n);
}

async function critical(s, proposer, title, action, supporters) {
  const id = await s.gov(proposer, 'propose', title, action);
  const open = await publish(s, id);
  assert.equal(open.deadline - open.opened, 5n * DAY);
  assert.equal(open.supporters, 1n);
  for (const owner of supporters) {
    if (owner !== proposer) await s.gov(owner, 'vote', id, true);
  }
  assert.equal((await s.proposal(id)).status, 'Open');
  return id;
}

async function decide(s, ids) {
  await s.advance(5n * DAY + 1n);
  for (const id of ids) {
    await s.gov(s.outsider, 'finalize', id);
    assert.equal((await s.proposal(id)).status, 'Adopted');
  }
}

// PolicySafe and SafeGrants. All proposals use the same policy revision
// and treasury. Check the execution-time budget after the first two pay.
async function policyAndGrants(s) {
  const {buyers, outsider, config: c, gov, read, member, balance, advance, proposal} = s;
  const [a, b, d, e, f, g] = buyers;
  const tranche = c.reserve / 20n;
  await assert.rejects(gov(a, 'propose', 'Oversized grant', grant(outsider, tranche + 1n)), /limit|cap|amount|5%/i);
  await assert.rejects(gov(a, 'propose', 'No fee', feeChange(0n)), /fee/i);
  await gov(g, 'follow', 1n);
  const votes = [a, b, d];
  const fee1 = await critical(s, a, 'Change proposal cost', feeChange(2n * UNIT), votes);
  const fee2 = await critical(s, b, 'Conflicting cost', feeChange(3n * UNIT), votes);
  assert.equal((await read('ballots', fee1, 5n, 1))[0].vote, 0);
  const grants = [];
  for (const user of [d, e]) {
    grants.push(await critical(s, user, 'Treasury grant', grant(outsider, tranche), votes));
  }
  await gov(g, 'follow', 0n);
  const alone = await critical(s, g, 'Only one principal', feeChange(4n * UNIT), []);
  await assert.rejects(gov(outsider, 'finalize', fee1), /deadline|open|early/i);
  await decide(s, [fee1, fee2, ...grants]);
  await gov(outsider, 'finalize', alone);
  assert.equal((await proposal(alone)).status, 'Rejected');
  assert.equal((await member(a)).held, 0n);
  assert.equal((await member(a)).fees, UNIT);
  await assert.rejects(gov(outsider, 'execute_fee', fee1), /timelock|delay/i);
  await assert.rejects(gov(outsider, 'execute_grant', grants[0]), /timelock|delay/i);
  await advance(DAY + 1n);
  await gov(outsider, 'execute_fee', fee1);
  await assert.rejects(gov(a, 'execute_fee', fee2), /stale/i);
  assert.equal((await read('stats')).fee, 2n * UNIT);
  assert.equal((await read('stats')).revision, 1n);
  assert.equal((await proposal(fee1)).status, 'Executed');
  assert.equal((await proposal(fee2)).fee, UNIT);

  const initial = await balance(c.token, outsider);
  for (const id of grants.slice(0, 2)) {
    const block = await gov(outsider, 'execute_grant', id);
    assert.equal(await gov(b, 'execute_grant', id), block);
    const result = some(await read('grant', id));
    assert.equal(result.status, 'Confirmed');
    assert.equal(some(result.block), block);
    assert.equal(result.gross, tranche);
    assert.equal(principalText(result.recipient), outsider.toText());
    const operationId = some(result.operation_id);
    const payment = some(await read('payment', operationId));
    assert.equal(some(payment.block), block);
    assert.equal(payment.gross, tranche);
    assert.equal(payment.fee, c.token_fee);
    assert.equal(principalText(payment.to), outsider.toText());
    await assert.rejects(gov(a, 'reconcile_payment', operationId, block + 1n), /receipt|match|block|history/i);
    assert.equal(await gov(a, 'reconcile_payment', operationId, block), block);
  }
  // Both attempts are now accounted for. A later vote may be filed but
  // cannot spend until the actual seven-day ledger charges roll off.
  grants.push(await critical(s, f, 'Later grant', grant(outsider, tranche), votes));
  await decide(s, [grants[2]]);
  await advance(DAY + 1n);
  await assert.rejects(gov(a, 'execute_grant', grants[2]), /rolling|cap/i);
  assert.equal(await read('grant', grants[2]), null);
  const budget = await read('budget', false);
  assert.equal(budget.spent, 2n * tranche);
  assert.equal(budget.reserved, 0n);
  assert.equal(await balance(c.token, c.governance), c.reserve - 2n * tranche);
  assert.equal(await balance(c.token, outsider), initial + 2n * (tranche - c.token_fee));
  return grants[2];
}

// UpgradeSafe. Test a genuine management rejection and prove the app resumes
// with its previous state, then exercise a compatible KEEP and stale proposal.
async function upgradesAndIcpGrant(s) {
  const {buyers: [a, b, d, e], gov, root, read, app, handover, candidate, wasm, advance,
    outsider, config: c, pic, sender, balance} = s;
  const {query} = await fixture();
  const target = method => query(pic, app, sender, method);
  assert.equal(await target('count'), 7);
  await handover();

  const args = new Uint8Array();
  const plan = (image, payload = args) => ({
    tag: 'Upgrade',
    value: {app, old_hash: digest(wasm), new_hash: digest(image), args_hash: digest(payload)},
  });
  const voters = [a, b, d];
  // Exercise the entire admitted ingress and governance-to-root envelope.
  // An invalid section at byte 8 gives a deterministic management rejection.
  const malformed = new Uint8Array(1_800_000);
  malformed.set([0, 97, 115, 109, 1, 0, 0, 0, 0xff]);
  const fullArgs = new Uint8Array(65_536).fill(42);
  const staleImage = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const invalid = plan(candidate);
  invalid.value.app = c.token;
  await assert.rejects(gov(a, 'propose', 'Ledger upgrade', invalid), /unregistered/i);
  const rejected = await critical(s, a, 'Invalid module', plan(malformed, fullArgs), voters);
  const valid = await critical(s, b, 'Install new release', plan(candidate), voters);
  const stale = await critical(s, d, 'Different upgrade of same predecessor', plan(staleImage), voters);
  const icpDebit = UNIT / 10n;
  const payout = await critical(s, e, 'ICP grant', grant(outsider, icpDebit, true), voters);
  await decide(s, [rejected, valid, stale, payout]);
  const run = (id, bytes, payload = args) => gov(outsider, 'execute_upgrade', id, bytes, payload);
  const job = async id => some(await root(anonymous, 'upgrade_job', id));
  await assert.rejects(run(valid, candidate), /timelock/i);
  await advance(DAY + 1n);
  await assert.rejects(root(a, 'install_approved', valid, plan(candidate).value,
    (await s.proposal(valid)).decided, candidate, args), /only governance/i);
  await assert.rejects(run(valid, staleImage), /hash mismatch/i);
  await assert.rejects(run(valid, candidate, Uint8Array.of(1)), /hash mismatch/i);
  assert.equal(await root(anonymous, 'upgrade_job', valid), null);
  await assert.rejects(run(rejected, malformed, fullArgs), /upgrade rejected/i);
  assert.equal((await job(rejected)).status, 'Rejected');
  assert.equal(await target('dispatch_paused'), false);
  assert.equal(await target('count'), 7);
  await run(valid, candidate);
  assert.equal((await job(valid)).status, 'Done');
  assert.equal((await s.proposal(valid)).status, 'Executed');
  assert.equal(await target('dispatch_paused'), false);
  assert.equal(await target('release_marker'), 2);
  assert.equal(await target('count'), 7);
  await assert.rejects(run(valid, candidate), /already executed/i);
  await assert.rejects(run(stale, staleImage), /predecessor/i);
  assert.equal((await job(stale)).status, 'Stale');
  assert.equal(await target('release_marker'), 2);

  const prior = await balance(c.icp, outsider);
  const block = await gov(outsider, 'execute_grant', payout);
  const paymentId = some(some(await read('grant', payout)).operation_id);
  assert.equal(await gov(outsider, 'reconcile_payment', paymentId, block), block);
  assert.equal(await balance(c.icp, outsider), prior + icpDebit - c.icp_fee);
  assert.equal((await read('budget', true)).spent, icpDebit);
}

// CustodySafe. Two independent owners release stake. An unsolicited deposit
// cannot enlarge the existing neuron or pay a rejected proposal's fee.
async function withdraw(s, expiredGrant) {
  const {buyers: [a], outsider, gov, read, member, config: c, transfer, balance, advance} = s;
  const sub = await read('staking_account', outsider);
  const initial = await balance(c.token, outsider);
  const amount = 17n * UNIT;
  await assert.rejects(gov(outsider, 'claim', YEAR), /stake out of range/i);
  await transfer(c.token, outsider, c.governance, sub, amount);
  assert.equal(await gov(outsider, 'claim', YEAR), 7n);
  await transfer(c.token, outsider, c.governance, sub, UNIT);
  await assert.rejects(gov(outsider, 'claim', YEAR), /in progress/i);
  assert.equal((await member(outsider)).stake, amount);
  await gov(outsider, 'start_dissolving');
  assert.equal((await member(outsider)).since, 0n);
  await advance(2n * DAY);
  assert.equal((await read('budget', false)).spent, 0n);
  await assert.rejects(gov(outsider, 'execute_grant', expiredGrant), /expired/i);
  await gov(outsider, 'stop_dissolving');
  const relocked = await member(outsider);
  assert.equal(relocked.unlock, 0n);
  assert.ok(relocked.delay <= YEAR - 2n * DAY && relocked.delay > YEAR - 3n * DAY);
  assert.ok(relocked.since > 0n);

  const charged = await member(a);
  assert.equal(charged.fees, UNIT);
  const beforeFee = await balance(c.token, c.governance);
  const beforeOwner = await balance(c.token, a);
  for (const user of [a, outsider]) {
    await gov(user, 'start_dissolving');
    await assert.rejects(gov(user, 'disburse'), /locked/i);
  }
  await advance(YEAR + DAY);
  assert.equal(await read('voting_power', charged.id), 0n);
  // Stop the actual local CIV ledger during fee collection. The payment
  // must remain held through the outage, with its owner and operation fixed.
  const token = {canisterId:c.token, sender:s.sender};
  await s.pic.stopCanister(token);
  const paid = (id, status) => s.completion('governance', 'payment_status', id, status);
  const first = await s.call('governance', a, 'disburse');
  const held = await paid(first, 'Blocked');
  assert.equal(held.stage, 'Transfer');
  assert.equal(held.block, null);
  assert.equal((await member(a)).withdrawing, true);
  assert.equal(await s.call('governance', a, 'disburse'), first);
  await assert.rejects(gov(a, 'resume_payment', first), /delay|awaiting/i);
  await s.pic.startCanister(token);
  await advance(301n);
  await gov(outsider, 'resume_payment', first);
  const recovered = await paid(first, 'Confirmed');
  assert.equal(recovered.operation_id, held.operation_id);
  assert.equal(some(await read('payment', held.operation_id)).attempts, 2);
  assert.equal((await member(a)).fees, 0n);
  for (const user of [a, outsider]) {
    const block = await gov(user, 'disburse');
    assert.equal(await gov(user, 'disburse'), block);
    const n = await member(user);
    assert.equal(n.stake, 0n);
    assert.equal(n.fees, 0n);
    assert.equal(n.withdrawing, false);
  }
  assert.equal(await balance(c.token, a), beforeOwner + charged.stake - charged.fees - c.token_fee);
  assert.equal(await balance(c.token, c.governance), beforeFee + charged.fees - c.token_fee);
  assert.equal(await balance(c.token, c.governance, sub), UNIT);
  await gov(outsider, 'refund_unstaked');
  assert.equal(await balance(c.token, c.governance, sub), 0n);
  // Two deposits and two withdrawals, each charged once.
  assert.equal(await balance(c.token, outsider), initial - 4n * c.token_fee);
}

export async function scenarios(ctx) {
  const terms = {
    count: 6, min_buyers: 3n, min_raise: 3n * UNIT, cap: 12n * UNIT,
    max_bid: 3n * UNIT, min_bid: UNIT / 5n,
  };
  const s = actors(await setup(ctx, terms));
  await successfulSale(ctx, s);
  await contestedMotion(ctx, s);
  const expiredGrant = await policyAndGrants(s);
  await upgradesAndIcpGrant(s);
  await withdraw(s, expiredGrant);
  await checkClosedHistories(s, ctx.baseline, [
    ['governance',1], ['swap',2], ['governance',3], ['swap',3], ['governance',4], ['root',5],
  ]);
  const aborted = actors(await setup(ctx, terms));
  await abortedSale(aborted);
  await checkClosedHistories(aborted, ctx.baseline, [['swap',2], ['swap',3]]);
  return {neurons: 7, proposals: Number((await s.read('stats')).proposals), sale: 'Live', aborted: true};
}
