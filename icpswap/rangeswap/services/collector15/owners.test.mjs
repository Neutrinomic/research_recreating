import assert from 'node:assert/strict';
import test from 'node:test';
import {allocation, verifyAccounts} from './owners.mjs';

const bytes = n => Uint8Array.of(n);
const lp = bytes(1), trader = bytes(2), receiver = bytes(3), anon = bytes(4);
const viewer = bytes(5), spender = bytes(6), recipient = bytes(7);
function account(owner, rows = [], changes = {}) {
  const balances = {high:rows.at(-1)?.operation.status.id ?? 0n,
    available0:0n, available1:0n, reserved0:0n, reserved1:0n, ...changes};
  return {owner, balances, rows, renewals:[]};
}
function operation(transaction, id, op = 0, to = null) {
  return {transaction, operation:{status:{id}, op, position:op ? 1n : 0n,
    other:to && {some:to}}};
}
function receipt(transaction, owner, op, other = anon) {
  return {transaction, record:{owner, route:6, decision:7,
    liquidity:{some:{op, position:1n, automatic:false, other}}}};
}
function empty(bound = true) {
  return {participants:[viewer, receiver], terms:{receiver:bound ? receiver : anon},
    positions:[], rows:[], open:[], accounts:[account(viewer), account(receiver)],
    health:{users:Number(bound)}};
}
function market(to = recipient) {
  return {
    participants:[lp, trader, receiver, viewer, spender, recipient], terms:{receiver},
    positions:[{id:1n, owner:to}],
    rows:[receipt(1, lp, 1), receipt(2, lp, 5, spender), receipt(3, spender, 6, to)],
    open:[{cursor:4, owner:trader}],
    accounts:[
      account(lp, [operation(1, 41n, 1), operation(2, 50n, 5, spender)]),
      account(trader, [operation(4, 1n)], {reserved0:100n}),
      account(receiver, [], {available0:11n, available1:2n}),
      account(viewer), account(spender, [operation(3, 1n, 6, to)]), account(recipient),
    ],
    health:{users:to === recipient || to === viewer ? 5 : 4},
  };
}
function observe(s) {
  const people = s.participants.map(p => ({toUint8Array:() => Uint8Array.from(p)}));
  const isAllocated = allocation({...s, people});
  verifyAccounts({...s, isAllocated});
  return isAllocated;
}

test('binding alone allocates one account even with no admissions or funds', () => {
  const s = empty();
  const held = observe(s);
  assert.equal(held(receiver), true);
  assert.equal(held(viewer), false);
  assert.equal(observe(empty(false))(receiver), false);
  s.accounts[1].balances.available1 = 2n;
  assert.equal(observe(s)(receiver), true);
  s.health.users = 0;
  assert.throws(() => observe(s), /account coverage/);
});

test('delegated transfer, open withdrawal and receiver credit each have their own owner', () => {
  const s = market();
  const before = structuredClone(s);
  const has = observe(s);
  assert.deepEqual(s.participants.map(has), [true, true, true, false, true, true]);
  assert.deepEqual(s, before);
  // The first withdrawal leaves the two-atom credit on the untouched side.
  s.rows.push({transaction:5, record:{route:5, owner:receiver, liquidity:null}});
  s.accounts[2] = account(receiver, [operation(5, 1n)], {available1:2n});
  assert.deepEqual(s.participants.map(observe(s)), [true, true, true, false, true, true]);
});

test('recipient equal to receiver, mover or existing account consumes no extra slot', () => {
  for (const to of [receiver, spender, lp, trader]) {
    const s = market(to);
    assert.deepEqual(s.participants.map(observe(s)), [true, true, true, false, true, false]);
    s.health.users++;
    assert.throws(() => observe(s), /account coverage/);
  }
});

test('an approval alone and a creator or observer alone grant no account', () => {
  const s = market();
  s.positions[0].owner = lp;
  s.rows.pop();
  s.accounts[4] = account(spender);
  s.health.users = 3;
  assert.deepEqual(s.participants.map(observe(s)), [true, true, true, false, false, false]);
  s.health.users++;
  assert.throws(() => observe(s), /account coverage/);
});

test('uses admission slots, keeps historical recipients and accepts repeated transfers', () => {
  const s = market();
  s.rows.push(receipt(5, recipient, 6, receiver));
  s.rows.reverse();
  s.positions[0].owner = receiver;
  s.accounts[5] = account(recipient, [operation(5, 40n, 6, receiver)]);
  assert.equal(observe(s)(recipient), true);
  s.positions[0].owner = recipient;
  assert.throws(() => observe(s), /live position/);
});

test('renewal rows do not advance the ordinary sequence or count a second user', () => {
  const s = empty();
  s.rows.push({transaction:1, record:{route:5, owner:receiver, liquidity:null}},
    {transaction:2, record:{route:7, owner:receiver, liquidity:null}});
  s.accounts[1] = account(receiver, [operation(1, 42n)]);
  s.accounts[1].renewals.push(operation(2, 1n));
  assert.equal(observe(s)(receiver), true);
  s.accounts[1].balances.high = 1n;
  assert.throws(() => observe(s), /high watermark/);
  s.accounts[1].balances.high = 42n;
  s.accounts[1].renewals.pop();
  assert.throws(() => observe(s), /renewal receipt count/);
});

test('missing, repeated, changed and invalid principals cannot cover a matching user count', () => {
  for (const [change, reason] of [
    [s => s.participants.splice(2, 1), /bound receiver/],
    [s => s.participants.pop(), /position recipient/],
    [s => s.participants.shift(), /request owner/],
    [s => s.participants.splice(1, 1), /request owner/],
    [s => s.participants.push(Uint8Array.from(receiver)), /duplicate participant/],
    [s => s.accounts.pop(), /participant coverage/],
    [s => s.accounts[2] = s.accounts[3], /repeated account/],
    [s => s.accounts[2].owner = bytes(9), /unexpected/],
    [s => s.participants.push(anon), /anonymous/],
    [s => s.terms.receiver = [], /principal/],
    [s => s.terms.receiver = [259], /byte/],
    [s => s.terms.receiver = new Uint8Array(30), /principal/],
    [s => s.terms.receiver = viewer, /credit without/],
  ]) {
    const s = structuredClone(market());
    change(s);
    assert.throws(() => observe(s), reason);
  }
});

test('refuses credits, reservations and high watermarks without supporting history', () => {
  for (const [index, field] of [[5,'available1'], [3,'available0'], [2,'reserved0'],
    [2,'reserved1'], [2,'high'], [5,'high']]) {
    const s = market();
    s.accounts[index].balances[field]++;
    assert.throws(() => observe(s), /credit without|reserve without|high watermark/);
  }
  const s = market();
  s.accounts[2].renewals.push(operation(5, 1n));
  assert.throws(() => observe(s), /renewal without/);
});

test('matches the archive beneficiary to live ownership and the private transfer record', () => {
  for (const [change, reason] of [
    [s => s.rows[2].record.liquidity.some.other = anon, /anonymous/],
    [s => s.rows[2].record.liquidity.some.other = viewer, /live position/],
    [s => s.rows[2].record.decision = 4, /ownership receipt/],
    [s => s.rows[2].record.liquidity = null, /archive route/],
    [s => s.rows[2].record.route = 5, /archive route/],
    [s => s.accounts[4].rows[0].operation.op = 5, /transfer operation/],
    [s => s.accounts[4].rows[0].operation.other.some = viewer, /transfer owner/],
    [s => s.accounts[4].rows[0].operation.position++, /transfer owner/],
    [s => s.accounts[4].rows.pop(), /receipt count/],
    [s => s.positions[0].owner = spender, /live position/],
    [s => s.positions.push(s.positions[0]), /duplicate live/],
    [s => s.rows.push(s.rows[2]), /duplicate transfer/],
  ]) {
    const s = structuredClone(market());
    change(s);
    assert.throws(() => observe(s), reason);
  }
});
