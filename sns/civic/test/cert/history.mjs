// Rechain V3, per cdk-rsx-rechain 0.1.5 docs/verify-history.md.
// Trust the local deployment and its generated descriptor, never query-supplied pins.
import assert from 'node:assert/strict';
import {Cbor, Certificate, lookup_path, lookupResultToBuffer, reconstruct} from '@icp-sdk/core/agent';
import {lebEncode} from '@icp-sdk/core/candid';
import {blake3} from '@noble/hashes/blake3';

export const SWAP = 2;
const pins = {schema_id: 0xc1, record_hook_id: 0xc2, read_hook_id: 3};
const repeated = byte => new Uint8Array(32).fill(byte);

function makeHeaderCodec(image) {
  const {methods, types} = image.descriptor;
  const response = methods.find(m => m.name === 'history_page').response.items[0].ok;
  const field = (type, key) => types[type.name].fields.find(f => f.name === key).value;
  const serviceBlock = field(response, 'blocks').item;
  const header = field(field(serviceBlock, 'block'), 'header');
  return image.createPayloadCodec({
    schema: {k: 'extension-tuple', items: [header], extensions: []},
    bytes: 16_384, nodes: 16_384, depth: 32,
  }, types);
}

function checkBlock(codec, source, domain, index, parent, {header, disclosure, payload_commitment}) {
  const c = header.context;
  assert.equal(header.format, 3);
  assert.equal(header.read_policy.length, 0);
  assert.deepEqual(Uint8Array.from(c.source), source.toUint8Array(), 'wrong source');
  assert.deepEqual(Uint8Array.from(c.genesis), repeated(0x90 + domain), 'wrong genesis');
  assert.equal(c.chain, domain);
  assert.equal(c.index, BigInt(index));
  if (index === 0) assert.equal(c.phash, null);
  else assert.deepEqual(Uint8Array.from(c.phash.some), parent, 'broken parent link');
  for (const [key, pin] of Object.entries(pins)) {
    assert.deepEqual(Uint8Array.from(c.contract[key]), repeated(pin), 'wrong ' + key);
  }
  assert.equal(c.contract.commitment.tag, 'Public');
  assert.equal(c.blinding_epoch, 0n);
  assert.equal(disclosure.tag, 'Original');
  const {opening, payload} = disclosure.value;
  assert.deepEqual(Uint8Array.from(opening), repeated(0));
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(payload.length));
  const commitment = blake3(Buffer.concat([
    Buffer.from('rechain/body-commitment/v3\0'), Uint8Array.from(opening), size, payload,
  ]));
  assert.deepEqual(Uint8Array.from(payload_commitment), commitment, 'body commitment mismatch');

  // V3 hashes only the fixed header, without Wire's empty message extensions.
  const frame = codec.encode([header]);
  assert.equal(frame.at(-1), 0);
  return blake3(Buffer.concat([
    Buffer.from('rechain/header-chain/v3\0'), frame.subarray(0, -1), commitment,
  ]));
}

// Only the CLI's fresh, single-subnet PocketIC instance supplies this test key and clock.
export async function verifier({pic, config}, image, role = 'swap', domain = SWAP) {
  const canisterId = config[role];
  const rootKey = new Uint8Array(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId)));
  const codec = makeHeaderCodec(image);
  return async (blocks, proof, start = 0) => {
    assert.ok(blocks.length > 0);
    assert.ok(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(start + blocks.length));
    // At a nonzero start the certified terminal hash authenticates this
    // suffix and its first parent pointer. Earlier blocks remain unopened.
    let hash = null;
    if (start > 0) {
      hash = Uint8Array.from(blocks[0].header.context.phash.some);
      assert.equal(hash.length, 32);
    }
    for (const [i, block] of blocks.entries()) hash = checkBlock(codec, canisterId, domain, start + i, hash, block);
    const now = await pic.getTime();
    const certificate = await Certificate.create({
      rootKey, principal: {canisterId}, certificate: proof.certificate,
      agent: {
        getTimeDiffMsecs: () => now - Date.now(),
        hasSyncedTime: () => true,
        syncTime: async () => assert.fail('unexpected clock reset'),
      },
    });
    const data = certificate.lookup_path(['canister', canisterId.toUint8Array(), 'certified_data']);
    const witness = Cbor.decode(proof.hash_tree);
    assert.deepEqual(await reconstruct(witness), lookupResultToBuffer(data), 'witness root mismatch');
    const leaf = key => lookupResultToBuffer(lookup_path(['rechain', 'chains', Uint8Array.of(domain), key], witness));
    const index = BigInt(start + blocks.length - 1);
    assert.deepEqual(leaf('state'), Uint8Array.of(2));
    assert.deepEqual(leaf('last_block_index'), lebEncode(index), 'certified index mismatch');
    assert.deepEqual(leaf('last_block_hash'), hash, 'certified hash mismatch');
    assert.equal(proof.tips.length, 1);
    const [{chain, tip}] = proof.tips;
    assert.equal(chain, domain);
    assert.equal(tip.tag, 'Tip');
    assert.equal(tip.value.index, index);
    assert.deepEqual(Uint8Array.from(tip.value.hash), hash, 'reported hash mismatch');
    return hash;
  };
}

// Rebuild the public capacity projection from the original records at a
// quiescent checkpoint. No private commands or external calls are replayed.
export async function checkClosedHistories(env, image, domains) {
  await env.advance(2n);
  await env.pic.tick(6);
  for (const [role, domain] of domains) {
    const read = (...args) => env.call(role, env.sender, ...args);
    const capacity = (await read('history_capacity',domain)).some;
    const limit = domain === 1 ? 2_100_000n : 250_000n;
    const blocks = [];
    let pending = 0n;
    while (BigInt(blocks.length) < capacity.written) {
      const page = await read('history_page',domain,BigInt(blocks.length),16);
      assert.equal(page.log_length, capacity.written);
      assert.ok(page.blocks.length > 0 && page.blocks.length <= 16);
      for (const {id,block} of page.blocks) {
        assert.equal(id, BigInt(blocks.length));
        const payload = Buffer.from(block.disclosure.value.payload);
        assert.equal(payload.length, 50);
        assert.equal(payload.toString('hex',0,4),'43495601');
        assert.equal(payload[4],domain);
        pending += BigInt(payload.readInt32BE(14));
        assert.ok(pending >= 0n && id + 1n + pending <= limit);
        blocks.push(block);
      }
    }
    const proof = (await read('certified_tip',domain)).some;
    const verify = await verifier(env, image, role, domain);
    await verify(blocks,proof);
    assert.equal(capacity.written,BigInt(blocks.length));
    assert.equal(capacity.reserved,pending);
    assert.equal(pending,0n,role + ' still holds history slots on chain ' + domain);
    assert.equal(capacity.remaining,limit-capacity.written);
  }
}
