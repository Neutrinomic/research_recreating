import assert from 'node:assert/strict';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {ownerHistory} from './history.mjs';

const principal = n => Principal.fromUint8Array(Uint8Array.of(n, 1));
const [owner, pool, ledger0, ledger1, recipient] = [1, 2, 3, 4, 5].map(principal);
const bytes = p => p.toUint8Array();
const parties = {owner: bytes(owner), pool: bytes(pool), ledger0: bytes(ledger0), ledger1: bytes(ledger1)};
const none = {state: 0, gross: 0n, fee: 0n, block: null, execution: null};
const paid = {state: 4, gross: 100n, fee: 3n, block: {some: 0n}, execution: {some: 0n}};

function entry(id, op = 0, changes = {}) {
  const status = {id, decision: op ? 7 : 2, route: op ? 6 : 0, settled: true,
    zero_for_one: true, subaccount: [], requested: 0n, minimum: 0n, used: 0n, gross: 0n,
    fee: 0n, funding: none, output: none, refund: none, ...changes};
  return {status, created: id * 100n, op, position: op ? 7n : 0n,
    order: op >= 7 ? 8n : 0n, order_state: [0, 0, 0, 0, 0, 0, 0, 1, 4, 3][op],
    automatic: op === 9, other: op === 5 || op === 6 ? {some: bytes(recipient)} : null,
    limit: op === 7 ? {some: 0} : null};
}

function read(rows, extra = {}) {
  return ownerHistory({owner, pool, call: async () => ({...parties,
    high: rows.at(-1)?.status.id ?? 0n, next: null, rows, ...extra})});
}

test('one page labels each LP action and preserves placement at tick zero', async () => {
  const entries = Array.from({length: 9}, (_, i) => entry(BigInt(i + 1), i + 1));
  entries.push({...entry(10n, 5), other: null, order: 8n, order_state: 2});
  const {rows, high, next} = await read(entries).page();
  assert.deepEqual([high, next], [10n, null]);
  assert.deepEqual(rows.map(r => r.label), ['Open position', 'Increase liquidity', 'Claim fees',
    'Remove liquidity', 'Approve position transfer', 'Transfer position', 'Place order',
    'Cancel order and withdraw liquidity', 'Automatic order exit', 'Revoke position approval']);
  assert.equal(rows[5].other, recipient.toText());
  assert.equal(rows[6].limit, 0);
  assert.deepEqual(rows.filter(r => r.automatic).map(r => r.id), [9n]);
  assert.deepEqual([rows[8].created, rows[8].position, rows[8].order, rows[8].orderState], [900n, 7n, 8n, 3]);
});

test('ordinary requests keep distinct routes and funding outcomes', async () => {
  const decisions = [2, 3, 4, 5, 5, 6];
  const {rows} = await read(decisions.map((decision, route) => entry(BigInt(route + 1), 0,
    {decision, route, funding: decision === 5 ? paid : none}))).page();
  assert.equal(new Set(rows.map(r => r.label)).size, decisions.length);
  assert.deepEqual(rows.map(r => r.decision), ['filled', 'refunded', 'refused', 'deposited', 'deposited', 'withdrawal']);
  assert.equal(rows[4].availableCredit, 97n);
});

test('leg actions stay separate, including simultaneous owner payouts', async () => {
  const pending = state => ({...none, gross: 100n, fee: 3n, state});
  const rows = [1, 2, 3, 7, 8].map(state => entry(BigInt(state), 4, {
    settled: false, output: paid, refund: pending(state),
  }));
  const page = await read(rows).page();
  assert.deepEqual(page.rows.map(r => r.legs[1].next), ['resume', 'poll', 'reconcile', 'verifyOriginalFee', 'investigate']);
  assert.deepEqual(page.rows[3].legs[1].choices, ['verifyOriginalFee','reviewFeeReturn']);
  assert.match(page.rows[3].legs[1].nextAction, /returning the full credit/);
  assert.equal(page.rows[2].legs[1].choices,undefined);
  for (const {legs: [a, b]} of page.rows) {
    assert.deepEqual([a.name, a.ledger, a.next, a.nextAction], ['token0', ledger0.toText(), null, null]);
    assert.deepEqual([a.block, a.execution, a.confirmedNet], [0n, 0n, 97n]);
    assert.deepEqual([b.index, b.name, b.ledger, b.reserved], [2, 'token1', ledger1.toText(), 100n]);
    assert.ok(b.nextAction.length > 0);
  }
});

test('a sparse page and each exact lookup take one call, even on a gap or future request', async () => {
  const calls = [];
  const history = ownerHistory({owner, pool, call: async (...args) => {
    calls.push(args);
    const [, after, limit] = args;
    const rows = [entry(1n), entry(3n, 1)].filter(r => r.status.id > after).slice(0, limit);
    return {...parties, high: 3n, next: rows.at(-1)?.status.id === 1n ? {some: 1n} : null, rows};
  }});
  assert.equal((await history.page(0n, 1)).next, 1n);
  assert.deepEqual((await history.page()).rows.map(r => r.id), [1n, 3n]);
  const missing = await history.lookup(2n);
  assert.deepEqual([missing.state, missing.id, missing.high], ['missing', 2n, 3n]);
  assert.equal((await history.lookup(4n)).state, 'missing');
  const found = await history.lookup(3n);
  assert.deepEqual([found.state, found.entry.id, found.entry.position], ['found', 3n, 7n]);
  assert.deepEqual(calls, [[0n, 1], [0n, 16], [1n, 1], [3n, 1], [2n, 1]]
    .map(args => ['operation_page', ...args]));
});

test('bad pages, account changes and query failures never look like missing requests', async () => {
  const one = entry(1n);
  for (const reader of [
    read([one], {owner: bytes(recipient)}), read([one], {pool: bytes(recipient)}),
    read([one], {ledger1: bytes(ledger0)}), read([one, one]), read([entry(0n)]),
    read([entry(2n), one]), read([one], {next: {some: 1n}}), read([], {high: 1n}),
    read([one], {high: 3n}), read([{...one, automatic: true}]), read([entry(1n, 10)]),
    read([entry(1n, 1, {route: 0})]), read([entry(1n, 4, {refund: {...paid, state: 3, block: null}})]),
  ]) await assert.rejects(reader.page());
  const failed = ownerHistory({owner, pool, call: async () => { throw new Error('Offline'); }});
  await assert.rejects(failed.lookup(1n), /Offline/);
  await assert.rejects(failed.lookup(0n), RangeError);
  await assert.rejects(failed.lookup(1n << 64n), RangeError);
  await assert.rejects(failed.page(-1n), RangeError);
  for (const limit of [0, 1.5, 33]) await assert.rejects(failed.page(0n, limit), RangeError);
  assert.throws(() => ownerHistory({owner: Principal.anonymous(), pool, call: async () => {}}));
});
