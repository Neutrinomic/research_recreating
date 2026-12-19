import {Principal} from '@icp-sdk/core/principal';
import {check, u64} from '../../receipts/certified.mjs';

// V5 retains the quotas and append-only rows in registry/book/memory/v3.
const PROTECTED = 16, SHARED = 5600, TOTAL = 1024 * PROTECTED + SHARED;
const PREFIX = Buffer.from('rsxext01');
const SECOND = 1_000_000_000n;

function principal(p, name) {
  const bytes = p.toUint8Array();
  check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 29 &&
    !p.isAnonymous() && p.toText() === name, 'Invalid exit principal');
  return Buffer.from(bytes);
}

function value(v, tag) {
  if (v && Object.hasOwn(v, tag) && Object.keys(v).length === 1) return v[tag];
}

function account(v, expected) {
  const parts = value(v, 'Array');
  if (!Array.isArray(parts) || parts.length !== 1) return false;
  const bytes = value(parts[0], 'Blob');
  return bytes instanceof Uint8Array && expected.equals(bytes);
}

// The caller binds the manager ledger in scan(). The owner can see the
// sequence but only reconcile_exit can check the original global ordinal.
export function selector({owner, registry, receipt}) {
  const {sequence, revision, gross, fee, net, anchor, created, expires} = receipt;
  check(receipt.status === 'pending' && receipt.block === null && receipt.resolved === 0n &&
    Number.isInteger(sequence) && sequence >= 1 && sequence <= PROTECTED + SHARED &&
    Number.isInteger(revision) && revision >= 1 && revision <= 65535, 'Expected a pending exit');
  check(u64(gross) && u64(fee) && gross > fee && net === gross - fee, 'Invalid exit amount or fee');
  const delay = sequence === 1 ? 60n : sequence <= PROTECTED ? 900n : 86400n;
  check(u64(anchor) && u64(created) && u64(expires) && created >= anchor + delay * SECOND &&
    expires > created && expires - created <= 300n * SECOND, 'Invalid exit time');
  const wallet = principal(owner, receipt.owner);
  const vault = principal(registry, receipt.registry);
  const ledger = principal(Principal.fromText(receipt.ledger), receipt.ledger);
  check(receipt.destination === receipt.owner && !wallet.equals(vault) &&
    !ledger.equals(vault) && !ledger.equals(wallet), 'Invalid exit accounts');
  const seq = BigInt(sequence);
  // Every earlier sequence used an ordinal. Unused protected slots for
  // this owner cannot have been spent by any of the other funded wallets.
  const last = BigInt(TOTAL - Math.max(0, PROTECTED - sequence));

  // Match src/ledger.rs Receipt::verify_page. The ledger can omit btype,
  // and its block timestamp can differ from the transfer timestamp.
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
    const blob = value(tx.memo, 'Blob');
    if (!(blob instanceof Uint8Array) || blob.length !== 24) return false;
    const memo = Buffer.from(blob);
    const ordinal = memo.readBigUInt64BE(8);
    return PREFIX.equals(memo.subarray(0, 8)) && memo.readBigUInt64BE(16) === seq &&
      ordinal >= seq && ordinal <= last && value(tx.op, 'Text') === 'xfer' &&
      value(tx.amt, 'Nat') === net && value(tx.fee, 'Nat') === fee && value(tx.ts, 'Nat') === created &&
      account(tx.from, vault) && account(tx.to, wallet);
  };
}
