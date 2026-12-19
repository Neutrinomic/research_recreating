import test from 'node:test';
import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {transactionHistory} from './history.mjs';

const p = i => Principal.fromUint8Array(Uint8Array.of(i, 1));
const alice = p(1), bob = p(2), delegate = p(3);
const zero = {state: 0, gross: 0n, net: 0n, kept: 0n, block: null};
const paid = {asset: 1, state: 4, gross: 11n, net: 8n, fee: 3n, kept: 0n, block: {some: 0n},
  fee_refusals: 0, memo: [54, 31, 32]};
const make = (sequence = 1, change = {}) => ({sequence, transaction: sequence + 100,
  record: {id: 1n, owner: alice.toUint8Array(), route: 5, decision: 6, created: 3n, zero_for_one: false,
    market: {some: {tick: 0}}, funding: zero, output: paid, refund: zero,
    subaccount: new Uint8Array(32).fill(7), ...change}});
const transfer = (sequence, legacy = false) => make(sequence, {
  route: 6, decision: 7, owner: delegate.toUint8Array(), output: zero,
  liquidity: {some: {op: 6, automatic: false, position: 100n, order: 0n, other: bob.toUint8Array(),
    commit: legacy ? null : {some: {owner: alice.toUint8Array(), before: [9n, 2n], after: [9n, 2n],
      lower: -120, upper: 120, principal0: 0n, principal1: 0n, income0: 0n, income1: 0n}}}},
  market: legacy ? null : {some: {tick: 5}}, tick: 9,
});
function fixture(rows = [make()], confirmed = rows.length) {
  const local = {saved: rows.length, confirmed};
  const source = {completed: rows.length, visible: rows.length, acknowledged: rows.length,
    pending: 0, paused: false, unscanned: 0};
  const observed = (outcome, fields = {}) => ({...local, outcome, source: {...source, ...fields}});
  const receiver = {status: () => local, page: (n, k) => rows.slice(n, n + k),
    lookup: id => rows.find(r => r.transaction === id)};
  return {local, observed, receiver, view: transactionHistory(receiver)};
}

test('global pending is separate from the local prefix and a lost acknowledgement', () => {
  const {view, observed} = fixture([make()], 0);
  assert.equal(view.progress().code, 'reconcile');
  const current = view.progress(observed('unconfirmed'));
  assert.equal(current.code, 'reconcile');
  assert.equal(current.source.pending, 0);
  assert.equal(current.local.awaitingConfirmation, 1);
  assert.match(current.next, /Never resend/);
  assert.equal(view.progress(observed('paused', {paused: true})).code, 'paused');
  assert.equal(view.lookup(101).row.acknowledgement, 'Saved, awaiting confirmation');
});

test('same saved, different source snapshots distinguish fresh, stale, paused and indexing', () => {
  const {view, observed} = fixture();
  const preAck = observed('confirmed', {pending: 1, acknowledged: 0});
  assert.equal(view.progress().code, 'local');
  assert.equal(view.progress(preAck).code, 'poll');
  assert.match(view.progress(preAck).source.timing, /before/);
  assert.equal(view.progress(observed('caught_up')).code, 'caught_up');
  assert.equal(view.progress({...preAck, saved: 0}).code, 'stale');
  assert.equal(view.progress(observed('paused', {paused: true})).code, 'paused');
  const hidden = observed('prepare', {completed: 3, pending: 2, unscanned: 4});
  assert.equal(view.progress(hidden).code, 'prepare');
  assert.equal(view.progress(hidden).remainingAtRead, 2);
  assert.equal(view.progress(observed('caught_up', {pending: 1})).code, 'inspect');
  assert.equal(view.progress(observed('caught_up', {pending: 1, acknowledged: 0})).code, 'inspect');
  const foreign = observed('confirmed', {completed: 5, visible: 5, acknowledged: 5});
  assert.equal(view.progress(foreign).code, 'copying');
  assert.equal(view.progress(foreign).remainingAtRead, 4);
});

test('two request namespaces, exact block zero and no fabricated fees', () => {
  const {view} = fixture([make(), make(2, {route: 7})]);
  const [ordinary, renewal] = view.page().rows;
  assert.equal(ordinary.request, renewal.request);
  assert.notEqual(ordinary.namespace, renewal.namespace);
  assert.equal(renewal.operation, 'Renewed withdrawal');
  assert.equal(ordinary.marketTick, 0);
  const payment = ordinary.payments[0];
  assert.equal(payment.block, 0n);
  assert.equal(payment.chargedFee, 3n);
  assert.match(payment.detail, /block 0/);
  assert.equal(payment.net, 8n);
  assert.equal(view.lookup(90).code, 'missing');
});

test('dust, fee refusal and a refused input have distinct accounting', () => {
  const back = {...paid, block: null, net: 0n, kept: 11n, state: 5, fee_refusals: 2};
  const dust = {...back, gross: 3n, kept: 3n, state: 6, fee_refusals: 0};
  const denied = {...back, kept: 0n, fee_refusals: 0};
  const {view} = fixture([make(1, {output: back}), make(2, {output: dust}),
    make(3, {decision: 4, route: 4, funding: denied, output: zero})]);
  const [returned, kept, refused] = view.page().rows.map(r => r.payments[0]);
  for (const item of [returned, kept]) {
    assert.equal(item.status, 'Kept in pool');
    assert.equal(item.kept, item.gross);
    assert.equal(item.chargedFee, 0n);
    assert.equal(item.block, null);
  }
  assert.match(returned.detail, /fee refusal/);
  assert.equal(view.lookup(101).row.decision, 'Withdrawal kept in pool');
  assert.match(kept.detail, /below the ledger fee/);
  assert.equal(refused.status, 'Funding refused');
  assert.equal(refused.kept, 0n);
});

test('delegated and legacy transfers separate actor, owner and recipient', () => {
  const {view} = fixture([transfer(1), transfer(2, true)]);
  const [fresh, legacy] = view.page({actor: delegate, position: 100n}).rows;
  assert.equal(fresh.actor, delegate.toText());
  assert.equal(fresh.ownerAtDecision, alice.toText());
  assert.equal(fresh.position.recipient, bob.toText());
  assert.equal(fresh.position.detail.before, (2n << 64n) + 9n);
  assert.equal(legacy.ownerAtDecision, null);
  assert.equal(legacy.marketTick, null);
  assert.equal(legacy.position.detail, null);
  assert.match(legacy.position.notice, /not recorded/);
  assert.equal(view.page({owner: alice.toText()}).unknownOwners, 1);
  assert.equal(view.page({owner: alice.toUint8Array()}).rows.length, 1);
  assert.equal(view.page({owner: delegate}).rows.length, 0);
});

test('filter pagination advances across empty pages and never reads over 100', () => {
  const rows = Array.from({length: 100}, (_, i) => make(i + 1));
  rows.push(transfer(101));
  const {view} = fixture(rows);
  const first = view.page({position: 100n, limit: 100});
  assert.equal(first.rows.length, 0);
  assert.equal(first.scanned, 100);
  assert.equal(first.nextAfter, 100);
  const next = view.page({position: 100n, after: first.nextAfter});
  assert.equal(next.rows[0].transaction, 201);
  assert.equal(next.nextAfter, null);
  for (const limit of [-1, 0, 101, 2.5]) assert.equal(view.page({limit}).code, 'invalid');
  assert.equal(view.page({owner: 'invalid'}).code, 'invalid');
  assert.equal(view.lookup(0).code, 'invalid');
});

test('nonterminal and inconsistent payments never render as settled', () => {
  for (const output of [{...paid, block: null}, {...paid, net: 9n},
    ...[1, 2, 3, 7, 8].map(state => ({...paid, state}))]) {
    const {view} = fixture([make(1, {output})]);
    assert.equal(view.page().code, 'unavailable');
    assert.equal(view.lookup(101).code, 'unavailable');
  }
  assert.equal(fixture([make(2)]).view.page().code, 'unavailable');
});

test('no raw source, memo, subaccount or private default serialization', () => {
  const {view, observed} = fixture();
  const page = view.page(), row = page.rows[0], payment = row.payments[0];
  assert.ok(Object.isFrozen(page.rows) && Object.isFrozen(payment));
  assert.ok(!('subaccount' in row) && !('memo' in payment) && !('record' in row));
  for (const item of [page, page.rows, row, payment, view.lookup(101), view.progress(observed('caught_up'))]) {
    assert.equal(JSON.stringify(item), '"[Private RangeSwap history]"');
    assert.equal(inspect(item), '[Private RangeSwap history]');
  }
});

test('reads cannot publish, dispatch or expose downstream errors', () => {
  let effects = 0;
  const fail = () => { throw Error('private data sent by fixture'); };
  const write = () => effects++;
  const view = transactionHistory({status: fail, page: fail, lookup: fail, sync: write, prepare: write});
  for (const result of [view.progress(), view.page(), view.lookup(1)]) {
    assert.equal(result.code, 'unavailable');
    assert.doesNotMatch(result.next, /private data sent/);
  }
  assert.equal(effects, 0);
});
