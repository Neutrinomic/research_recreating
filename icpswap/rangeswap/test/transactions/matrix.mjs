// J20. Check a fresh pool at each actual completion, then match every
// exported payment to the peer ledgers independently of the pool.
import assert from 'node:assert/strict';
import {flow} from './matrix-flow.mjs';
export {args} from '../chunked.mjs';

const bytes = p => p.toUint8Array();
const amounts = (x, prefix) => [x[prefix + '0'], x[prefix + '1']];
const limbs = value => [value?.[0] ?? 0n, value?.[1] ?? 0n];
const pair = p => ({amount0: p.principal0, amount1: p.principal1});

function envelope(f, row, detail) {
  const {request: q, owner, entry, status: op} = row;
  assert.deepEqual(detail.owner, owner);
  assert.equal(detail.created, entry.created);
  assert.equal(detail.id, q.id);
  assert.equal(detail.fee0, q.fee0);
  assert.equal(detail.fee1, q.fee1);
  for (const key of ['id', 'route', 'zero_for_one', 'requested', 'minimum', 'partial', 'expires',
    'subaccount', 'decision', 'used', 'gross', 'fee', 'tick']) {
    assert.deepEqual(detail[key], op[key], key + ' on transaction ' + row.transaction);
  }
  const residual = [2, 3].includes(op.decision) ? op.requested - op.used : 0n;
  assert.equal(detail.residual, residual);
  assert.deepEqual({...detail.market.some}, row.after.market);
  if (q.op) checkPosition(f, row, detail.liquidity.some);
  else {
    assert.equal(detail.liquidity, null);
    assert.deepEqual([detail.route, detail.zero_for_one, detail.requested, detail.minimum,
      detail.partial, detail.expires, [...detail.subaccount]],
      [q.route, q.zero_for_one, q.amount, q.minimum, q.partial, q.expires, [...q.subaccount]]);
    if (q.route === 0) {
      assert.equal(op.decision, 2);
      assert.deepEqual([detail.funding.state, detail.output.state, detail.refund.state], [0, 0, 0]);
    } else if (q.route === 5 || q.route === 7) {
      assert.equal(detail.output.gross, q.amount);
    } else {
      const fee = q.zero_for_one ? q.fee0 : q.fee1;
      assert.equal(detail.funding.gross, q.amount + (q.route === 3 ? 0n : fee));
      if (op.decision === 2 || op.decision === 3) {
        assert.equal(detail.funding.net, detail.used + detail.residual);
        assert.equal(detail.refund.gross, detail.residual);
        assert.equal(detail.output.gross, detail.gross);
      }
    }
  }
  for (const [i, name] of ['funding', 'output', 'refund'].entries()) {
    const leg = detail[name], s = op[name];
    assert.deepEqual([leg.state, leg.gross, leg.fee, leg.block], [s.state, s.gross, s.fee, s.block]);
    assert.ok([0, 4, 5, 6].includes(leg.state));
    const paid = leg.state === 4;
    assert.equal(leg.net, paid ? s.gross - s.fee : 0n);
    assert.equal(leg.kept, i && [5, 6].includes(s.state) ? s.gross : 0n);
    assert.equal(leg.fee_refusals, q.route === 5 && i === 1 ? 1 : 0);
    const input = op.zero_for_one ? 0 : 1;
    const asset = q.op && i ? i - 1 : i === 1 && ![5, 7].includes(op.route) ? 1 - input : input;
    assert.equal(leg.asset, asset);
    if (s.state) assert.equal(leg.fee, asset ? q.fee1 : q.fee0);
    if (paid) {
      assert.ok(leg.sent_at >= detail.created);
      assert.equal(typeof leg.block.some, 'bigint');
      const memo = Buffer.alloc(24);
      memo.write('rsxswap1');
      memo.writeBigUInt64BE(op.id, 8);
      memo.writeUInt16BE((row.transaction - 1) & 0xffff, 16);
      memo[18] = i;
      memo[19] = op.route;
      memo[20] = leg.fee_refusals;
      memo.writeUInt16BE((row.transaction - 1) >>> 16, 21);
      assert.deepEqual(Buffer.from(leg.memo), memo);
    } else {
      assert.equal(leg.block, null);
      assert.equal(leg.memo.length, 0);
    }
  }
}

function checkPosition(f, row, lp) {
  const {request: q, entry, prior, position, status: op, before, after} = row;
  assert.equal(op.route, 6);
  assert.deepEqual([lp.op, lp.position, lp.order, lp.order_state, lp.automatic],
    [q.op, entry.position, entry.order, entry.order_state, q.op === 9]);
  assert.deepEqual([lp.lower, lp.upper, lp.limit, lp.order_arg, lp.other, lp.liquidity],
    [q.lower, q.upper, q.limit, q.order, q.other, limbs(q.liquidity)]);
  assert.deepEqual(amounts(lp, 'desired'), amounts(q, 'desired'));
  assert.deepEqual(amounts(lp, 'minimum'), amounts(q, 'minimum'));
  const c = lp.commit.some, p = prior ?? position;
  assert.deepEqual([c.owner, c.lower, c.upper, c.before, c.after],
    [p.owner, p.lower, p.upper, limbs(prior?.liquidity), position.liquidity]);
  const saved = position.id ? position : prior;
  assert.deepEqual([c.approval_version, c.limit, c.upper_order, c.placed],
    [saved.approval_version, saved.limit, saved.upper_order, saved.placed]);
  if (prior) assert.deepEqual({...c.value_before.some}, pair(prior));
  else assert.equal(c.value_before, null);
  assert.deepEqual(amounts(c, 'protocol'), after.protocol.map((v, i) => v - before.protocol[i]));
  const earned = [3, 4, 8, 9].includes(q.op);
  const burn = [4, 8, 9].includes(q.op);
  const add = q.op === 1 || q.op === 2;
  const legs = [op.output.gross, op.refund.gross];
  // The only partial burn in the fixture removes exactly half the LP.
  // Halving a floor and rounding down reproduces that half's floor.
  const principal = add ? amounts(q, 'desired').map((v, i) => v - legs[i])
    : burn ? amounts(prior, 'principal').map(v => position.id ? v / 2n : v) : [0n, 0n];
  const income = earned ? amounts(prior, 'income') : [0n, 0n];
  assert.deepEqual(amounts(c, 'principal'), principal);
  assert.deepEqual(amounts(c, 'income'), income);
  if (!add) assert.deepEqual(legs, principal.map((v, i) => v + income[i]));
  if (q.op === 6) {
    assert.notDeepEqual(c.owner, row.owner);
    assert.notDeepEqual(c.owner, lp.other);
    assert.deepEqual(lp.other, position.owner);
  }
  if (q.op >= 7) {
    const placement = f.originals.get(lp.order);
    assert.deepEqual([c.limit, c.upper_order, c.placed], [120, true, placement.position.placed]);
    assert.deepEqual({...c.order_input.some}, pair(placement.prior));
  } else assert.equal(c.order_input, null);
}

export async function ledgerEvidence(f, transactions) {
  const pool = bytes(f.pool), books = [];
  const seen = new Set();
  for (const token of f.ledgers) {
    const chain = await token.history();
    assert.equal(chain.log_length, BigInt(chain.blocks.length));
    books.push(chain.blocks.map(({id, block}, i) => {
      assert.equal(id, BigInt(i));
      return Object.fromEntries(Object.fromEntries(block.Map).tx.Map);
    }));
  }
  const account = (p, sub) => [{Blob: p}, ...(sub?.length ? [{Blob: Uint8Array.from(sub)}] : [])];
  for (const {record: r} of transactions) {
    for (const [i, leg] of [r.funding, r.output, r.refund].entries()) {
      if (leg.state !== 4) continue;
      const block = leg.block.some, key = leg.asset + '/' + block;
      assert.ok(!seen.has(key), 'duplicate receipt ' + key);
      seen.add(key);
      const tx = books[leg.asset][Number(block)];
      const staged = !i && [1, 3].includes(r.route);
      const delegated = !i && !staged;
      const sub = new Uint8Array(32);
      sub[0] = r.owner.length;
      sub.set(r.owner, 1);
      assert.deepEqual(tx.from.Array, delegated ? account(r.owner) : account(pool, staged ? sub : null));
      assert.deepEqual(tx.to.Array, i ? account(r.owner, r.subaccount) : account(pool));
      assert.deepEqual(tx.spender?.Array, delegated ? account(pool) : undefined);
      assert.deepEqual([tx.op.Text, tx.amt.Nat, tx.fee.Nat, tx.ts.Nat, [...tx.memo.Blob]],
        ['xfer', leg.net, leg.fee, leg.sent_at, [...leg.memo]]);
    }
  }
  // The only non-pool movements are wallet approvals and a transfer to
  // staging. Every ledger debit initiated by this pool must have a record.
  for (const [asset, book] of books.entries()) {
    for (const [block, tx] of book.entries()) {
      const caller = (tx.spender ?? tx.from).Array[0].Blob;
      const expected = tx.op.Text === 'xfer' && Buffer.from(caller).equals(Buffer.from(pool));
      assert.equal(seen.has(asset + '/' + block), expected);
    }
  }
}

export async function matrix(ctx) {
  const records = [];
  const f = await flow(ctx, async (f, completed) => {
    const page = await f.admin('get_pending_sync_data', null);
    const count = f.completed.length;
    assert.deepEqual({...page.state}, {
      pool: bytes(f.pool), creation: f.creation, ledger0: bytes(f.left.id), ledger1: bytes(f.right.id),
      legacy_end: 0, legacy_total: 0, scanned: 0, visible: count, completed: count,
      pending: count, acknowledged: 0, paused: false,
    });
    assert.deepEqual(page.rows.slice(0, records.length), records);
    assert.equal(page.rows.length, count);
    if (!completed) return;
    const event = page.rows.at(-1);
    assert.deepEqual([event.sequence, event.transaction], [count, completed.transaction]);
    envelope(f, completed, event.record);
    records.push(event);
  });
  assert.equal(new Set(records.map(e => e.transaction)).size, f.admitted.length);
  assert.ok(records.some(e => e.transaction !== e.sequence));
  const archive = await f.admin('read_transactions', {some: 0}, null);
  assert.deepEqual(archive.rows, records);
  assert.deepEqual(await f.admin('transaction_archive', 0, null), archive);
  assert.deepEqual(await f.admin('read_transactions', null, null), archive);
  await ledgerEvidence(f, records);
  return {...f, records};
}

export async function seed(ctx) {
  const f = await matrix(ctx);
  return f.records.length + ' immutable transactions in completion order, including all six trading routes and nine LP actions.';
}
