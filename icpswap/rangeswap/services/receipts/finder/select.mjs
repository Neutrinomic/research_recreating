import {check, u64} from '../certified.mjs';

// Keep the same typed values as src/ledger.rs Receipt::verify_page. A ledger
// may omit btype, but cannot supply an alternative transaction or fee layout.
function value(v, tag) {
  if (v && Object.hasOwn(v, tag) && Object.keys(v).length === 1) return v[tag];
}

function account(v, expected) {
  const parts = value(v, 'Array');
  return Array.isArray(parts) && parts.length === expected.length && expected.every((bytes, i) => {
    const blob = value(parts[i], 'Blob');
    return blob instanceof Uint8Array && bytes.equals(blob);
  });
}

function principal(p) {
  const bytes = p.toUint8Array();
  check(!p.isAnonymous() && bytes.length > 0 && bytes.length <= 29, 'Invalid receipt principal');
  return Buffer.from(bytes);
}

function renewalMemo(id, transaction) {
  // owner_activity numbers rows from one. payment_memo retains the old
  // low word position and stores the high word after the refusal count.
  check(u64(transaction) && transaction > 0n && transaction <= 0xffffffffn,
    'Expected the original renewal transaction');
  const slot = transaction - 1n;
  const memo = Buffer.alloc(24);
  memo.write('rsxswap1');
  memo.writeBigUInt64BE(id, 8);
  memo.writeUInt16BE(Number(slot & 0xffffn), 16);
  memo[18] = 1; // output
  memo[19] = 7; // renewal, first and only dispatch
  memo.writeUInt16BE(Number(slot >> 16n), 21);
  return memo;
}

const returnPrefix = Buffer.from('rsxback1');
function returnMemo(blob, kind, id) {
  const memo = Buffer.from(blob);
  if (!returnPrefix.equals(memo.subarray(0, 8)) || memo.readBigUInt64BE(16) !== id) return false;
  // src/recovery reserves 128 foreign slots, then 65,536 per pair ledger.
  // The owner's status omits the exact slot. Only the pool can verify it.
  const slot = memo.readBigUInt64BE(8);
  return kind === 'foreign' ? slot < 128n : slot >= 128n && slot < 128n + 2n * 65_536n;
}

// A match is a candidate for owner review. The pool must still reconstruct
// the original transfer, including its private dispatch timestamp.
export function selector({kind, id, owner, pool, gross, fee, expires, transaction, subaccount}) {
  check(['paired', 'foreign', 'renewal'].includes(kind), 'Invalid receipt kind');
  check(u64(id) && id > 0n && u64(gross) && u64(fee) && gross > fee && u64(expires) && expires > 0n,
    'Invalid receipt terms');
  const wallet = principal(owner), vault = principal(pool);
  check(!wallet.equals(vault), 'Invalid receipt owner');
  const renewal = kind === 'renewal';
  const from = [vault], to = [wallet];
  const memo = renewal ? renewalMemo(id, transaction) : null;
  if (renewal) {
    check(subaccount instanceof Uint8Array && !subaccount.length, 'Expected owner default account');
  } else {
    const staged = Buffer.alloc(32);
    staged[0] = wallet.length;
    staged.set(wallet, 1);
    from.push(staged);
  }
  // Returns dispatch before expiry. Renewals have five minutes to be
  // admitted, but their reserved output can be sent after that deadline.
  const earliest = expires - (renewal ? 300n : 3600n) * 1_000_000_000n;
  return fields => {
    const blockTime = value(fields?.ts, 'Nat');
    if (typeof blockTime !== 'bigint' || blockTime < 0n || Object.hasOwn(fields, 'fee') ||
        (Object.hasOwn(fields, 'btype') && value(fields.btype, 'Text') !== '1xfer')) return false;
    const entries = value(fields.tx, 'Map');
    if (!Array.isArray(entries) || entries.length !== 7) return false;
    const tx = Object.create(null);
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' ||
          Object.hasOwn(tx, pair[0])) return false;
      tx[pair[0]] = pair[1];
    }
    const sent = value(tx.ts, 'Nat'), blob = value(tx.memo, 'Blob');
    return value(tx.op, 'Text') === 'xfer' && value(tx.amt, 'Nat') === gross - fee &&
      value(tx.fee, 'Nat') === fee && u64(sent) && sent >= earliest && (renewal || sent < expires) &&
      account(tx.from, from) && account(tx.to, to) && blob instanceof Uint8Array && blob.length === 24 &&
      (renewal ? memo.equals(blob) : returnMemo(blob, kind, id));
  };
}
