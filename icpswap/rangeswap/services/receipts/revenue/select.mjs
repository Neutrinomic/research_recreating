import {check, u64} from '../certified.mjs';

function principal(p) {
  const bytes = p?.toUint8Array?.();
  check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 29 &&
    !p.isAnonymous(), 'Invalid revenue principal');
  return Buffer.from(bytes);
}

function value(v, tag) {
  if (v && Object.hasOwn(v, tag) && Object.keys(v).length === 1) return v[tag];
}

function blob(v, expected) {
  const bytes = value(v, 'Blob');
  return bytes instanceof Uint8Array && expected.equals(bytes);
}

function defaultAccount(v, owner) {
  const parts = value(v, 'Array');
  return Array.isArray(parts) && parts.length === 1 && blob(parts[0], owner);
}

// The caller binds the ledger in scan(). Both services send from their
// own default account but assign IDs independently and use distinct memos.
export function selector({kind, service, recipient, id, gross, fee, net, created}) {
  check(kind === 'treasury' || kind === 'receiver', 'Invalid revenue kind');
  check(u64(id) && id > 0n && u64(created), 'Invalid revenue ID or dispatch time');
  check(u64(gross) && u64(fee) && gross > fee && net === gross - fee, 'Invalid revenue amounts');
  const from = principal(service), to = principal(recipient);
  check(!from.equals(to), 'Revenue recipient must differ from service');
  const memo = Buffer.alloc(24);
  if (kind === 'treasury') {
    memo.write('rsxtre01');
    memo.writeBigUInt64BE(id, 8);
    memo.writeBigUInt64BE(created, 16);
  } else {
    memo.write('rsx-fee-action-1');
    memo.writeBigUInt64BE(id, 16);
  }

  // Match src/ledger.rs Receipt::verify_page. The ledger may omit btype.
  // Block time and transaction created_at_time are independent fields.
  return fields => {
    const time = value(fields?.ts, 'Nat');
    if (typeof time !== 'bigint' || time < 0n || Object.hasOwn(fields, 'fee') ||
        (Object.hasOwn(fields, 'btype') && value(fields.btype, 'Text') !== '1xfer')) return false;
    const entries = value(fields.tx, 'Map');
    if (!Array.isArray(entries) || entries.length !== 7) return false;
    const tx = Object.create(null);
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' ||
          Object.hasOwn(tx, pair[0])) return false;
      tx[pair[0]] = pair[1];
    }
    return value(tx.op, 'Text') === 'xfer' && value(tx.amt, 'Nat') === net &&
      value(tx.fee, 'Nat') === fee && value(tx.ts, 'Nat') === created && blob(tx.memo, memo) &&
      defaultAccount(tx.from, from) && defaultAccount(tx.to, to);
  };
}
