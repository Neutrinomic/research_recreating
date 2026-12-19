// Populate direct stable history on the ordinary image. A fresh Council
// retains its ballot admission counter and certified pages across same-image
// KEEP. The old client keeps its own request and response frame limits.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {keepImage} from './chunks.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {originalClient} from './original-client.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, buyers, outsider, sender, call, transfer, advance} = env;
  const swap = (...args) => call('swap', outsider, ...args);
  const as = (who, ...args) => call('governance', who, ...args);
  const read = (...args) => as(outsider, ...args);
  const capacity = async () => (await read('history_capacity', 1)).some;
  async function seats(submitted) {
    assert.deepEqual({...await read('ballot_capacity')}, {
      limit: 5_000_000n, submitted, remaining: 5_000_000n - submitted,
    });
  }
  async function stableBytes() {
    const canisterId = c.governance;
    const reply = await pic.client.updateCall({
      canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId}, sender,
      method: 'canister_status',
      payload: new Uint8Array(IDL.encode([IDL.Record({canister_id: IDL.Principal})],
        [{canister_id: canisterId}])),
    });
    const [status] = IDL.decode([IDL.Record({
      module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)),
      memory_metrics: IDL.Record({stable_memory_size: IDL.Nat}),
    })], reply.body);
    assert.equal(Buffer.from(status.module_hash[0]).toString('hex'), ctx.baseline.wasmSha256);
    return status.memory_metrics.stable_memory_size;
  }

  for (const id of [1, 2, 3, 4, 5]) {
    const {written, reserved, remaining} = (await read('history_capacity', id)).some;
    assert.equal(written + reserved, 0n);
    assert.equal(remaining, id === 1 ? 2_100_000n : 250_000n);
  }
  await seats(0n);
  const initial = await stableBytes();
  assert.ok(initial > 0n);
  await swap('open_sale');
  const ids = [];
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), 3n * UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  const [proposer, target] = buyers;
  const followee = (await read('member', target)).some.id;
  const set = id => as(proposer, 'follow', id);
  const page = async start => (await read('history_page', 1, start, 16)).blocks;
  const before = await capacity();
  assert.equal(before.written, 5n);
  // Cross map splits and arena growth, then compare the old prefix.
  let prefix;
  for (let i = 0; i < 256; i++) {
    await set(i % 2 === 0 ? followee : 0n);
    if (i === 15) prefix = await page(0n);
  }
  const grown = await stableBytes();
  assert.ok(grown > initial);
  assert.equal(prefix.length, 16);
  assert.deepEqual(await page(0n), prefix);
  const edits = await capacity();
  assert.equal(edits.written, before.written + 256n);
  await assert.rejects(set(0n), /unchanged followee/);
  assert.deepEqual(await capacity(), edits);
  await seats(0n);

  const submit = () => as(proposer, 'propose', 'Retain the frozen roll', {tag: 'Motion', value: null});
  const first = await submit();
  await seats(4n);
  await assert.rejects(submit(), /roll already building/);
  await seats(4n);
  await advance(DAY + 1n);
  await pic.tick(6);
  assert.equal((await read('proposal', first)).some.status, 'Cancelled');
  assert.equal((await capacity()).reserved, 0n);
  await seats(4n);
  const second = await submit();
  assert.equal(await read('continue_roll', second, 0n), 4n);
  await seats(8n);
  assert.equal((await capacity()).reserved, 4n);
  const prior = await originalClient(env);
  await advance(3n);
  await pic.tick(6);
  const count = await prior.checkCouncil();
  const stats = (await read('history_stats', 1)).some;
  const held = await capacity();
  const frozen = await read('ballots', second, 0n, 128);
  assert.equal(BigInt(count), held.written);
  assert.equal(stats.local_records, held.written);
  assert.ok(stats.local_bytes <= held.written * 1024n);
  const retainedBytes = await stableBytes();
  const paused = await as(sender, 'set_dispatch_paused', true);
  assert.equal(paused.paused, true);
  await keepImage(pic, sender, c.governance, ctx.baseline);
  assert.equal(await stableBytes(), retainedBytes);
  assert.deepEqual((await read('history_stats', 1)).some, stats);
  assert.deepEqual(await capacity(), held);
  assert.deepEqual(await page(0n), prefix);
  assert.deepEqual(await read('ballots', second, 0n, 128), frozen);
  await seats(8n);
  assert.equal(await prior.checkCouncil(), count);

  // The pending vote consumes its original reservation after restore.
  for (const actor of buyers.slice(1, 3)) {
    assert.ok('ok' in await prior.send(actor, 'vote', second, true));
  }
  assert.equal((await read('proposal', second)).some.status, 'Adopted');
  await seats(8n);
  await checkClosedHistories(env, ctx.baseline, [['governance', 1], ['swap', 2], ['swap', 3]]);
  assert.equal(await prior.checkCouncil(), count + 2);
  assert.deepEqual(await page(0n), prefix);
  const result = {initialBytes: Number(initial), grownBytes: Number(grown),
    councilRecords: count + 2, submitted: 8, reserved: 0};
  console.log('Stable history verified', JSON.stringify(result));
  return result;
}
