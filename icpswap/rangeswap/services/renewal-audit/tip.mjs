// V3 framing and witness paths follow cdk-rsx-rechain 0.1.5,
// docs/verify-history.md. The agent checks the signature and time window.
import {requireThat} from '../backup/verify.mjs';
import {Cbor, Certificate, lookup_path, lookupResultToBuffer, reconstruct} from '@icp-sdk/core/agent';


const equal = (a, b) => a != null && b != null && Buffer.from(a).equals(Buffer.from(b));
const chain = 0;
// C11 uses the previous verifier. Only the C12 chain grows by
// 131,072 renewal attempts times four records per attempt.
export const maxRecords = 4_524_288;

function uleb(value) {
  const out = [];
  while (value > 127n) {
    out.push(128 + Number(value & 127n));
    value >>= 7n;
  }
  return Uint8Array.of(...out, Number(value));
}

export async function certifiedTip({rootKey, source, decode}, bytes, observedAt) {
  const proof = decode('certified_tip', bytes).ok?.some;
  requireThat(proof?.tips.length === 1, 'missing proof');
  requireThat(Number.isSafeInteger(observedAt) && observedAt > 0, 'trusted clock required');
  const {tip, chain: claimed} = proof.tips[0];
  requireThat(claimed === chain && tip.tag === 'Tip', 'unpopulated chain');
  const {index, hash} = tip.value;
  requireThat(index >= 0n && index < BigInt(maxRecords) && hash.length === 32, 'unsupported tip');
  // observedAt is an external, trusted clock reading. During offline checks
  // it comes from the operator's pinned receipt, never from the stored CBOR.
  const certificate = await Certificate.create({
    certificate: proof.certificate, rootKey, principal: {canisterId: source},
    agent: {
      getTimeDiffMsecs: () => observedAt - Date.now(),
      hasSyncedTime: () => true,
      syncTime: async () => { throw new Error('no clock synchronization'); },
    },
  });
  const path = ['canister', source.toUint8Array(), 'certified_data'];
  const certified = lookupResultToBuffer(certificate.lookup_path(path));
  const tree = Cbor.decode(proof.hash_tree);
  requireThat(equal(await reconstruct(tree), certified), 'wrong witness');
  const leaf = key => lookupResultToBuffer(lookup_path(['rechain', 'chains', Uint8Array.of(chain), key], tree));
  requireThat(equal(leaf('state'), [2]) && equal(leaf('last_block_index'), uleb(index)) &&
    equal(leaf('last_block_hash'), hash), 'wrong tip summary');
  return {revision: Number(index + 1n), tip: Buffer.from(hash).toString('hex')};
}
