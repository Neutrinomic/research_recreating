// Public Funds projection for a quiescent settlement and refund rehearsal.
// First replay the certified metadata alone. Then check the reconstructed
// private command commitments against this fixture's independently known
// routes and the payment journal. No ledger requests are executed by replay.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lebEncode} from '@icp-sdk/core/candid';
import {networkBytes} from './network.mjs';
import {verifier} from './history.mjs';

const FUNDS = 3;
const HOLD = 1, RETRY = 2, PAID = 3, DECLINED = 4;
const bytes = p => Buffer.from(p.toUint8Array?.() ?? p);
const nat = n => lebEncode(BigInt(n));
const blob = p => Buffer.concat([nat(bytes(p).length), bytes(p)]);
const sub = (name, p) => createHash('sha256').update('civic/' + name + '/v1\0').update(bytes(p)).digest();

function decode({disclosure}) {
  const b = bytes(disclosure.value.payload);
  assert.equal(b.length, 50);
  assert.equal(b.toString('hex', 0, 5), '4349560103', 'unknown Civic version or domain');
  return {kind: b[5], id: b.readBigUInt64BE(6), delta: b.readInt32BE(14), payload: b};
}

// Metadata can establish operation lifecycles and total reserved slots.
// A swap of two valid completed receipts also needs the commitments below.
function replay(records) {
  const operations = new Map();
  let reserved = 0;
  for (const [i, record] of records.entries()) {
    const {id, kind, delta} = record;
    if (kind === HOLD) {
      assert.equal(id, BigInt(operations.size + 1), 'nonconsecutive hold');
      assert.ok([-1, 1, 3].includes(delta), 'invalid hold quota');
      operations.set(id, {hold: record, retries: [], finish: null});
    } else {
      const row = operations.get(id);
      assert.ok(row, 'operation without a hold');
      assert.equal(row.finish, null, 'operation already closed');
      if (kind === RETRY) {
        assert.equal(delta, 0, 'retry changed a reservation');
        row.retries.push(record);
      } else {
        assert.ok(kind === PAID || kind === DECLINED, 'unknown Funds action');
        assert.equal(delta, -1, 'wrong swap completion quota');
        if (kind === DECLINED) {
          assert.equal(row.hold.delta, 1, 'settlements cannot decline');
          assert.equal(row.retries.length, 0, 'decline after ambiguous attempt');
        }
        row.finish = record;
      }
    }
    reserved += delta;
    const ceiling = kind === RETRY ? 250_000 - 60_002 : 250_000;
    assert.ok(reserved >= 0 && i + 1 + reserved <= ceiling, 'quota out of bounds');
  }
  return {operations, reserved};
}

// Encode Hold, Retry and Finish in Postcard order. The journal only keeps
// the most recent attempt timestamp, so require at most one retry per ID.
function commitments(c, p, route, {hold, retries, finish}) {
  const {owner, execution, generation, gross, leg} = route;
  const fund = leg === 'fund', refund = leg === 'refund';
  const key = refund ? [nat(0), blob(owner), nat(generation)] : [nat(fund ? 6 : 7), blob(owner)];
  const flow = [nat(refund ? 0 : 1), nat(execution)];
  const ledger = fund ? c.token : c.icp;
  const from = fund ? [] : sub('swap', owner);
  const to = refund ? owner : c.governance;
  const dest = fund ? sub('stake', owner) : [];
  const fee = fund ? c.token_fee : c.icp_fee;
  const memo = Buffer.alloc(16);
  memo.write('Civic-v1');
  memo.writeBigUInt64BE(p.id, 8);
  for (const [field, expected] of Object.entries({sender: c.swap, ledger, from, to, sub: dest, memo})) {
    assert.deepEqual(bytes(p[field]), bytes(expected), 'wrong ' + field);
  }
  assert.equal(p.fee, fee);
  assert.equal(p.gross, gross);
  assert.equal(hold.delta, refund ? 1 : fund ? 3 : -1, 'wrong quota for payment route');
  const config = networkBytes(c);
  function check({payload}, command, kind) {
    const digest = createHash('sha256').update('civic/action/v1\0')
      .update(payload.subarray(4, 18)).update(Buffer.concat(command)).digest();
    assert.deepEqual(payload.subarray(18), digest, 'wrong ' + kind + ' commitment for ' + p.id);
  }
  check(hold, [nat(0), nat(p.id), ...flow, blob(c.swap), ...config, ...key, blob(ledger),
    blob(from), blob(to), blob(dest), nat(gross), nat(fee), nat((1n << 64n) - 1n),
    nat(0), nat(p.created_at_time)], 'hold');
  assert.equal(p.attempts, retries.length + 1, 'attempt count');
  assert.ok(retries.length <= 1, 'fixture cannot reconstruct intermediate timestamps');
  if (retries.length) {
    const age = p.last_attempt - p.created_at_time;
    assert.ok(age >= 300_000_000_000n && age < 23n * 3600_000_000_000n);
    check(retries[0], [nat(1), nat(p.id), nat(p.last_attempt)], 'retry');
  } else assert.equal(p.last_attempt, p.created_at_time);
  assert.equal(p.block !== null, finish?.kind === PAID, 'journal receipt mismatch');
  assert.equal(p.failed, finish?.kind === DECLINED, 'journal decline mismatch');
  if (finish) {
    const block = p.failed ? [nat(0)] : [nat(1), nat(p.block.some)];
    check(finish, [nat(2), nat(p.id), ...key, ...flow, ...block], 'finish');
  }
}

function compare(c, records, routes, journal, expected) {
  const {operations, reserved} = replay(records);
  assert.equal(operations.size, routes.size, 'unexpected operation count');
  assert.equal(operations.size, journal.length, 'incomplete journal');
  assert.equal(reserved, expected.reserved, 'incorrect outstanding reservations');
  const receipts = new Set(), funded = new Map();
  for (const p of journal) {
    const row = operations.get(p.id);
    const route = routes.get(p.id);
    assert.ok(row && route, 'unrecognized journal ID');
    commitments(c, p, route, row);
    if (route.leg === 'fund' && row.finish) funded.set(route.execution, row.finish);
    if (route.leg === 'sweep') {
      const prerequisite = funded.get(route.execution);
      assert.ok(prerequisite && records.indexOf(prerequisite) < records.indexOf(row.hold),
        'sweep preceded its own funding receipt');
      funded.delete(route.execution);
    }
    if (p.block !== null) {
      const pair = bytes(p.ledger).toString('hex') + '/' + p.block.some;
      assert.ok(!receipts.has(pair), 'reused ledger receipt');
      receipts.add(pair);
    }
  }
  assert.equal(receipts.size, expected.paid);
  assert.equal(records.length, expected.records);
}

// Test the projection after verification, independently of certificate
// rejection. These edits include reordered completions and swapped blocks
// with all aggregate quotas and action counts preserved.
function controls(records, journal, routes, check) {
  const replace = (record, patch) => records.map(r => r === record ? {...r, ...patch} : r);
  const [a, b] = records.filter(r => r.kind === PAID);
  const retry = records.find(r => r.kind === RETRY);
  assert.throws(() => check(replace(b, {id: a.id})), /already closed/);
  assert.throws(() => check(replace(retry, {id: 0n})), /without a hold/);
  assert.throws(() => check(records.slice(0, -1)), /outstanding reservations/);
  assert.throws(() => check(replace(retry, {delta: -1})), /retry changed/);
  const sweep = records.find(r => r.kind === HOLD && routes.get(r.id).leg === 'sweep');
  const fund = records.find(r => r.kind === PAID && routes.get(r.id).leg === 'fund' &&
    routes.get(r.id).execution === routes.get(sweep.id).execution);
  const reordered = records.filter(r => r !== fund);
  reordered.splice(reordered.indexOf(sweep) + 1, 0, fund);
  assert.throws(() => check(reordered), /sweep preceded its own funding receipt/);
  const [first, second] = journal.filter(p => p.block !== null);
  const retimed = journal.map(p => p === first ? {...p, last_attempt: p.last_attempt + 1n} : p);
  assert.throws(() => check(records, retimed), /wrong retry commitment/);
  const switched = journal.map(p => p === first ? {...p, block: second.block} :
    p === second ? {...p, block: first.block} : p);
  assert.throws(() => check(records, switched), /wrong finish commitment/);
}

export async function checkFunds(env, image, routes, expected, previous) {
  const read = (...args) => env.call('swap', env.sender, ...args);
  await env.advance(2n);
  await env.pic.tick(6);
  const capacity = (await read('history_capacity', FUNDS)).some;
  const blocks = [], journal = [];
  while (BigInt(blocks.length) < capacity.written) {
    const page = await read('history_page', FUNDS, BigInt(blocks.length), 16);
    assert.equal(page.log_length, capacity.written);
    assert.ok(page.blocks.length > 0 && page.blocks.length <= 16);
    for (const {id, block} of page.blocks) {
      assert.equal(id, BigInt(blocks.length));
      blocks.push(block);
    }
  }
  const verify = await verifier(env, image, 'swap', FUNDS);
  assert.equal(BigInt(blocks.length), capacity.written);
  const hash = await verify(blocks, (await read('certified_tip', FUNDS)).some);
  if (previous) {
    const next = blocks[previous.length].header.context;
    assert.deepEqual(Uint8Array.from(next.phash.some), previous.hash, 'certified prefix changed');
  }
  const records = blocks.map(decode);
  assert.equal(capacity.reserved, BigInt(expected.reserved));
  assert.equal(capacity.remaining, 250_000n - capacity.reserved - capacity.written);
  // A deliberately small page exercises both full pages and the final cursor.
  for (;;) {
    const page = await read('payments', BigInt(journal.length + 1), 3);
    if (!page.length) break;
    assert.ok(page.length <= 3);
    for (const p of page) {
      assert.equal(p.id, BigInt(journal.length + 1));
      journal.push(p);
      assert.ok(journal.length <= routes.size);
    }
  }
  const check = (entries, payments = journal) => compare(env.config, entries, routes, payments, expected);
  check(records);
  if (env.config.index) {
    for (const index of [null,env.config.root]) {
      assert.throws(() => compare({...env.config,index},records,routes,journal,expected),
        /wrong hold commitment/);
    }
  }
  if (!expected.reserved) controls(records, journal, routes, check);
  return {length: blocks.length, hash};
}
