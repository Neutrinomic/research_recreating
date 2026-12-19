// J17. Run against a verified pool artifact with RANGESWAP_REGISTRY_DIR
// set to V4, or against V4 with RANGESWAP_POOL_DIR set to the pool build.
// All admissions use the public Wire API on an empty paid activation.
// Only the two local ICRC fixtures inject faults or change ledger fees.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {alice, bob, deadline, intent, waitFor} from '../../../test/rehearse.mjs';
import {active, loadPool} from '../../../services/registry/test/rehearse.mjs';
import {bytes, client, digest} from '../../../services/registry/test/wallet.mjs';
import {installPeer} from '../../../services/fees-v4/test/registry.mjs';
export {args} from '../../../test/chunked.mjs';

// Reuse the pinned test dependencies when running from either driver path.
const requireTest = createRequire(new URL('../../../test/rehearse.mjs', import.meta.url));
const guest = requireTest('@icp-sdk/core/principal').Principal.anonymous();
const nextBlock = async t => (await t.admin.icrc3_get_blocks([{start: 0n, length: 1n}])).log_length;
const hex = data => Buffer.from(data).toString('hex');

async function market(ctx) {
  const {baseline} = ctx;
  const primaryRegistry = !!baseline.wire.create_pool;
  const registry = primaryRegistry
    ? {id: ctx.canisterId, wire: baseline.wire, hash: digest(baseline.wasm)}
    : await installPeer(ctx, 'registry', process.env.RANGESWAP_REGISTRY_DIR);
  const image = primaryRegistry ? await loadPool() : {
    wasm: baseline.wasm, arg: baseline.constructor.encode([null]), wire: baseline.wire,
    hash: [...Buffer.from(digest(baseline.wasm), 'hex')],
  };
  assert.equal(image.wire.owner_activity?.mode, 'query');
  assert.equal(image.wire.configure, undefined, 'no local-fixtures pool');
  const f = await active({...ctx, canisterId: registry.id, baseline: registry}, image);
  assert.equal(f.bank.hash, f.token.hash);
  console.log('OWNER_ACTIVITY_PEERS', JSON.stringify({
    registry: registry.hash, pool: hex(f.found.hash), ledger: f.bank.hash,
  }));
  return {...f, registry: registry.id};
}

// Independent oracle for this fresh, ordinary-only run. The older ascending
// history supplies every field of a row. Its slot comes from the successful
// cross-owner admission order, independently of IDs and completion order.
async function ordinary(call, admissions, who) {
  const history = [];
  let after = 0n;
  do {
    const page = await call('operation_page', after, 32);
    history.push(...page.rows);
    if (!page.next) break;
    assert.ok(page.next.some > after && history.length < admissions.length);
    after = page.next.some;
  } while (true);
  const expected = admissions.filter(entry => entry.owner === who);
  assert.deepEqual(history.map(e => e.status.id), expected.map(e => e.id));
  return history.map((operation, i) => ({transaction: expected[i].transaction, operation})).reverse();
}

export async function runMixed(ctx, observe) {
  const {pic} = ctx;
  const {id: pool, creation, registry, wire, gov, govern, bank, token} = await market(ctx);
  const as = who => client(pic, pool, wire, who);
  const admin = as(gov), peer = as(bob);
  let desk = as(alice);
  const [a, b] = [bank, token].sort((x, y) => x.id.toText() < y.id.toText() ? -1 : 1);
  const ledgers = [a.id, b.id];
  const terms = {expires: await deadline(pic), fee0: a.fee, fee1: b.fee};
  const admissions = [];
  assert.deepEqual([await a.balance(pool), await b.balance(pool)], [0n, 0n]);
  assert.equal(await admin('set_mode', 0), true);
  assert.equal(await as(guest)('owner_activity', [], 32, false), null);

  async function send(who, request, ready) {
    const call = who === alice ? desk : peer;
    const method = request.op ? 'liquidity' : 'submit';
    assert.equal(await call(method, request), 0, method + ' ' + request.id);
    admissions.push({owner: who, id: request.id, transaction: admissions.length + 1});
    return waitFor(pic, call, request.id, ready);
  }
  const lp = (id, op, extra) => send(alice, {
    ...terms, id, op, position: op === 1 ? 0n : 1n, lower: 0, upper: 0,
    desired0: 0n, desired1: 0n, minimum0: 0n, minimum1: 0n, liquidity: [],
    limit: 0, order: 0n, other: bytes(guest), subaccount: [], ...extra,
  });
  const page = async (call, through, limit, filtered) => {
    const decoded = await call('owner_activity', through, limit, filtered);
    assert.ok(decoded?.some, 'valid page must be present');
    return decoded.some;
  };
  async function checkpoint(stage, pending = [], held = [0n, 0n]) {
    const call = desk;
    const meta = await call('metadata'), policy = await call('pool_terms');
    const balance = await call('balances');
    assert.deepEqual([balance.reserved0, balance.reserved1], held);
    const expected = await ordinary(call, admissions, alice);
    assert.deepEqual(expected.filter(r => !r.operation.status.settled)
      .map(r => r.operation.status.id), pending);
    for (const filtered of [false, true]) {
      let through = [];
      for (let offset = 0; offset < expected.length; offset += 32) {
        const batch = expected.slice(offset, offset + 32);
        const p = await page(call, through, 32, filtered);
        assert.deepEqual([p.owner, p.pool, p.registry, p.ledger0, p.ledger1].map(hex),
          [alice, pool, registry, ...ledgers].map(id => hex(bytes(id))));
        assert.deepEqual([p.creation, p.records, p.mode, p.can_exit, p.retired, p.balances],
          [creation, meta.records, meta.mode, policy.can_exit, policy.retired, balance]);
        assert.equal(p.paused, stage === 'paused');
        assert.equal(p.pending_funding, stage === 'funding' ? 1 : 0);
        assert.equal(p.examined, batch.length);
        const visible = batch.filter(r => !filtered || !r.operation.status.settled);
        assert.deepEqual(p.rows.map(r => r.transaction), visible.map(r => r.transaction));
        assert.deepEqual(p.rows.map(r => r.operation), visible.map(r => r.operation));
        const next = expected[offset + batch.length];
        assert.deepEqual(p.next, next ? [next.operation.status.id, 0n, 0n] : []);
        through = p.next;
      }
    }
    const query = (method, ...args) => {
      assert.equal(wire[method]?.mode, 'query');
      return call(method, ...args);
    };
    await observe?.({stage, owner: alice, pool, registry, creation, ledgers, wire, query, pending});
    assert.deepEqual(await call('metadata'), meta, 're-reading the feed changed market or records');
    assert.deepEqual(await call('balances'), balance);
    return expected;
  }

  async function fund(who, ledger, id, net, lost = false) {
    await ledger.mint(who, net + 2n * ledger.fee);
    const approval = await ledger.as(who).icrc2_approve({
      spender: {owner: pool, subaccount: []}, amount: net + ledger.fee,
      expected_allowance: [0n], expires_at: [terms.expires], from_subaccount: [],
      fee: [ledger.fee], memo: [], created_at_time: [],
    });
    assert.ok('Ok' in approval);
    const block = await nextBlock(ledger);
    if (lost) await ledger.admin.set_fault(2);
    const req = intent(id, 4, net, {...terms, zero_for_one: ledger === a});
    let status = await send(who, req, lost ? s => s.funding.state === 3 : undefined);
    if (lost) {
      assert.equal((await desk('balances')).available1, 0n);
      assert.equal(await ledger.balance(pool), net);
      await checkpoint('funding', [id]);
      assert.equal(await desk('reconcile_at', id, 0, block), true);
      status = await waitFor(pic, desk, id);
    }
    assert.deepEqual([status.decision, status.funding.block.some], [5, block]);
    assert.equal(await ledger.balance(who), 0n);
  }
  const empty = await page(desk, [], 32, false);
  assert.deepEqual([hex(empty.owner), empty.examined, empty.rows, empty.next, empty.pending_funding],
    [hex(bytes(alice)), 0, [], [], 0]);
  assert.deepEqual(empty.balances, await desk('balances'));
  await fund(alice, a, 1n, 20000n);
  await fund(bob, a, 1n, 1000n);
  await fund(alice, b, 4n, 20000n, true);
  for (const [through, limit] of [[[], 0], [[], 33], [[1n], 1], [[1n, 0n], 32], [[1n, 0n, 0n, 0n], 1]]) {
    assert.equal(await desk('owner_activity', through, limit, false), null);
  }

  // A fee-sized LP refund is spendable dust, never a pending payout.
  const mint = await lp(10n, 1, {lower: -60, upper: 60, desired0: 1500n,
    desired1: 1500n + b.fee, liquidity: [500775n]});
  assert.deepEqual([mint.refund.state, mint.refund.gross], [6, b.fee]);
  assert.equal((await desk('balances')).available1, 18500n);
  await lp(13n, 1, {lower: 60, upper: 180, desired0: 3000n});
  await lp(17n, 7, {position: 2n, limit: 120});
  await lp(23n, 8, {position: 2n, order: 1n});
  for (const [id, zero_for_one] of [[31n, true], [35n, false]]) {
    const q = await desk('quote', zero_for_one, 100n);
    assert.ok(q.gross > 0n);
    const result = await send(alice, intent(id, 0, 100n, {...terms, zero_for_one, minimum: q.gross}));
    assert.deepEqual([result.decision, result.used, result.gross, result.fee], [2, 100n, q.gross, q.fee]);
  }
  const manual = await checkpoint('manual');
  const [cancel, place] = manual.slice(2, 4).map(r => r.operation);
  assert.deepEqual([place.op, place.position, place.order, place.limit.some], [7, 2n, 1n, 120]);
  assert.deepEqual([cancel.op, cancel.order, cancel.order_state, cancel.automatic, cancel.status.output.state],
    [8, 1n, 4, false, 4]);

  // Token 1 was sent to a subaccount but the reply was lost. Token 0 was
  // definitely refused. Both gross amounts must remain unavailable.
  const sub = Uint8Array.from({length: 32}, () => 37);
  const block = await nextBlock(b), before = await desk('balances');
  await b.admin.set_fault(2);
  const withdrawal = intent(44n, 5, 1000n, {...terms, zero_for_one: false, subaccount: [...sub]});
  const unknown = await send(alice, withdrawal, s => s.output.state === 3);
  assert.deepEqual([...unknown.subaccount], [...sub]);
  assert.equal(await b.balance(alice, sub), 1000n - b.fee);
  assert.equal(await desk('return_refused', 44n, 1), false);
  assert.equal(await desk('reconcile_at', 44n, 1, block - 1n), false);
  await checkpoint('unknown', [44n], [0n, 1000n]);

  const wallet0 = await a.balance(alice);
  const refuse = async id => send(alice, intent(id, 5, 500n, terms), s => s.output.state === 7);
  await a.admin.set_fee(a.fee + 1n);
  await refuse(55n);
  assert.equal(await desk('resume', 55n), false);
  assert.equal(await peer('return_refused', 55n, 1), false);
  assert.equal(await desk('return_refused', 55n, 2), false);
  assert.equal(await a.balance(alice), wallet0);
  const pending = [55n, 44n], held = [500n, 1000n];
  await checkpoint('feeHold', pending, held);
  const locked = await desk('balances');
  assert.deepEqual([before.available0 - locked.available0, before.available1 - locked.available1], held);
  const seenByBob = await page(peer, [], 32, false);
  assert.equal(hex(seenByBob.owner), hex(bytes(bob)));
  assert.deepEqual(seenByBob.balances, await peer('balances'));
  assert.deepEqual(seenByBob.rows.map(r => [r.transaction, r.operation.status.id,
    r.operation.status.requested]), [[2, 1n, 1000n]]);
  assert.deepEqual((await page(peer, [], 32, true)).rows, []);

  // Add 33 later, settled requests with noncontiguous IDs. The pending
  // projection must keep scanning when its first full page displays zero.
  for (let i = 0; i < 33; ++i) {
    await lp(101n + 2n * BigInt(i), 5, {other: bytes(i % 2 ? guest : bob)});
  }
  await checkpoint('sparse', pending, held);
  const saved = await page(desk, [], 32, true);
  assert.deepEqual([saved.examined, saved.rows, saved.next], [32, [], [101n, 0n, 0n]]);
  const reconnect = as(alice);
  assert.deepEqual(await page(reconnect, [], 32, true), saved);
  desk = reconnect;
  const prior = await page(desk, saved.next, 32, true);
  assert.deepEqual(prior.rows.map(r => r.operation.status.id), pending);
  assert.deepEqual(prior.next, []);
  // Revoke approval after the first page. The old ceiling still excludes
  // the new row. The new record count tells the wallet to start over.
  await lp(207n, 5, {other: bytes(guest)});
  const continued = await page(desk, saved.next, 32, true);
  assert.ok(continued.records > saved.records);
  assert.deepEqual(continued.rows, prior.rows);
  const gap = await page(desk, [100n, 0n, 0n], 1, false);
  assert.deepEqual([gap.rows[0].operation.status.id, gap.next], [55n, [44n, 0n, 0n]]);
  const sealed = await page(desk, [0n, 0n, 0n], 32, false);
  assert.deepEqual([sealed.examined, sealed.rows, sealed.next], [0, [], []]);
  const last = await page(desk, [1n, 0n, 0n], 1, true);
  assert.deepEqual([last.examined, last.rows, last.next], [1, [], []]);
  await checkpoint('reconnect', pending, held);

  assert.equal((await admin('set_dispatch_paused', true)).paused, true);
  assert.equal((await desk('pool_terms')).can_exit, true);
  await checkpoint('paused', pending, held);
  assert.equal((await admin('set_dispatch_paused', false)).paused, false);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal((await desk('pool_terms')).can_exit, false);
  assert.equal(await desk('return_refused', 55n, 1), false);
  await checkpoint('frozen', pending, held);
  assert.equal(await admin('set_mode', 0), true);

  // Release the definite refusal only once. The unknown transfer stays
  // locked even if an independent withdrawal can now be completed.
  assert.equal(await desk('return_refused', 55n, 1), true);
  assert.equal(await desk('return_refused', 55n, 1), false);
  assert.equal((await desk('operation', 55n)).output.state, 5);
  assert.equal((await desk('balances')).available0, before.available0);
  await checkpoint('released', [44n], [0n, 1000n]);
  await refuse(211n);
  await checkpoint('retry', [211n, 44n], held);
  await a.admin.set_fee(a.fee);
  assert.equal(await desk('resume', 211n), true);
  const paid = await waitFor(pic, desk, 211n);
  assert.deepEqual([paid.output.state, paid.output.fee, paid.output.gross], [4, a.fee, 500n]);
  assert.equal(await a.balance(alice), wallet0 + 500n - a.fee);
  assert.equal(await desk('return_refused', 211n, 1), false);
  assert.equal((await desk('balances')).reserved1, 1000n);
  assert.equal(await peer('reconcile_at', 44n, 1, block), false);
  assert.equal(await desk('reconcile_at', 44n, 1, block), true);
  assert.equal(await desk('reconcile_at', 44n, 1, block), false);
  assert.equal((await waitFor(pic, desk, 44n)).output.block.some, block);
  assert.equal(await desk('submit', withdrawal), 0);
  assert.equal(await b.balance(alice, sub), 1000n - b.fee);
  assert.equal(await nextBlock(b), block + 1n);
  await checkpoint('recovered');

  assert.equal(await govern('retire', creation), true);
  const retired = await desk('pool_terms');
  assert.deepEqual([retired.retired, retired.can_deposit, retired.can_exit], [true, false, true]);
  await checkpoint('retired');
  const position = await desk('position', 1n);
  const closed = await lp(229n, 4, {liquidity: position.liquidity});
  assert.deepEqual([closed.output.state, closed.refund.state], [4, 4]);
  assert.equal((await desk('position', 1n)).id, 0n);
  const final = await checkpoint('closed');
  const meta = await desk('metadata'), ours = await desk('balances'), theirs = await peer('balances');
  assert.deepEqual([await a.balance(pool), await b.balance(pool)], [
    meta.inventory0 + ours.available0 + theirs.available0,
    meta.inventory1 + ours.available1 + theirs.available1,
  ]);
  console.log('OWNER_ACTIVITY_MIXED', JSON.stringify({
    transactions: admissions.length, ownerRows: final.length, records: String(meta.records),
    creation: String(creation), unknownBlock: String(block), paidBlock: String(paid.output.block.some),
  }));
}

export async function seed(ctx) {
  await runMixed(ctx);
}
