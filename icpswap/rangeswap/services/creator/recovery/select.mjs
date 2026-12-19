import {check, u64} from '../../receipts/certified.mjs';

const STAGE = 1, PULL = 2, WITHDRAW = 3;
const positive = n => u64(n) && n > 0n;

function principal(p) {
  const bytes = p.toUint8Array();
  check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 29 &&
    !p.isAnonymous(), 'Invalid manager payment principal');
  return Buffer.from(bytes);
}

function value(v, tag) {
  if (v && Object.hasOwn(v, tag) && Object.keys(v).length === 1) return v[tag];
}

function blob(v, expected) {
  const bytes = value(v, 'Blob');
  return bytes instanceof Uint8Array && expected.equals(bytes);
}

function account(v, expected) {
  const parts = value(v, 'Array');
  return Array.isArray(parts) && parts.length === expected.length &&
    expected.every((bytes, i) => blob(parts[i], bytes));
}

// Use the original pending manager receipt, including its registry-wide
// ticket and dispatch timestamp. The caller pins the manager ledger in scan().
export function selector({owner, registry, receipt}) {
  const {kind, id, ticket, amount, fee, created, expires} = receipt;
  check([STAGE, PULL, WITHDRAW].includes(kind) && receipt.state === 1 && receipt.block === null &&
    positive(id) && positive(ticket), 'Expected a pending manager payment');
  check(u64(created) && u64(expires) && expires > created && expires - created <= 3_600_000_000_000n,
    'Invalid manager payment time');
  check(positive(amount) && u64(fee) && (kind === WITHDRAW || amount <= 1_000_000_000_000n),
    'Invalid manager amount or fee');
  const pull = kind === PULL;
  const gross = pull ? amount + fee : amount;
  const net = gross - fee;
  check(u64(gross) && net > 0n && (receipt.gross === undefined || receipt.gross === gross) &&
    (receipt.net === undefined || receipt.net === net), 'Inconsistent manager payment totals');

  const wallet = principal(owner), vault = principal(registry);
  check(!wallet.equals(vault), 'Manager payment needs a distinct owner');
  const from = [pull ? wallet : vault], to = [kind === WITHDRAW ? wallet : vault];
  if (kind === STAGE) {
    const staged = Buffer.alloc(32);
    staged[0] = wallet.length;
    staged.set(wallet, 1);
    from.push(staged);
  }
  const memo = Buffer.alloc(24);
  memo.write('rsxreg01');
  memo.writeBigUInt64BE(ticket, 8);
  memo.writeBigUInt64BE(id, 16);

  // Match src/ledger.rs Receipt::verify_page. The ledger may omit btype.
  // The block's timestamp may differ from the transfer's created_at_time.
  return fields => {
    const time = value(fields?.ts, 'Nat');
    if (typeof time !== 'bigint' || time < 0n || Object.hasOwn(fields, 'fee') ||
        (Object.hasOwn(fields, 'btype') && value(fields.btype, 'Text') !== (pull ? '2xfer' : '1xfer'))) {
      return false;
    }
    const entries = value(fields.tx, 'Map');
    if (!Array.isArray(entries) || entries.length !== (pull ? 8 : 7)) return false;
    const tx = Object.create(null);
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' ||
          Object.hasOwn(tx, pair[0])) return false;
      tx[pair[0]] = pair[1];
    }
    return value(tx.op, 'Text') === 'xfer' && value(tx.amt, 'Nat') === net &&
      value(tx.fee, 'Nat') === fee && value(tx.ts, 'Nat') === created && blob(tx.memo, memo) &&
      account(tx.from, from) && account(tx.to, to) && (!pull || account(tx.spender, [vault]));
  };
}
