// F-03 and F-04. The local exchange credits individual ICRC blocks.
// The same account has an earlier unacknowledged pull, a new payment and
// a grant still waiting. Only confirmed principal can fund an order or exit.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const [usd, btc] = await installLedgers(ctx, [], 0);
  const {unit, fee, initial} = usd;
  const admin = (...cmd) => ctx.call(baseline, ...cmd);
  const as = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const a = (...cmd) => as(alice, ...cmd);
  const status = key => a('transfer_status', key);
  const until = await nowNs(pic) + 600_000_000_000n;
  for (const p of [usd, btc]) {
    assert.equal(await admin('configure', p.asset, p.canisterId.toUint8Array()), 0);
  }
  const prepared = new Map(), committed = new Map();
  for (const [k, amount] of [[1n, 7n * unit], [2n, 3n * unit], [3n, 2n * unit]]) {
    assert.equal(await a('prepare_pull', 0, amount, k, until), 0);
    prepared.set(k, await status(k));
    assert.equal(await usd.approve(alice, amount, k, until), k + 1n);
  }
  // Same keys are private to each owner. Force both exits into one dedicated slot.
  for (let k = 1n; k <= 45n; k++) {
    assert.equal(await as(bo, 'prepare_pull', 0, 1n, k, until), 0);
  }
  assert.equal(await as(bo, 'prepare_pull', 0, 1n, 46n, until), 7);
  const untouched = await as(bo, 'my_transfers');
  assert.equal(untouched.length, 45);

  const audit = async (free, held, locked, payments) => {
    const balances = (await a('wallet')).assets, total = free + held + locked;
    assert.deepEqual(balances.map(b => [b.free, b.held, b.locked]),
      [[free, held, locked], ...Array.from({length: 4}, () => [0n, 0n, 0n])]);
    const r = await admin('reserve_status', 0);
    assert.deepEqual([r.valid, r.exact, r.frozen, r.actual, r.liabilities, r.locked, r.fees, r.unresolved],
      [true, true, false, total, total, locked, 0n, 0]);
    const burned = (3n + payments) * fee;
    assert.equal(await usd.reserve(), total);
    assert.equal(await usd.balance(alice), initial - total - burned);
    assert.equal(await usd.balance(bo), initial);
    assert.equal(await usd.actor.icrc1_total_supply(), 2n * initial - burned);
    assert.equal((await usd.blocks()).length, 5 + Number(payments));
    assert.deepEqual(await as(bo, 'my_transfers'), untouched);
    for (const [k, ticket] of prepared) {
      assert.deepEqual(await status(k), committed.get(k) ?? ticket);
      if (ticket.kind === 1) {
        const grant = await usd.allowance(alice, k);
        if (committed.has(k)) assert.equal(grant.allowance, 0n);
        else assert.deepEqual(grant, {allowance: ticket.amount + fee, expires_at: [until]});
      }
    }
    return r.revision;
  };
  const post = async (k, block) => {
    const ticket = prepared.get(k);
    if (k === 1n) {
      // Lose the ingress acknowledgement. Observe only the owner receipt.
      const method = baseline.wire.execute_transfer;
      await pic.client.submitCall({canisterId, sender: alice,
        method: method.methodName, payload: method.encodeRequest([k])});
    } else assert.equal(await a('execute_transfer', k), 0);
    let row = await status(k);
    for (let i = 0; i < 50 && row.status !== 4; i++) {
      await pic.tick(2);
      row = await status(k);
    }
    assert.deepEqual({...row}, {...ticket, status: 4, block, attempts: 1});
    const pull = k <= 3n;
    assert.deepEqual([row.kind, row.asset, row.fee, row.expires], [pull ? 1 : 2, 0, fee, until]);
    await checkReceipt(usd, block, {from: pull ? alice : canisterId, to: pull ? canisterId : alice,
      key: k, amount: ticket.amount, created: ticket.created, pull});
    committed.set(k, row);
    return row;
  };
  await audit(0n, 0n, 0n, 0n);
  const first = await post(1n, 5n);
  await audit(7n * unit, 0n, 0n, 1n);
  const second = await post(2n, 6n);
  const revision = await audit(10n * unit, 0n, 0n, 2n);
  assert.equal(await a('execute_transfer', 1n), 0);
  assert.equal(await a('reconcile', 1n, first.block), 0);
  assert.equal(await a('reconcile', 1n, second.block), 15);
  assert.equal(await a('prepare_pull', 0, 10n * unit, 1n, until), 10);
  assert.equal(await a('claim_push', 0, first.amount, 99n, first.block), 15);
  assert.deepEqual([await status(1n), await status(2n)], [first, second]);
  assert.equal(await audit(10n * unit, 0n, 0n, 2n), revision);

  const held = 4_004_000n, free = 10n * unit - held;
  assert.equal(await a('order', btc.asset, 10n, 0, btc.unit, 400_000_000n, 0, 0n), 0);
  const reserve = (key, net) => a('prepare_withdraw', 0, net, key, until);
  const before = await audit(free, held, 0n, 2n);
  for (const wrong of [10n * unit - fee, free - fee + 1n]) {
    assert.equal(await reserve(11n, wrong), 6);
    assert.equal((await status(11n)).status, 0);
  }
  assert.equal(await audit(free, held, 0n, 2n), before);
  assert.equal(await reserve(11n, free - fee), 0);
  prepared.set(11n, await status(11n));
  await audit(0n, held, free, 2n);
  const paid = await post(11n, 7n);
  await audit(0n, held, 0n, 3n);
  await post(3n, 8n);
  await audit(2n * unit, held, 0n, 4n);
  assert.equal(await a('cancel', 10n), 0);
  const rest = 2n * unit + held;
  await audit(rest, 0n, 0n, 4n);
  assert.equal(await reserve(12n, rest - fee), 0);
  prepared.set(12n, await status(12n));
  assert.deepEqual(await a('my_retired_transfers', 0n, 64), [paid]);
  assert.equal(await a('execute_transfer', 11n), 0);
  assert.equal(await reserve(11n, paid.amount + 1n), 10);
  assert.equal(await a('reconcile', 11n, paid.block), 0);
  await audit(0n, 0n, rest, 4n);
  const last = await post(12n, 9n);
  const history = await usd.blocks();
  const archived = await usd.actor.icrc3_get_blocks([{start: 5n, length: 5n}]);
  assert.deepEqual(archived.blocks, []);
  assert.deepEqual(archived.archived_blocks.flatMap(route => route.args), [{start: 5n, length: 5n}]);
  assert.deepEqual([paid.amount, last.amount], [5_995_000n, 6_003_000n]);
  assert.equal(await a('execute_transfer', 1n), 0);
  assert.equal(await a('execute_transfer', 12n), 0);
  assert.deepEqual([await status(1n), await status(11n), await status(12n)], [first, paid, last]);
  await audit(0n, 0n, 0n, 5n);
  assert.deepEqual(await usd.blocks(), history);
  assert.deepEqual(await a('my_retired_transfers', 0n, 64), [paid]);
  assert.equal(await btc.reserve(), 0n);
  console.log(JSON.stringify({credits: [7, 3, 2], held: String(held),
    net: [String(paid.amount), String(last.amount)], fees: String(8n * fee), blocks: history.length}));
}
