// Exercise public history on an installed swap using verified local ICP escrow deposits.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lebEncode} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, UNIT} from './harness.mjs';
import {SWAP, verifier} from './cert/history.mjs';
export {args} from './harness.mjs';

// The installed reducer captures time in seconds in the same message as its record.
// Recreate the two Postcard command variants using the original fixture inputs.
function checkAction(block, config, buyer, amount) {
  const payload = Buffer.from(block.disclosure.value.payload);
  assert.equal(payload.length, 50, 'unexpected extra data in public history');
  assert.equal(payload.toString('hex', 0, 4), '43495601'); // CIV + version 1
  assert.equal(payload[4], SWAP);
  assert.equal(payload[5], buyer ? 2 : 15);
  assert.equal(payload.readBigUInt64BE(6), 0n);
  assert.equal(payload.readInt32BE(14), buyer ? 4 : 1);

  const now = block.header.context.committed_at_ns / 1_000_000_000n;
  const terms = ['opens', 'closes', 'min_bid', 'max_bid', 'min_raise', 'cap',
    'min_buyers', 'pool', 'icp_fee', 'token_fee'];
  const owner = buyer?.toUint8Array();
  const command = buyer
    ? [Uint8Array.of(1), lebEncode(BigInt(owner.length)), owner, lebEncode(4n), lebEncode(now), lebEncode(amount)]
    : [Uint8Array.of(14), ...terms.map(key => lebEncode(config[key])), lebEncode(now)];
  const digest = createHash('sha256').update('civic/action/v1\0')
    .update(payload.subarray(4, 18)).update(Buffer.concat(command)).digest();
  assert.deepEqual(payload.subarray(18), digest, 'record does not match the command');
}

async function snapshot(env, read, verify, count) {
  const {pic} = env;
  const stats = (await read('history_stats', SWAP)).some;
  assert.equal(stats.chain, SWAP);
  assert.equal(stats.recorded, true);
  assert.equal(stats.first_index, 0n);
  assert.equal(stats.next_index, BigInt(count));
  assert.equal(stats.local_records, BigInt(count));
  const blocks = [];
  const pageSize = 8;
  while (blocks.length < count) {
    const page = await read('history_page', SWAP, BigInt(blocks.length), pageSize);
    assert.equal(page.chain, SWAP);
    assert.equal(page.log_length, BigInt(count));
    assert.equal(page.blocks.length, Math.min(pageSize, count - blocks.length));
    for (const {id, block} of page.blocks) {
      assert.equal(id, BigInt(blocks.length));
      blocks.push(block);
    }
  }

  // Reactor publishes deferred tips. Bound the wait and require the exact verified index.
  let proof;
  for (let attempt = 0; attempt < 4; attempt++) {
    await pic.advanceTime(1001);
    await pic.tick(6);
    proof = (await read('certified_tip', SWAP))?.some;
    if (proof?.tips[0]?.tip.value?.index === BigInt(count - 1)) break;
  }
  assert.ok(proof?.certificate.length && proof.hash_tree.length);
  const hash = await verify(blocks, proof);
  assert.deepEqual(Uint8Array.from(stats.phash.some), hash, 'stats disagree with certified tip');
  return {blocks, proof, hash};
}

async function rejectChanges(verify, {blocks, proof, hash}) {
  const altered = structuredClone(blocks);
  altered[1].disclosure.value.payload[49] ^= 1;
  await assert.rejects(verify(altered, proof), /body commitment mismatch/);
  const relinked = structuredClone(blocks);
  relinked.at(-1).header.context.phash.some[0] ^= 1;
  await assert.rejects(verify(relinked, proof), /broken parent link/);
  const retagged = structuredClone(blocks);
  retagged[0].header.context.contract.record_hook_id[0] ^= 1;
  await assert.rejects(verify(retagged, proof), /wrong record_hook_id/);
  // A changed final header has no child link. Only the authenticated tip detects it.
  const retimed = structuredClone(blocks);
  retimed.at(-1).header.context.committed_at_ns += 1n;
  await assert.rejects(verify(retimed, proof), /certified hash mismatch/);
  const summary = structuredClone(proof);
  summary.tips[0].tip.value.hash[0] ^= 1;
  await assert.rejects(verify(blocks, summary), /reported hash mismatch/);
  // Change a leaf inside its CBOR byte string, preserving the witness structure.
  const witness = structuredClone(proof);
  const offset = Buffer.from(witness.hash_tree).indexOf(hash);
  assert.ok(offset >= 0);
  witness.hash_tree[offset] ^= 1;
  await assert.rejects(verify(blocks, witness), /witness root mismatch/);
}

export async function seed(ctx) {
  const env = await setup(ctx, {count: 8});
  const {buyers, outsider, config: c, call, balance, transfer} = env;
  const swap = (actor, ...args) => call('swap', actor, ...args);
  const read = (...args) => swap(Principal.anonymous(), ...args);
  const deposit = async (buyer, amount) => {
    const sub = await read('deposit_subaccount', buyer);
    await transfer(c.icp, buyer, c.swap, sub, amount);
    assert.equal(await balance(c.icp, c.swap, sub), amount);
    return sub;
  };
  const verify = await verifier(env, ctx.baseline);
  await swap(outsider, 'open_sale');
  const opening = await snapshot(env, read, verify, 1);
  checkAction(opening.blocks[0], c);
  const initial = await read('sale');
  assert.equal(initial.phase, 'Open');
  assert.equal(initial.raised, 0n);
  for (const size of [0, 17]) {
    await assert.rejects(read('history_page', SWAP, 0n, size), /page size must be/);
  }
  const rejectedEscrow = await deposit(outsider, c.min_bid - 1n);
  await assert.rejects(swap(outsider, 'confirm_bid'), /minimum/i);
  assert.equal(await balance(c.icp, c.swap, rejectedEscrow), c.min_bid - 1n);
  assert.deepEqual(await read('sale'), initial);
  assert.equal((await read('buyer', outsider)).accepted, 0n);
  const refused = await snapshot(env, read, verify, 1);
  assert.deepEqual(refused.hash, opening.hash);

  const amounts = buyers.map((_, i) => UNIT + BigInt(i));
  for (const [i, buyer] of buyers.entries()) {
    await deposit(buyer, amounts[i]);
    assert.equal(await swap(buyer, 'confirm_bid'), amounts[i]);
    assert.equal((await read('buyer', buyer)).accepted, amounts[i]);
  }
  // An idempotent retry may return a receipt, but only a new bid may append.
  assert.equal(await swap(buyers[0], 'confirm_bid'), amounts[0]);
  const final = await snapshot(env, read, verify, 1 + buyers.length);
  assert.deepEqual(final.blocks[0], opening.blocks[0]);
  assert.notDeepEqual(final.hash, opening.hash);
  for (const [i, buyer] of buyers.entries()) checkAction(final.blocks[i + 1], c, buyer, amounts[i]);
  assert.throws(() => checkAction(final.blocks[1], c, buyers[0], amounts[0] + 1n), /does not match/);
  assert.throws(() => checkAction(final.blocks[1], c, buyers[1], amounts[0]), /does not match/);
  await assert.rejects(verify(final.blocks, opening.proof), /certified index mismatch/);
  await rejectChanges(verify, final);
  const sale = await read('sale');
  assert.equal(sale.buyers, BigInt(buyers.length));
  assert.equal(sale.raised, amounts.reduce((total, amount) => total + amount));
  return {records: final.blocks.length, buyers: buyers.length, hash: Buffer.from(final.hash).toString('hex')};
}
