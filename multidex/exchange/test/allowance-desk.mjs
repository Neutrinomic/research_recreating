// The local desk supplies the authenticated caller's receipt and pinned
// ledger. A browser can request a read or confirm one reduction to zero.
import {account, memo, nowNs, spender} from './ledgers.mjs';

export async function allowanceAction({who, tx, peer, canisterId, pic, expected}) {
  const unavailable = code => ({code, allowance: 0n, expires: 0n});
  if (tx?.kind !== 1 || ![5, 6, 7].includes(tx.status)) return unavailable(13);
  if (!peer || tx.asset !== peer.asset || tx.fee !== peer.fee ||
      typeof tx.key !== 'bigint' || tx.key <= 0n || tx.key >= (1n << 64n) ||
      typeof tx.amount !== 'bigint' || tx.amount <= 0n ||
      typeof tx.expires !== 'bigint' || tx.expires <= 0n) return unavailable(2);

  // Neither the owner account nor either part of the spender address comes
  // from the form. Use the same address for the read and the signed update.
  const target = spender(canisterId, tx.key);
  const read = async () => {
    const {allowance, expires_at} = await peer.actor.icrc2_allowance({
      account: account(who), spender: target,
    });
    return {allowance, expires: expires_at[0] ?? 0n};
  };
  const live = await read();
  if (expected === undefined) return {code: 0, ...live};
  if (live.allowance === 0n || live.allowance !== expected ||
      live.allowance !== tx.amount + tx.fee || live.expires !== tx.expires) {
    return {code: 10, ...live};
  }
  if (await peer.actor.icrc1_fee() !== tx.fee) return {code: 2, ...live};
  const created = await nowNs(pic);
  if (created >= tx.expires) return {code: 12, ...live};

  // Preserve the original deadline even if delivery is delayed. The ledger
  // atomically compares the reviewed amount and explicit fee at execution.
  // A lost response must lead to a new inspection, never an automatic retry.
  const result = await peer.as(who).icrc2_approve({
    from_subaccount: [], spender: target, amount: 0n, expected_allowance: [expected],
    fee: [tx.fee], expires_at: [tx.expires], memo: [memo(tx.key)], created_at_time: [created],
  });
  const after = await read();
  if ('Ok' in result && after.allowance === 0n) return {code: 0, ...after};
  if ('Ok' in result || result.Err?.AllowanceChanged) return {code: 10, ...after};
  return {code: 11, ...after};
}
