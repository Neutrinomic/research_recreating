// Independent Postcard encoding of the immutable reducer input. This is
// deliberately separate from both the app and the SDK Wire codec.
import {lebEncode} from '@icp-sdk/core/candid';

export function networkBytes(c) {
  const ids = ['governance', 'root', 'swap', 'token', 'icp'];
  const numbers = ['opens', 'closes', 'pool', 'reserve', 'min_raise', 'min_buyers',
    'min_bid', 'max_bid', 'cap', 'icp_fee', 'token_fee'];
  const nat = n => lebEncode(BigInt(n));
  const blob = principal => {
    const bytes = principal.toUint8Array();
    return Buffer.concat([nat(bytes.length),bytes]);
  };
  const config = [...ids.map(k => blob(c[k])), nat(c.apps.length), ...c.apps.map(blob),
    ...numbers.map(k => nat(c[k]))];
  // Unindexed KEEP preserves the original bytes with no extra field.
  if (c.index) config.push(nat(1),blob(c.index));
  return config;
}
