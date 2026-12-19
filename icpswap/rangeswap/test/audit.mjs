// Local, single-subnet PocketIC only. See cdk-rsx-rechain 0.1.5
// docs/verify-history.md for the V3 commitments and certificate paths.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Cbor, Certificate, lookup_path, lookupResultToBuffer, reconstruct} from '@icp-sdk/core/agent';
import {Principal} from '@icp-sdk/core/principal';
import {blake3} from '@noble/hashes/blake3';
import {alice, bob, intent, named, setup, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

const same = (left, right, reason) => assert.ok(left && right && Buffer.from(left).equals(Buffer.from(right)), reason);
const chainId = 0;
const pageSize = 8;
const temporaryController = named('temporary-auditor');
const limits = {bytes: 32_768, depth: 32, nodes: 32_768};

function frames({descriptor, createPayloadCodec}) {
  const {types, methods} = descriptor;
  const reply = name => methods.find(m => m.name === name).response.items[0];
  const field = (ref, key) => types[ref.name].fields.find(f => f.name === key).value;
  const row = field(reply('history_page').ok, 'blocks').item;
  const block = field(row, 'block');
  const encode = item => {
    const schema = {k: 'extension-tuple', items: [item], extensions: []};
    const codec = createPayloadCodec({...limits, schema}, types);
    return value => codec.encode([value]);
  };
  return {
    header: encode(field(block, 'header')), block: encode(block),
    meta: encode(reply('metadata')), balance: encode(reply('balances')), status: encode(reply('operation')),
  };
}

function checkLinks(encode, source, blocks) {
  let parent;
  for (const [index, record] of blocks.entries()) {
    const {header, disclosure} = record;
    const c = header.context;
    assert.equal(header.format, 3);
    assert.equal(header.read_policy.length, 0);
    same(c.source, source, 'foreign pool');
    same(c.genesis, Buffer.alloc(32, 0x51), 'wrong genesis');
    assert.equal(c.chain, chainId);
    assert.equal(c.index, BigInt(index), 'missing or repeated block');
    if (index === 0) assert.equal(c.phash, null);
    else same(c.phash?.some, parent, 'wrong parent');
    // PoolChain uses RecordContract::IDENTITY. Access is gated by the host.
    same(c.contract.schema_id, Buffer.alloc(32, 1), 'unrecognized schema');
    same(c.contract.record_hook_id, Buffer.alloc(32, 2), 'unrecognized recorder');
    same(c.contract.read_hook_id, Buffer.alloc(32, 3), 'unrecognized reader');
    assert.equal(c.contract.commitment.tag, 'Public');
    assert.equal(c.blinding_epoch, 0n);
    assert.equal(disclosure.tag, 'Original');
    const {opening, payload} = disclosure.value;
    same(opening, Buffer.alloc(32), 'unexpected opening');
    assert.ok(payload.length > 0 && payload.length <= 2048);
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(payload.length));
    const body = blake3(Buffer.concat([
      Buffer.from('rechain/body-commitment/v3\0'), Buffer.from(opening), length, payload,
    ]));
    same(record.payload_commitment, body, 'changed body');
    const bytes = encode.header(header);
    assert.equal(bytes.at(-1), 0);
    parent = blake3(Buffer.concat([
      Buffer.from('rechain/header-chain/v3\0'), bytes.subarray(0, -1), body,
    ]));
  }
  return parent;
}

function indexBytes(index) {
  const bytes = [];
  while (index >= 128n) {
    bytes.push(Number(index & 127n) + 128);
    index >>= 7n;
  }
  return Uint8Array.of(...bytes, Number(index));
}

async function checkTip({pic, canisterId}, proof, count, hash) {
  // The issuer, scope and clock come from the test harness, never the proof.
  const subnetId = await pic.getCanisterSubnetId(canisterId);
  const localClock = await pic.getTime();
  const certificate = await Certificate.create({
    rootKey: new Uint8Array(await pic.getPubKey(subnetId)),
    certificate: proof.certificate,
    principal: {canisterId},
    agent: {
      hasSyncedTime: () => true,
      syncTime: async () => assert.fail('unexpected time sync'),
      getTimeDiffMsecs: () => localClock - Date.now(),
    },
  });
  const path = ['canister', canisterId.toUint8Array(), 'certified_data'];
  const tree = Cbor.decode(proof.hash_tree);
  same(lookupResultToBuffer(certificate.lookup_path(path)), await reconstruct(tree), 'unauthenticated witness');
  const leaf = key => lookupResultToBuffer(lookup_path(['rechain', 'chains', Uint8Array.of(chainId), key], tree));
  const index = count - 1n;
  same(leaf('state'), [2], 'unpopulated chain');
  same(leaf('last_block_index'), indexBytes(index), 'stale or incomplete page set');
  same(leaf('last_block_hash'), hash, 'wrong certified tail');
  assert.equal(proof.tips.length, 1);
  const [entry] = proof.tips;
  assert.equal(entry.chain, chainId);
  assert.equal(entry.tip.tag, 'Tip');
  assert.equal(entry.tip.value.index, index);
  same(entry.tip.value.hash, hash, 'wrong reported tail');
}

async function collect(ctx, image, controls = false) {
  const query = (...args) => ctx.call(image, ...args);
  const meta = await query('metadata');
  assert.ok(meta.records > BigInt(pageSize) && meta.records <= 64n);
  const blocks = [];
  while (BigInt(blocks.length) < meta.records) {
    const start = BigInt(blocks.length);
    const {ok: page} = await query('history_page', start, pageSize);
    assert.equal(page.chain, chainId);
    assert.equal(page.log_length, meta.records);
    assert.equal(page.blocks.length, Math.min(pageSize, Number(meta.records - start)));
    for (const {id, block} of page.blocks) {
      assert.equal(id, BigInt(blocks.length));
      blocks.push(block);
    }
  }
  const encode = frames(image);
  const source = ctx.canisterId.toUint8Array();
  const hash = checkLinks(encode, source, blocks);

  // The scheduler publishes deferred tips. Never accept a stale one to
  // accommodate a new write. This scenario holds the book quiescent.
  await ctx.pic.advanceTime(1001);
  await ctx.pic.tick(6);
  const proof = (await query('certified_tip')).ok?.some;
  assert.ok(proof?.certificate.length && proof.hash_tree.length);
  await checkTip(ctx, proof, meta.records, hash);

  if (controls) {
    const changed = structuredClone(blocks);
    changed.at(-1).disclosure.value.payload[0] ^= 1;
    assert.throws(() => checkLinks(encode, source, changed), /changed body/);
    changed.at(-1).disclosure.value.payload[0] ^= 1;
    changed.at(-1).header.context.phash.some[0] ^= 1;
    assert.throws(() => checkLinks(encode, source, changed), /wrong parent/);
    assert.throws(() => checkLinks(encode, source, blocks.slice(1)), /missing or repeated/);
    assert.throws(() => checkLinks(encode, alice.toUint8Array(), blocks), /foreign pool/);
    const wrong = structuredClone(proof);
    wrong.tips[0].tip.value.hash[0] ^= 1;
    await assert.rejects(checkTip(ctx, wrong, meta.records, hash), /wrong reported tail/);
    await assert.rejects(checkTip(ctx, proof, meta.records - 1n, hash), /incomplete page/);
    const off = hash.slice();
    off[0] ^= 1;
    await assert.rejects(checkTip(ctx, proof, meta.records, off), /wrong certified tail/);
  }
  const owner = (...args) => ctx.callAs(alice, image, ...args);
  const balance = await owner('balances');
  const status = await owner('operation', 2n);
  assert.equal((await query('metadata')).records, meta.records);
  return {source, hash, blocks, encode, meta, balance, status, proof};
}

async function save(name, view) {
  const dir = process.env.RANGESWAP_AUDIT_DIR;
  if (!dir) return;
  const {source, hash, encode, blocks, meta, balance, status} = view;
  const frames = [source, hash, alice.toUint8Array(), encode.meta(meta),
    encode.balance(balance), encode.status(status), ...blocks.map(encode.block)];
  const bytes = Buffer.concat(frames.flatMap(frame => {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(frame.length);
    return [length, frame];
  }));
  await writeFile(join(dir, name + '.bin'), bytes, {flag: 'wx', mode: 0o600});
}

async function privateOnly(ctx, image) {
  for (const user of [Principal.anonymous(), alice, bob, temporaryController]) {
    const query = (...args) => ctx.callAs(user, image, ...args);
    await assert.rejects(query('history_page', 0n, 8), /controller required/);
    await assert.rejects(query('certified_tip'), /controller required/);
  }
}

export async function seed(ctx) {
  const {admin, desk, token0, token1, expires} = await setup(ctx);
  const {pic, baseline} = ctx;
  for (const size of [0, 9, 255]) {
    assert.equal((await admin('history_page', 0n, size)).err.tag, 'InvalidPageSize');
  }
  assert.equal((await admin('history_page', 2n ** 64n - 1n, 8)).ok.blocks.length, 0);
  await token0.mint(alice, 10_000n);
  assert.equal(await token0.approve(alice, 4002n), 0n);
  await token1.fault(2);
  const sale = intent(2, 2, 4000, {expires, minimum: 2995n, partial: true});
  assert.equal(await desk('submit', sale), 0);
  await waitFor(pic, desk, sale.id, s => s.output.state === 3 && s.refund.state === 4);
  await privateOnly(ctx, baseline);
  // Only the local, disposable fixture changes controllers. Revoke before
  // attempting to read the next page, even though its starting ID is known.
  const controllers = list => pic.updateCanisterSettings({
    canisterId: ctx.canisterId, sender: ctx.sender, controllers: list,
  });
  const reader = (...args) => ctx.callAs(temporaryController, baseline, ...args);
  await controllers([ctx.sender, temporaryController]);
  try {
    assert.equal((await reader('history_page', 0n, 8)).ok.blocks.length, 8);
  } finally {
    await controllers([ctx.sender]);
  }
  await assert.rejects(reader('history_page', 8n, 8), /controller required/);
  await assert.rejects(reader('certified_tip'), /controller required/);
  const held = await collect(ctx, baseline, true);
  assert.equal(held.balance.reserved1, 2995n);
  assert.equal(held.status.settled, false);
  assert.equal(held.status.refund.gross, 985n);
  await save('held', held);
  assert.equal(await desk('submit', sale), 0);
  assert.equal(await desk('submit', {...sale, minimum: 1n}), 2);
  assert.equal((await admin('metadata')).records, held.meta.records);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await desk('reconcile', sale.id, 1), true);
  await waitFor(pic, desk, sale.id);
  assert.equal(await desk('reconcile', sale.id, 1), false);
  const paid = await collect(ctx, baseline);
  assert.equal(paid.balance.reserved1, 0n);
  assert.equal(paid.status.output.block.some, 0n);
  assert.equal(paid.status.settled, true);
  assert.equal(paid.meta.records, held.meta.records + 2n);
  same(checkLinks(paid.encode, paid.source, paid.blocks.slice(0, held.blocks.length)),
    held.hash, 'held prefix changed');
  await assert.rejects(checkTip(ctx, {...paid.proof, hash_tree: held.proof.hash_tree},
    paid.meta.records, paid.hash), /unauthenticated witness/);
  await save('paid', paid);
  const pause = await admin('set_dispatch_paused', true);
  assert.equal(pause.paused, true);
  assert.equal(pause.pending_call_callbacks, 0n);
  assert.equal(pause.pending_timer_callbacks, 0);
  return {hash: paid.hash, records: paid.meta.records};
}

export async function verify(ctx) {
  for (const image of [ctx.baseline, ctx.current]) {
    await privateOnly(ctx, image);
    const retained = await collect(ctx, image);
    same(retained.hash, ctx.state.hash, 'certified history changed across KEEP');
    assert.equal(retained.meta.records, ctx.state.records);
    assert.equal(retained.status.output.block.some, 0n);
  }
  assert.equal(await ctx.call(ctx.current, 'set_mode', 0), true);
  const after = await collect(ctx, ctx.baseline);
  assert.equal(after.meta.records, ctx.state.records + 1n);
  same(after.blocks.at(-1).header.context.phash.some, ctx.state.hash, 'lost pre-KEEP parent');
  await save('restored', after);
  // A delegated pool operator may pause trading but cannot read the
  // controller's private chain. Check the agent's real time window last.
  const grant = role => ctx.call(ctx.current, 'set_access', temporaryController.toUint8Array(), role);
  assert.equal(await grant(3), true);
  assert.equal((await ctx.callAs(temporaryController, ctx.current, 'pool_terms')).role, 3);
  await privateOnly(ctx, ctx.current);
  assert.equal(await grant(0), true);
  await ctx.pic.advanceTime(600001);
  await assert.rejects(checkTip(ctx, after.proof, after.meta.records, after.hash), /Certificate is signed more than 5 minutes in the past/);
  return 'Verified two controller-only history prefixes, retained the certified tip across KEEP and verified a successor block';
}
