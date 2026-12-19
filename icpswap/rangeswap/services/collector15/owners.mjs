// The pool allocates an Account on admission, on receiver binding or on
// receipt of a position. A role, an approval or a balance query is not an
// allocation. Join the private feeds to the same immutable observation.
import assert from 'node:assert/strict';

const LIQUIDITY = 6, RENEWAL = 7, LP_DONE = 7;
const MINT = 1, TRANSFER = 6, ANONYMOUS = '04';
const observations = new WeakMap();

function key(bytes, allowAnonymous = false) {
  assert.ok((bytes instanceof Uint8Array || Array.isArray(bytes)) &&
    bytes.length > 0 && bytes.length <= 29, 'invalid account principal');
  for (const byte of bytes) assert.ok(Number.isInteger(byte) && byte >= 0 && byte <= 255,
    'invalid principal byte');
  const id = Buffer.from(bytes).toString('hex');
  if (!allowAnonymous) assert.notEqual(id, ANONYMOUS, 'anonymous account');
  return id;
}

// The observer has already checked the complete archive and open slot
// cover. Only ordinary withdrawals in fee hold may remain open here.
export function allocation({people, terms, positions, rows, open}) {
  const members = new Set(people.map(p => key(p.toUint8Array())));
  assert.equal(members.size, people.length, 'duplicate participant');
  const assigned = new Set(), transfers = new Map();
  const ordinary = new Map(), renewed = new Map();
  function assign(id, reason) {
    assert.ok(members.has(id), 'missing ' + reason);
    assigned.add(id);
  }
  function admit(id, counts) {
    assign(id, 'request owner');
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const receiver = key(terms.receiver, true);
  if (receiver !== ANONYMOUS) assign(receiver, 'bound receiver');
  const live = new Map(positions.map(p => [p.id, {owner:key(p.owner), slot:0}]));
  assert.equal(live.size, positions.length, 'duplicate live position');
  for (const {transaction, record} of rows) {
    const actor = key(record.owner);
    // Renewal slots require a prior ordinary request, verified separately
    // by ownerRenewals. Never advance the ordinary sequence for them.
    admit(actor, record.route === RENEWAL ? renewed : ordinary);
    const lp = record.liquidity?.some;
    assert.equal(!!lp, record.route === LIQUIDITY, 'liquidity archive route');
    if (!lp || (lp.op !== MINT && lp.op !== TRANSFER)) continue;
    assert.ok(record.decision === LP_DONE && !lp.automatic && lp.position > 0n,
      'invalid ownership receipt');
    let owner = actor;
    if (lp.op === TRANSFER) {
      // On a delegated transfer the transaction actor, prior owner and
      // beneficiary can be three different principals.
      owner = key(lp.other);
      assign(owner, 'position recipient');
      assert.ok(!transfers.has(transaction), 'duplicate transfer slot');
      transfers.set(transaction, {actor, owner, position:lp.position});
    }
    // Settlement order may differ from admission order. Retain every
    // recipient in assigned, including after another transfer or closure.
    const current = live.get(lp.position);
    if (current && transaction > current.slot) {
      current.slot = transaction;
      current.expected = owner;
    }
  }
  for (const item of open) admit(key(item.owner), ordinary);
  for (const {owner, expected} of live.values())
    assert.equal(owner, expected, 'live position differs from ownership receipts');
  const isAllocated = owner => assigned.has(key(owner));
  observations.set(isAllocated, {members, receiver, ordinary, renewed, transfers, users:assigned.size});
  return isAllocated;
}

export function verifyAccounts({accounts, health, isAllocated}) {
  const observation = observations.get(isAllocated);
  assert.ok(observation, 'missing account observation');
  const {members, receiver, ordinary, renewed, transfers, users} = observation;
  assert.equal(health.users, users, 'incomplete account coverage');
  assert.equal(accounts.length, members.size, 'incomplete participant coverage');
  const seen = new Set(), matched = new Set();
  for (const {owner, balances, rows, renewals} of accounts) {
    const id = key(owner);
    assert.ok(members.has(id) && !seen.has(id), 'unexpected or repeated account');
    seen.add(id);
    assert.equal(rows.length, ordinary.get(id) ?? 0, 'ordinary receipt count');
    assert.equal(balances.high, rows.at(-1)?.operation.status.id ?? 0n, 'owner high watermark');
    if (!rows.length) {
      assert.equal(renewals.length, 0, 'renewal without ordinary history');
      assert.deepEqual([balances.reserved0, balances.reserved1], [0n, 0n], 'reserve without request');
      if (id !== receiver) assert.deepEqual([balances.available0, balances.available1],
        [0n, 0n], 'credit without request or receiver binding');
    }
    assert.equal(renewals.length, renewed.get(id) ?? 0, 'renewal receipt count');
    for (const {transaction, operation} of rows) {
      const transfer = transfers.get(transaction);
      assert.equal(operation.op === TRANSFER, !!transfer, 'transfer operation mismatch');
      if (!transfer) continue;
      assert.ok(!matched.has(transaction), 'duplicate transfer operation');
      matched.add(transaction);
      assert.deepEqual([id, operation.position, key(operation.other?.some)],
        [transfer.actor, transfer.position, transfer.owner], 'transfer owner mismatch');
    }
  }
  assert.equal(matched.size, transfers.size, 'missing transfer operation');
}
