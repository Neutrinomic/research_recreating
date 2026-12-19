import {isDeepStrictEqual} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';

const bytes = principal => Buffer.from(Principal.fromText(principal).toUint8Array()).toString('hex');
const unwrap = value => {
  const fields = new Map(value.Map);
  if (fields.size !== value.Map.length) throw Error('repeated field');
  return fields;
};

// Diagnostic only. Neither classification permits a cleanup or resume.
// Recognize a single new direct transfer to the pool from the approved test
// donor with an exact balance increase and no other changed projection.
export function classifyDrift(before, after, pool, donor) {
  const unknown = {kind: 'unexplained'};
  if (!donor || donor === pool) return unknown;
  try {
    for (const [asset, previous] of before.custody.entries()) {
      const current = after.custody[asset];
      if (current.blocks.length !== previous.blocks.length + 1) continue;
      const item = current.blocks.at(-1);
      const envelope = unwrap(item.block);
      const tx = unwrap(envelope.get('tx'));
      if (item.id.nat !== String(previous.blocks.length)
          || envelope.get('btype').Text !== '1xfer' || tx.get('op').Text !== 'xfer'
          || tx.has('memo') || tx.has('spender')
          || !isDeepStrictEqual(tx.get('to').Array, [{Blob: {bytes: bytes(pool)}}])
          || !isDeepStrictEqual(tx.get('from').Array, [{Blob: {bytes: bytes(donor)}}])) return unknown;
      const amount = BigInt(tx.get('amt').Nat.nat);
      if (amount <= 0n) return unknown;
      const expected = structuredClone(before);
      const account = expected.custody[asset];
      account.balances[0].nat = String(BigInt(account.balances[0].nat) + amount);
      account.blocks.push(item);
      if (!isDeepStrictEqual(expected, after)) return unknown;
      return {kind: 'direct-inbound', asset, ledger: previous.ledger, block: item.id.nat, donor, amount: String(amount)};
    }
  } catch {
    // A malformed or incomplete observation cannot establish an inbound transfer.
  }
  return unknown;
}
