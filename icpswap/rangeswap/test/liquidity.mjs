// Installed J9–J14. The fixed integer expectations use tools/check_vectors.py
// with the seed [-60, 60), L = 1,000,000 and the additional ranges below.
// The two test ledgers charge 2 and 3 atoms, including on an LP refund.
import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, named, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const MINT = 1, INCREASE = 2, CLAIM = 3, REDUCE = 4, APPROVE = 5, TRANSFER = 6, PLACE = 7, CANCEL = 8;
const RESTING = 1, SELECTED = 2, FILLED = 3, CANCELED = 4, EXECUTING = 5, DISABLED = 7;
const ABSENT = 0, UNKNOWN = 3, PAID = 4, DUST = 6;
const DIRECT = 0, DEPOSIT_FROM = 4, WITHDRAW = 5;
const OK = 0, CONFLICT = 2, INSUFFICIENT = 5;
const nobody = Principal.anonymous().toUint8Array();
const bytes = principal => principal.toUint8Array();
const integer = limbs => limbs.reduceRight((n, word) => (n << 64n) + word, 0n);
const pair = (row, field) => [row[field + '0'], row[field + '1']];
const all = (desk, after = 0n) => desk('positions', nobody, after, 32);

function command(f, id, op, fields = {}) {
  return {
    id: BigInt(id), op, position: op === MINT ? 0n : 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, liquidity: [], minimum0: 0n, minimum1: 0n,
    other: nobody, limit: 0, order: 0n, fee0: 2n, fee1: 3n,
    expires: f.expires, subaccount: [], ...fields,
  };
}

// Each deposit funds precisely one approval and one pull. Any unexplained
// debit, allowance or wallet credit is visible separately for that asset.
async function deposit(f, user, id, asset, amount) {
  const token = [f.token0, f.token1][asset], desk = f.as(user);
  const before = await token.balance(user);
  await token.mint(user, amount + 2n * token.fee);
  await token.approve(user, amount + token.fee);
  const request = intent(id, DEPOSIT_FROM, amount, {expires: f.expires, zero_for_one: asset === 0});
  assert.equal(await desk('submit', request), OK);
  const op = await waitFor(f.pic, desk, request.id);
  assert.equal(op.funding.state, PAID);
  assert.equal(await token.balance(user), before);
  assert.equal((await token.allowance(user)).allowance, 0n);
}

async function trade(f, id, left, amount, output, fee, tick) {
  const desk = f.as(bob);
  const q = await desk('quote', left, amount);
  assert.deepEqual([q.used, q.gross, q.fee, q.tick], [amount, output, fee, tick]);
  const request = intent(id, DIRECT, amount, {expires: f.expires, zero_for_one: left, minimum: output});
  assert.equal(await desk('submit', request), OK);
  const op = await waitFor(f.pic, desk, request.id);
  assert.deepEqual([op.used, op.gross, op.fee, op.tick], [amount, output, fee, tick]);
  assert.equal((await desk('metadata')).tick, tick);
}

async function refusal(f, owner, cmd) {
  const desk = f.as(owner);
  const read = async () => [
    await desk('metadata'), await desk('balances'), await all(desk),
    await desk('position', cmd.position || 1n),
  ];
  const before = await read();
  assert.notEqual(await desk('liquidity', cmd), OK, inspect(cmd));
  assert.deepEqual(await read(), before, 'a refusal changed the market, history, account or position');
}

async function receipts(f, desk, id, expected) {
  const row = await waitFor(f.pic, desk, id);
  const receipt = await desk('liquidity_receipt', BigInt(id));
  assert.deepEqual(pair(receipt, 'paid'), expected);
  const legs = [row.output, row.refund];
  for (const [asset, gross] of expected.entries()) {
    const leg = legs[asset], fee = [2n, 3n][asset];
    assert.equal(leg.gross, gross);
    assert.equal(leg.state, gross === 0n ? ABSENT : gross <= fee ? DUST : PAID);
    if (gross > fee) {
      assert.equal(leg.fee, fee);
      assert.equal(typeof leg.block.some, 'bigint');
    } else assert.equal(leg.block, null);
  }
  return receipt;
}

async function apply(f, cmd, payouts = [0n, 0n], owner = alice) {
  const desk = f.as(owner);
  assert.equal(await desk('liquidity', cmd), OK, inspect(cmd));
  return receipts(f, desk, cmd.id, payouts);
}

// At rest the two physical vaults must separately back all pool and user
// amounts. The wallet checks below also bind the recipient of each debit.
async function audit(f, expectedVault, wallets) {
  const expected = pair(await f.desk('metadata'), 'inventory');
  for (const [owner, wallet] of wallets) {
    const balances = await f.as(owner)('balances');
    assert.deepEqual(pair(balances, 'reserved'), [0n, 0n]);
    expected[0] += balances.available0;
    expected[1] += balances.available1;
    assert.deepEqual([await f.token0.balance(owner), await f.token1.balance(owner)], wallet);
  }
  const vault = [await f.token0.balance(f.canisterId), await f.token1.balance(f.canisterId)];
  assert.deepEqual(vault, expectedVault);
  assert.deepEqual(vault, expected);
}

async function boundaries(desk, expected, active) {
  const ticks = await desk('ticks', -887273, 32);
  const rows = ticks.map(t => [t.id, integer(t.gross), integer(t.net) * (t.negative ? -1n : 1n)]);
  assert.deepEqual(rows, expected);
  const {tick} = await desk('metadata');
  const prefix = rows.filter(([id]) => id <= tick);
  assert.equal(rows.reduce((n, [, , net]) => n + net, 0n), 0n);
  assert.equal(prefix.reduce((n, [, , net]) => n + net, 0n), active);
  assert.equal(integer((await desk('pool_terms')).active), active);
}

// J9 and J11. Save a payout at mint time, lose its reply, and collect
// exactly once. Two half burns each round down independently.
async function mintAndBurn(f) {
  const {desk, token1, expires} = f;
  await deposit(f, alice, 1, 0, 3000n);
  await deposit(f, alice, 2, 1, 4000n);
  const mint = command(f, 3, MINT, {
    lower: -60, upper: 60, desired0: 3000n, desired1: 4000n, liquidity: [1001550n],
  });
  for (const change of [{lower: -61}, {upper: -60}, {liquidity: [1001551n]}, {desired1: 4001n},
    {fee1: 2n}, {expires: 1n}, {liquidity: [0n, 0n, 1n]}]) {
    await refusal(f, alice, {...mint, ...change});
  }
  await token1.fault(2);
  assert.equal(await desk('liquidity', mint), OK);
  const pending = await waitFor(f.pic, desk, 3n, op => op.refund.state === UNKNOWN);
  assert.equal(pending.settled, false);
  assert.equal(pending.refund.gross, 1000n);
  assert.equal(await token1.balance(alice), 997n);
  assert.deepEqual(pair(await desk('balances'), 'reserved'), [0n, 1000n]);
  assert.deepEqual(pair(await desk('balances'), 'available'), [0n, 0n]);
  assert.equal(await desk('submit', intent(4, WITHDRAW, 1000, {expires, zero_for_one: false})), INSUFFICIENT);
  assert.equal(await desk('liquidity', mint), OK);
  assert.equal(await desk('liquidity', {...mint, desired1: 3900n}), CONFLICT);
  assert.equal(await f.as(bob)('reconcile', 3n, 2), false);
  assert.equal(await desk('reconcile', 3n, 2), true);
  assert.equal((await receipts(f, desk, 3n, [0n, 1000n])).position, 1n);
  assert.equal(await desk('reconcile', 3n, 2), false);
  const position = await desk('position', 1n);
  assert.equal(integer(position.liquidity), 1001550n);
  assert.deepEqual(pair(position, 'principal'), [2999n, 2999n]);
  assert.deepEqual(await all(desk), [1n]);
  const half = command(f, 4, REDUCE, {liquidity: [500775n], minimum0: 1499n, minimum1: 1499n});
  await refusal(f, bob, half);
  await refusal(f, alice, {...half, minimum1: 1500n});
  await apply(f, half, [1499n, 1499n]);
  assert.equal(integer((await desk('position', 1n)).liquidity), 500775n);
  await apply(f, {...half, id: 5n}, [1499n, 1499n]);
  assert.equal((await desk('position', 1n)).id, 0n);
  assert.deepEqual(await all(desk), []);
  await apply(f, half, [1499n, 1499n]);
  await refusal(f, alice, {...half, id: 6n});
  await audit(f, [2998n, 2998n], [[alice, [2994n, 3989n]]]);
  assert.deepEqual([(await f.token0.history()).log_length, (await token1.history()).log_length], [4n, 5n]);
}

// J9, J10 and J12. The owner increases the position and keeps three atoms
// of dust. Delegation transfers the accrued income along with the position.
async function incomeAndTransfer(f) {
  const {desk, as} = f;
  const delegate = named('lp-delegate'), carol = named('lp-beneficiary');
  assert.equal(new Set([alice, bob, delegate, carol].map(p => p.toText())).size, 4);
  await deposit(f, alice, 1, 0, 3000n);
  await deposit(f, alice, 2, 1, 3003n);
  await apply(f, command(f, 3, MINT, {lower: -60, upper: 60, desired0: 1500n, desired1: 1500n}));
  const add = command(f, 4, INCREASE, {desired0: 1500n, desired1: 1503n, liquidity: [500775n]});
  await refusal(f, alice, {...add, desired1: 0n});
  await apply(f, add, [0n, 3n]);
  assert.equal(integer((await desk('position', 1n)).liquidity), 1001550n);
  await deposit(f, bob, 1, 0, 7000n);
  await trade(f, 2, true, 6033n, 5995n, 19n, -61);
  const earned = await desk('position', 1n);
  assert.deepEqual(pair(earned, 'principal'), [6009n, 0n]);
  assert.deepEqual(pair(earned, 'income'), [8n, 0n]);
  const grant = command(f, 5, APPROVE, {other: bytes(delegate)});
  await apply(f, grant);
  const old = (await desk('position', 1n)).approval_version;
  await refusal(f, delegate, command(f, 1, CLAIM));
  const move = command(f, 1, TRANSFER, {other: bytes(carol), order: old});
  await apply(f, command(f, 6, APPROVE));
  await refusal(f, delegate, move);
  await apply(f, {...grant, id: 7n});
  await refusal(f, delegate, move);
  const order = (await desk('position', 1n)).approval_version;
  assert.ok(order > old);
  assert.equal(await f.admin('set_access', bytes(carol), 1), true);
  await refusal(f, delegate, {...move, order});
  assert.equal(await f.admin('set_access', bytes(carol), 0), true);
  await apply(f, {...move, order}, [0n, 0n], delegate);
  const transferred = await desk('position', 1n);
  assert.deepEqual(transferred.owner, bytes(carol));
  assert.deepEqual(transferred.approved, nobody);
  assert.deepEqual(pair(transferred, 'income'), [8n, 0n]);
  assert.deepEqual(await desk('positions', bytes(alice), 0n, 32), []);
  assert.deepEqual(await desk('positions', bytes(carol), 0n, 32), [1n]);
  assert.deepEqual(pair(await desk('balances'), 'available'), [0n, 3n]);
  await refusal(f, delegate, {...move, id: 2n, order, other: bytes(bob)});
  await refusal(f, alice, command(f, 8, CLAIM));
  const subaccount = Array(32).fill(37);
  const claim = command(f, 1, CLAIM, {minimum0: 8n, subaccount});
  await refusal(f, carol, {...claim, subaccount: subaccount.slice(1)});
  await apply(f, claim, [8n, 0n], carol);
  assert.equal(await f.token0.balance(carol, Uint8Array.from(subaccount)), 6n);
  assert.equal((await desk('pool_terms')).protocol0, 1n);
  assert.deepEqual(pair(await desk('position', 1n), 'income'), [0n, 0n]);
  await apply(f, command(f, 2, CLAIM), [0n, 0n], carol);
  await apply(f, command(f, 3, REDUCE, {liquidity: [1001550n]}), [6009n, 0n], carol);
  assert.equal(await f.token0.balance(carol, Uint8Array.from(subaccount)), 6n);
  assert.equal((await desk('pool_terms')).protocol0, 1n);
  // The protocol cut is credited once to the configured receiver. The
  // same atom cannot be claimed by the LP or discharged a second time.
  const receiver = named('lp-protocol');
  assert.equal(await f.admin('set_fee_receiver', bytes(receiver)), true);
  assert.equal(await f.admin('collect_protocol'), true);
  assert.equal((await desk('pool_terms')).protocol0, 0n);
  assert.equal(await f.admin('collect_protocol'), false);
  assert.deepEqual(pair(await as(receiver)('balances'), 'available'), [1n, 0n]);
  await audit(f, [6979n, 5999n], [
    [alice, [0n, 0n]], [bob, [0n, 0n]], [carol, [6007n, 0n]], [receiver, [0n, 0n]],
  ]);
}

// Two adjacent ranges have equal liquidity. Tick 60 still has two owners
// even though the signed net there is zero. Crossing it must flip growth.
async function sharedTick(f) {
  const {desk} = f;
  await deposit(f, alice, 1, 0, 6000n);
  await apply(f, command(f, 2, MINT, {lower: 60, upper: 180, desired0: 6000n}));
  assert.equal(integer((await desk('position', 1n)).liquidity), 1006066n);
  await apply(f, command(f, 3, REDUCE, {liquidity: [6066n]}), [36n, 0n]);
  const m = 1000000n;
  const joined = [[-60, m, m], [60, 2n * m, 0n], [180, m, -m]];
  await boundaries(desk, joined, m);
  await deposit(f, bob, 1, 1, 3015n);
  await trade(f, 2, false, 3015n, 2995n, 10n, 60);
  await boundaries(desk, joined, m);
  assert.deepEqual(pair(await desk('position', 1n), 'income'), [0n, 0n]);
  await apply(f, command(f, 4, REDUCE, {liquidity: [m]}), [5963n, 0n]);
  await boundaries(desk, [[-60, m, m], [60, m, -m]], 0n);
  await audit(f, [2997n, 6011n], [[alice, [5995n, 0n]], [bob, [0n, 0n]]]);
}

// J12. A full Wire page ends on a position that is then closed. Its slot
// can be reused, but the ID and the exclusive cursor must remain stable.
async function positionPage(f) {
  const {desk} = f;
  await deposit(f, alice, 1, 0, 102000n);
  await deposit(f, alice, 2, 1, 102000n);
  const mint = {lower: -60, upper: 60, desired0: 3000n, desired1: 3000n};
  for (let i = 1; i <= 33; ++i) {
    const request = command(f, i + 2, MINT, mint);
    assert.equal(await desk('liquidity', request), OK);
    assert.equal((await desk('liquidity_receipt', request.id)).position, BigInt(i));
  }
  const page = await all(desk);
  assert.deepEqual(page, Array.from({length: 32}, (_, i) => BigInt(i + 1)));
  const last = page.at(-1);
  await apply(f, command(f, 36, REDUCE, {position: last, liquidity: [1001550n]}), [2999n, 2999n]);
  assert.deepEqual(await all(desk, last), [33n]);
  assert.equal((await apply(f, command(f, 37, MINT, mint))).position, 34n);
  assert.deepEqual(await all(desk, last), [33n, 34n]);
  assert.deepEqual(await desk('positions', bytes(bob), 0n, 32), []);
  const l = 1000000n + 33n * 1001550n;
  await boundaries(desk, [[-60, l, l], [60, l, -l]], l);
  await audit(f, [101997n, 101997n], [[alice, [2997n, 2996n]]]);
}

async function place(f, upper) {
  await deposit(f, alice, 1, upper ? 0 : 1, 3000n);
  const range = upper ? {lower: 60, upper: 180, desired0: 3000n}
    : {lower: -180, upper: -60, desired1: 3000n};
  await apply(f, command(f, 2, MINT, range));
  const cmd = command(f, 3, PLACE, {limit: upper ? 120 : -120});
  await refusal(f, alice, {...cmd, limit: upper ? 60 : -60});
  const placed = await apply(f, cmd);
  assert.deepEqual([placed.order, placed.state], [1n, RESTING]);
  const p = await f.desk('position', 1n);
  assert.deepEqual([p.order, p.state, p.limit, p.upper_order, integer(p.liquidity)],
    [1n, RESTING, cmd.limit, upper, 503033n]);
  await refusal(f, alice, command(f, 4, TRANSFER, {other: bytes(bob)}));
  await refusal(f, alice, command(f, 4, REDUCE, {liquidity: [503033n]}));
  await refusal(f, bob, command(f, 1, CANCEL, {order: 1n}));
  await deposit(f, bob, 1, upper ? 1 : 0, 6062n);
}

async function select(f) {
  const {admin, desk} = f;
  assert.equal((await desk('position', 1n)).state, SELECTED);
  const generation = await admin('begin_order');
  assert.ok(generation > 0n);
  assert.equal((await desk('position', 1n)).state, EXECUTING);
  await refusal(f, alice, command(f, 5, CANCEL, {order: 1n}));
  return generation;
}

// J13–J14. Reaching the interior limit does not fill the order. Reversal
// between selection and final burn must leave the entire position alive.
async function bounceAndCancel(f) {
  const {desk, admin} = f;
  await place(f, true);
  await trade(f, 2, false, 4540n, 4501n, 15n, 120);
  assert.equal((await desk('position', 1n)).state, RESTING);
  assert.equal(await admin('begin_order'), 0n);
  await apply(f, command(f, 4, CLAIM), [0n, 4n]);
  await trade(f, 3, false, 1522n, 1493n, 5n, 180);
  const generation = await select(f);
  await trade(f, 4, true, 3n, 2n, 1n, 179);
  assert.equal(await admin('execute_order', generation), true);
  const p = await desk('position', 1n);
  assert.deepEqual([p.state, p.order, integer(p.liquidity)], [RESTING, 1n, 503033n]);
  assert.deepEqual(pair(p, 'principal'), [1n, 3034n]);
  assert.deepEqual(pair(p, 'income'), [0n, 4n]);
  const next = (await desk('balances')).high + 1n;
  const cancel = command(f, next, CANCEL, {order: 1n, minimum1: 3038n});
  await refusal(f, alice, {...cancel, minimum1: 3039n});
  const closed = await apply(f, cancel, [1n, 3038n]);
  assert.deepEqual([closed.order, closed.state], [1n, CANCELED]);
  assert.equal(await admin('execute_order', generation), false);
  await apply(f, cancel, [1n, 3038n]);
  assert.deepEqual(await all(desk), []);
  assert.deepEqual(pair(await desk('balances'), 'available'), [1n, 0n]);
  await audit(f, [5996n, 6016n], [[alice, [0n, 3036n]], [bob, [0n, 0n]]]);
}

// The lower order fills one tick below the boundary. The owner is owed
// 3,036 principal and 8 income. Only the payout pays the ledger fee.
async function lowerFill(f) {
  const {desk, admin} = f;
  await place(f, false);
  await trade(f, 2, true, 6062n, 5994n, 20n, -181);
  const first = await select(f);
  assert.equal(await admin('begin_order'), 0n);
  // The first worker times out. Even though the order ID is unchanged,
  // its original callback must not be allowed to commit the new attempt.
  await f.pic.advanceTime(13000);
  const second = await admin('begin_order');
  assert.ok(second > first);
  assert.equal(await admin('execute_order', first), false);
  assert.equal((await desk('position', 1n)).state, EXECUTING);
  assert.equal(await admin('execute_order', second), true);
  const result = await desk('order_result', 1n);
  assert.deepEqual([result.state, result.position, result.request], [FILLED, 1n, 4n]);
  assert.equal((await f.as(bob)('order_result', 1n)).request, 0n);
  await receipts(f, desk, result.request, [3044n, 0n]);
  assert.deepEqual(await all(desk), []);
  assert.equal((await desk('pool_terms')).protocol0, 1n);
  assert.equal(await admin('execute_order', second), false);
  await refusal(f, alice, command(f, 5, CANCEL, {order: 1n}));
  await audit(f, [6014n, 5996n], [[alice, [3042n, 0n]], [bob, [0n, 0n]]]);
}

// Disabling orders revokes even the current generation. The owner keeps
// the position and can still burn it in withdrawal-only mode.
async function disableWhileExecuting(f) {
  const {desk, admin} = f;
  await place(f, true);
  await trade(f, 2, false, 6062n, 5994n, 20n, 180);
  const worker = await select(f);
  assert.equal(await desk('set_orders_enabled', false), false);
  assert.equal(await admin('set_orders_enabled', false), true);
  assert.equal(await admin('execute_order', worker), false);
  const p = await desk('position', 1n);
  assert.deepEqual([p.state, integer(p.liquidity)], [DISABLED, 503033n]);
  assert.equal(await admin('set_mode', 1), true);
  await apply(f, command(f, 4, REDUCE, {liquidity: p.liquidity}), [0n, 3044n]);
  assert.deepEqual(await all(desk), []);
  await audit(f, [5996n, 6014n], [[alice, [0n, 3041n]], [bob, [0n, 0n]]]);
}

export async function run(ctx, fresh = true) {
  await mintAndBurn(await setup(ctx, {fresh}));
  for (const scenario of [incomeAndTransfer, sharedTick, positionPage, bounceAndCancel,
    lowerFill, disableWhileExecuting]) {
    await scenario(await setup(ctx, {fresh: true}));
  }
}

export async function seed(ctx) {
  await run(ctx, false);
}
