// V3 framing and witness paths follow cdk-rsx-rechain 0.1.5,
// docs/verify-history.md. The agent checks the signature and time window.
import {createHash} from 'node:crypto';
import {Cbor, Certificate, lookup_path, lookupResultToBuffer, reconstruct} from '@icp-sdk/core/agent';
import {blake3} from '@noble/hashes/blake3';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function requireThat(condition, code) {
  if (!condition) throw new Error(code);
}
const equal = (a, b) => a != null && b != null && Buffer.from(a).equals(Buffer.from(b));
const chain = 0;
const maxRecords = 4_000_000;

function uleb(value) {
  const out = [];
  while (value > 127n) {
    out.push(128 + Number(value & 127n));
    value >>= 7n;
  }
  return Uint8Array.of(...out, Number(value));
}

export function decoder(image) {
  // Bound raw responses before invoking the pinned generated Wire decoder.
  return (name, bytes) => {
    requireThat(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 65_536, 'invalid frame');
    try {
      return image.wire[name].decodeResponse(bytes);
    } catch {
      throw new Error('invalid Wire response');
    }
  };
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

function headerEncoder(image) {
  const {methods, types} = image.descriptor;
  const field = (ref, name) => types[ref.name].fields.find(f => f.name === name).value;
  const page = methods.find(m => m.name === 'history_page').response.items[0].ok;
  const header = field(field(field(page, 'blocks').item, 'block'), 'header');
  const codec = image.createPayloadCodec({
    schema: {k: 'extension-tuple', items: [header], extensions: []},
    bytes: 16_384, depth: 32, nodes: 16_384,
  }, types);
  return value => {
    const frame = codec.encode([value]);
    requireThat(frame.at(-1) === 0, 'unknown header extensions');
    return frame.subarray(0, -1);
  };
}

export function pageVerifier(image, source, decode) {
  const canonical = headerEncoder(image);
  const pool = source.toUint8Array();
  const zero = Buffer.alloc(32);
  // A page is stored only after its LAST block has the known hash. The
  // authenticated parent of its first block anchors the preceding page.
  return (bytes, revision, start, end, expected, ancestor) => {
    const page = decode('history_page', bytes).ok;
    requireThat(page?.chain === chain && page.log_length === BigInt(revision), 'wrong revision');
    requireThat(page.blocks.length === end - start, 'incomplete page');
    for (let i = end - 1; i >= start; --i) {
      const {id, block} = page.blocks[i - start];
      const {header, disclosure, payload_commitment} = block;
      const c = header.context;
      requireThat(id === BigInt(i) && c.index === id, 'wrong block index');
      requireThat(equal(c.source, pool) && c.chain === chain && equal(c.genesis, Buffer.alloc(32, 0x51)),
        'wrong pool domain');
      const contract = c.contract;
      requireThat(header.format === 3 && header.read_policy.length === 0 && c.blinding_epoch === 0n &&
        equal(contract.schema_id, Buffer.alloc(32, 1)) && equal(contract.record_hook_id, Buffer.alloc(32, 2)) &&
        equal(contract.read_hook_id, Buffer.alloc(32, 3)) && contract.commitment.tag === 'Public',
        'unsupported record contract');
      requireThat(disclosure.tag === 'Original', 'missing original');
      const {payload, opening} = disclosure.value;
      requireThat(payload.length > 0 && payload.length <= 2048 && equal(opening, zero), 'invalid original');
      const length = Buffer.alloc(8);
      length.writeBigUInt64LE(BigInt(payload.length));
      const body = blake3(Buffer.concat([Buffer.from('rechain/body-commitment/v3\0'), zero, length, payload]));
      requireThat(equal(body, payload_commitment), 'changed payload');
      const digest = blake3(Buffer.concat([Buffer.from('rechain/header-chain/v3\0'), canonical(header), body]));
      requireThat(equal(digest, expected), 'broken link');
      if (ancestor?.revision === i + 1) {
        requireThat(equal(digest, Buffer.from(ancestor.tip, 'hex')), 'not an extension');
      }
      requireThat(i === 0 ? c.phash === null : c.phash?.some?.length === 32, 'invalid parent');
      expected = c.phash?.some ?? null;
    }
    return expected;
  };
}
