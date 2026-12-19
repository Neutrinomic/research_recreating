import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {route} from './accounting.mjs';
import {fundingWallet, openFundingJournal} from './funding.mjs';

const principal = n => Principal.fromUint8Array(Uint8Array.of(n, 1));
const [owner, pool, input, output, other] = [1, 2, 3, 4, 5].map(principal);
const network = 'local';
const request = {id: 1n, input, route: route.pullDeposit, amount: '100', expires: 500n};
const stage = {...request, route: route.stagedDeposit};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'funding-'));
  const path = join(dir, 'journal.db');
  const handles = new Set();
  function open(create = false) {
    const handle = openFundingJournal(path, {create});
    handles.add(handle);
    return handle;
  }
  function close(handle) {
    handle.close();
    handles.delete(handle);
  }
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(dir, {recursive: true, force: true});
  });
  const harness = {
    now: 1n, allowance: 0n, staged: 0n, calls: [],
    send: () => ({Ok: 0n}),
    open, close, path,
  };
  const call = async method => {
    switch (method) {
      case 'metadata': return {ledger0: input.toUint8Array(), ledger1: output.toUint8Array(), mode: 0,
        fee0: 2n, fee1: 2n, tick: 0, sqrt: [0n, 1n << 32n, 0n]};
      case 'balances': return {available0: 0n, available1: 0n, high: 0n};
      case 'staging_subaccount': return [2, 1, 1, ...Array(29).fill(0)];
      case 'submit': return 0;
      default: throw new Error(method);
    }
  };
  const ledger = id => {
    const send = arg => {
      harness.calls.push({ledger: id.toText(), arg});
      return harness.send(arg);
    };
    return {
      icrc1_name: () => 'Token', icrc1_symbol: () => 'TEST', icrc1_decimals: () => 0,
      icrc1_fee: () => 2n, icrc1_balance_of: a => a.subaccount.length ? harness.staged : 1000n,
      icrc1_supported_standards: () => [{name: 'ICRC-2'}],
      icrc2_allowance: () => ({allowance: harness.allowance, expires_at: []}),
      icrc1_transfer: send, icrc2_approve: send,
    };
  };
  harness.wallet = (journal, extra = {}) => fundingWallet({
    owner, pool, network, journal, ledger, call, now: () => harness.now, poolTerms: false, ...extra,
  });
  return harness;
}

test('no funding without a durable journal or after losing database access', async t => {
  const f = fixture(t);
  assert.throws(() => f.wallet(null), /journal/);
  assert.throws(() => f.wallet({reserve: () => true}), /journal/);
  assert.throws(() => f.open(), /ENOENT/);
  assert.throws(() => openFundingJournal(':memory:'), /absolute/);
  const journal = f.open(true);
  assert.throws(() => f.open(true), /EEXIST/);
  const w = f.wallet(journal);
  const plan = await w.preview(stage);
  f.close(journal);
  await assert.rejects(w.fund(plan));
  assert.equal(f.calls.length, 0);
  assert.equal(f.wallet(f.open()).pendingFunding(), null);
});

test('a rival sees the committed marker before the send, across IDs, ledgers and routes', async t => {
  const f = fixture(t), a = f.wallet(f.open(true)), b = f.wallet(f.open());
  const first = await a.preview(request);
  const second = await b.preview({...stage, input: output, id: 2n});
  const start = Promise.withResolvers(), end = Promise.withResolvers();
  f.send = async () => {
    start.resolve(b.pendingFunding());
    return end.promise;
  };
  const pending = a.fund(first);
  const record = await start.promise;
  assert.deepEqual([record.id, record.state, record.action, record.amount, record.walletDebit],
    [1n, 'uncertain', 'approve', 102n, 2n]);
  assert.deepEqual(record.destination, {owner: pool.toText(), subaccount: []});
  await assert.rejects(a.fund(first), /busy/);
  await assert.rejects(b.fund(second), /pending/);
  await assert.rejects(b.preview(request), /pending/);
  assert.equal(f.calls.length, 1);
  end.resolve({Ok: 0n});
  assert.equal(await pending, 0n);
  assert.equal(b.fundingStatus(1n).block, 0n);
  assert.equal(b.pendingFunding(), null);
  const conflict = await b.preview({...stage, amount: '101'});
  await assert.rejects(b.fund(conflict), /already recorded/);
  assert.equal(f.calls.length, 1);
});

test('a second client cannot race the first or reuse its pre-settlement preview', async t => {
  const f = fixture(t), a = f.wallet(f.open(true)), b = f.wallet(f.open()), c = f.wallet(f.open());
  const stale = await c.preview({...request, id: 3n});
  const same = await Promise.all([a.preview(stage), b.preview(stage)]);
  const outcomes = await Promise.allSettled([a.fund(same[0]), b.fund(same[1])]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  await assert.rejects(c.fund(stale), /changed since preview/);
  assert.equal(f.calls.length, 1);
  assert.equal(b.fundingStatus(1n).state, 'confirmed');
});

test('lost replies, duplicates, malformed successes and time never release a marker', async t => {
  const f = fixture(t);
  for (const [index, reply] of [
    () => { throw new Error('Dropped'); },
    () => ({Err: {Duplicate: {duplicate_of: 0n}}}), () => ({Ok: 0n, Err: {BadFee: {expected_fee: 5n}}}),
    () => ({Ok: -1n}), () => ({Err: {TooOld: null}}), () => ({Err: {BadFee: {expected_fee: '2'}}}),
  ].entries()) {
    const journal = f.open(index === 0);
    const key = {network: 'net-' + index};
    const w = f.wallet(journal, key);
    f.now = 1n;
    f.staged = 0n;
    f.send = reply;
    await assert.rejects(w.fund(await w.preview(stage)));
    f.close(journal);
    f.now = 1_000_000_000_000_000n;
    f.staged = 100n;
    const fresh = f.open();
    const reloaded = f.wallet(fresh, key);
    const row = reloaded.pendingFunding();
    assert.deepEqual([row.id, row.walletDebit, row.amount, row.fee, row.next],
      [1n, 102n, 100n, 2n, 'verifyReceipt']);
    assert.deepEqual(row.destination.subaccount, [2, 1, 1, ...Array(29).fill(0)]);
    assert.equal((await reloaded.read()).tokens[0].staged, 100n);
    await assert.rejects(reloaded.preview({...stage, id: 2n, expires: f.now + 1n}), /pending/);
    await assert.rejects(reloaded.reconcileFunding(1n, 0n), /trusted/);
    for (const change of [{owner: other}, {pool: other}, {network: 'different'}]) {
      assert.equal(f.wallet(fresh, {...key, ...change}).fundingStatus(1n), null);
    }
    f.close(fresh);
  }
  assert.equal(f.calls.length, 6);
});

test('a post-send journal failure leaves the prior marker durable', async t => {
  const f = fixture(t), journal = f.open(true), w = f.wallet(journal);
  f.send = () => { f.close(journal); return {Ok: 0n}; };
  await assert.rejects(w.fund(await w.preview(request)));
  assert.equal(f.wallet(f.open()).pendingFunding().state, 'uncertain');
  assert.equal(f.calls.length, 1);
});

test('slow reviews stamp both ledger methods at confirmation and reject expired or reversed clocks', async t => {
  const f = fixture(t), w = f.wallet(f.open(true));
  for (const [id, terms] of [[1n, request], [2n, stage]]) {
    for (const clock of [9n, request.expires]) {
      f.now = 10n;
      const stale = await w.preview({...terms, id});
      f.now = clock;
      await assert.rejects(w.fund(stale), /before the quote|Expiry/);
      assert.equal(w.fundingStatus(id), null);
    }
    f.now = 10n;
    const plan = await w.preview({...terms, id});
    f.now = 499n;
    f.send = () => ({Ok: id});
    await w.fund(plan);
    assert.deepEqual(f.calls.at(-1).arg.created_at_time, [499n]);
    const saved = w.fundingStatus(id);
    assert.deepEqual([plan.quotedAt, saved.quotedAt, saved.createdAt], [10n, 10n, 499n]);
  }
  assert.equal(f.calls.length, 2);
});

test('only an authenticated refusal permits a new request and keeps original terms', async t => {
  const f = fixture(t), w = f.wallet(f.open(true));
  const id = (1n << 64n) - 2n;
  f.send = () => ({Err: {BadFee: {expected_fee: 3n}}});
  await assert.rejects(w.fund(await w.preview({...request, id})));
  assert.equal(w.fundingStatus(id).state, 'refused');
  await assert.rejects(w.fund(await w.preview({...stage, id})), /already recorded/);
  f.send = () => ({Ok: 1n << 90n});
  const plan = await w.preview({...stage, id: id + 1n});
  assert.equal(await w.fund(plan), 1n << 90n);
  f.staged = 100n;
  assert.equal(await w.submit(plan), 0);
  const [first] = w.fundingHistory(0n, 1);
  assert.deepEqual(first.refusal, {BadFee: {expected_fee: 3n}});
  const [last] = w.fundingHistory(first.sequence);
  assert.deepEqual([last.id, last.block], [id + 1n, 1n << 90n]);
  assert.throws(() => w.fundingHistory(0n, 33));
  assert.equal(f.calls.length, 2);
});

test('confirmation requires exact approval evidence and a unique ledger block', async t => {
  const f = fixture(t);
  let proof;
  const w = f.wallet(f.open(true), {readVerifiedBlock: async () => proof});
  f.send = () => { throw new Error('Dropped'); };
  await assert.rejects(w.fund(await w.preview(request)));
  const {arg} = f.calls[0];
  const account = p => ({Array: [{Blob: p.toUint8Array()}]});
  const tx = [
    ['op', {Text: 'approve'}], ['from', account(owner)], ['spender', account(pool)],
    ['amt', {Nat: arg.amount}], ['fee', {Nat: 2n}], ['expected_allowance', {Nat: 0n}],
    ['expires_at', {Nat: arg.expires_at[0]}], ['memo', {Blob: arg.memo[0]}], ['ts', {Nat: arg.created_at_time[0]}],
  ];
  const good = {network, ledger: input.toText(), id: 0n, block: {Map: [
    ['btype', {Text: '2approve'}], ['tx', {Map: tx}],
  ]}};
  for (const malformed of [null, {...good, id: 1n}, {...good, ledger: output.toText()}, {...good, network: 'remote'},
    ...tx.map((_, i) => {
      const bad = structuredClone(good);
      bad.block.Map[1][1].Map[i][1] = {Nat: 9999n};
      return bad;
    })]) {
    proof = malformed;
    await assert.rejects(w.reconcileFunding(1n, 0n));
    assert.equal(w.pendingFunding().state, 'uncertain');
  }
  proof = good;
  const result = await w.reconcileFunding(1n, 0n);
  assert.deepEqual([result.state, result.source, result.block], ['confirmed', 'receipt', 0n]);
  assert.deepEqual(await w.reconcileFunding(1n, 0n), result);
  await assert.rejects(w.reconcileFunding(1n, 1n), /conflict/);
  f.send = () => ({Ok: 0n});
  await assert.rejects(w.fund(await w.preview({...request, id: 2n})), /UNIQUE/);
  assert.equal(w.pendingFunding().id, 2n);
});
