// Disposable load-test image only. Every batch holds one Store scope.
// All capacity and history checks use the ordinary Wire API.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {keepImage} from './chunks.mjs';
import {key, submitBatch} from './launch.mjs';
import {setup, DAY, UNIT} from './harness.mjs';
import {verifier} from './cert/history.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const env = await setup(ctx, {count: 10_000, profile: true});
  const {pic, config: {governance: canisterId}, buyers, outsider, sender, call} = env;
  const as = (who,...args) => call('governance',who,...args);
  const read = (...args) => as(outsider,...args);
  const stats = async () => (await read('history_stats',1)).some;
  const capacity = async () => (await read('history_capacity',1)).some;
  const verify = await verifier(env, ctx.baseline, 'governance', 1);
  const image = ctx.baseline.wasmSha256;
  // Ensure the disposable canister has a local test allowance.
  await pic.addCycles(canisterId, 500_000_000_000_000);
  async function physical() {
    const reply = await pic.client.updateCall({
      canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId}, sender,
      method: 'canister_status',
      payload: new Uint8Array(IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}])),
    });
    const [s] = IDL.decode([IDL.Record({
      module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)), cycles: IDL.Nat,
      memory_metrics: IDL.Record({wasm_memory_size: IDL.Nat, stable_memory_size: IDL.Nat}),
    })], reply.body);
    assert.equal(Buffer.from(s.module_hash[0]).toString('hex'), image);
    return {cycles: String(s.cycles), heapBytes: Number(s.memory_metrics.wasm_memory_size),
      stableBytes: Number(s.memory_metrics.stable_memory_size)};
  }
  const seats = 10_000, pages = Math.ceil(seats / 128);
  const ordinary = 2_050_000, total = 2_100_000;
  // Submission, roll, direct votes except the proposer, close and apply.
  const feeCost = 1 + pages + (seats - 1) + 1 + 1;
  const beforePoll = ordinary - feeCost;
  const member = async () => (await read('member', buyers[0])).some;
  const report = {image, seededNeurons: seats, batches: 0, points: [], keeps: [], refusedEdits: [], complete: false};
  const save = () => writeFile(process.env.CIVIC_BOUNDARY_RESULTS, JSON.stringify(report, null, 2));
  let n = 40; // Seed batches hold up to 256 neurons each.
  async function expectQuota(held) {
    const cap = await capacity();
    assert.equal(cap.written, BigInt(n));
    assert.equal(cap.reserved, BigInt(held));
    assert.equal(cap.remaining, BigInt(total - n - held));
  }
  async function range(start, end) {
    const blocks = [];
    while (start < end) {
      const count = Math.min(end - start, 16);
      const page = await read('history_page', 1, BigInt(start), count);
      assert.equal(page.log_length, BigInt(n));
      assert.equal(page.blocks.length, count);
      for (const {id, block} of page.blocks) {
        assert.equal(id, BigInt(start++));
        blocks.push(block);
      }
    }
    return blocks;
  }
  function audit(block, tag, delta, id = 0n) {
    const body = Buffer.from(block.disclosure.value.payload);
    assert.equal(body.length, 50);
    assert.equal(body.toString('hex', 0, 5), '4349560101'); // CIV + v1 + Council
    assert.equal(body[5], tag);
    assert.equal(body.readBigUInt64BE(6), id);
    assert.equal(body.readInt32BE(14), delta);
  }
  const retained = new Map();
  async function checkRetained() {
    for (const [start, blocks] of retained) {
      assert.deepEqual(await range(start, start + blocks.length), blocks);
    }
  }
  async function checkpoint(held = 0) {
    await env.advance(3n);
    await pic.tick(5);
    await expectQuota(held);
    const st = await stats();
    assert.equal(st.first_index, 0n);
    assert.equal(st.next_index, BigInt(n));
    assert.equal(st.local_records, st.next_index);
    assert.ok(st.local_bytes < 1024n * st.next_index);
    const start = n === 40 ? 0 : n - 16;
    const blocks = await range(start, n);
    const proof = (await read('certified_tip', 1)).some;
    const hash = await verify(blocks, proof, start);
    assert.deepEqual(Uint8Array.from(st.phash.some), hash);
    if (!start) {
      for (const block of blocks) audit(block, 10, 0);
    } else if (n <= beforePoll) {
      for (const block of blocks) audit(block, 9, 0);
    }
    retained.set(start, blocks);
    const point = {records: n, reserved: held, remaining: total - n - held, start,
      terminalHash: Buffer.from(hash).toString('hex'), logicalBytes: Number(st.local_bytes), ...await physical()};
    report.points.push(point);
    console.log(JSON.stringify(point));
    await save();
    return hash;
  }
  assert.equal((await read('stats')).neurons, BigInt(seats));
  await checkpoint(); // Authenticate and retain the complete seed prefix.
  await as(buyers[1], 'extend_delay', 730n * DAY);
  n++;
  assert.equal((await member()).follow, 0n);
  for (const mark of [4097, 65537, 250008, 500000, 750000, 1000000, 1250000, 1500000, 1750000, 2000000, beforePoll]) {
    while (n < mark) {
      const size = Math.min(mark - n, 8192);
      assert.equal(await as(sender, 'probe_batch', BigInt(n), size), BigInt(n + size));
      n += size;
      report.batches++;
    }
    assert.equal((await member()).follow, n % 2 === 0 ? 2n : 0n);
    await checkpoint();
  }

  // A grant needs start and outcome, one more slot than a fee change.
  const snapshot = async () => [await capacity(), await stats(), await read('ballot_capacity'),
    await read('stats'), await member(), await read('proposal', 1n)];
  const unchanged = async (attempt, reason) => {
    const before = await snapshot();
    await assert.rejects(attempt(), reason);
    assert.deepEqual(await snapshot(), before);
  };
  const refuseEdit = async () => {
    await unchanged(() => as(buyers[0], 'extend_delay', 730n * DAY), /history full/);
    report.refusedEdits.push(n);
  };
  await unchanged(() => as(buyers[0], 'propose', 'One slot short',
    {tag: 'Grant', value: {icp: false, recipient: outsider, gross: UNIT}}), /history full/);
  const proposal = await as(buyers[0], 'propose', 'Last critical vote',
    {tag: 'ChangeFee', value: {revision: 0n, fee: 2n * UNIT}});
  assert.equal(proposal, 1n);
  report.admission = {at: n, refusedGrantCost: feeCost + 1, acceptedFeeCost: feeCost};
  n++;
  await expectQuota(feeCost - 1);
  await refuseEdit();
  const poll = async () => (await read('proposal', proposal)).some;
  let cursor = 0n;
  for (let i = 1; i <= pages; i++) {
    cursor = await read('continue_roll', proposal, cursor);
    assert.equal(cursor, BigInt(Math.min(i * 128, seats)));
    n++;
    await expectQuota(ordinary - n);
  }
  assert.equal((await poll()).status, 'Open');
  assert.equal((await read('ballot_capacity')).submitted, BigInt(seats));
  await checkpoint(seats + 1);
  await refuseEdit();
  async function keep() {
    const before = await snapshot();
    const ballots = await read('ballots', proposal, 0n, 128);
    const bytes = (await physical()).stableBytes;
    assert.ok((await as(sender, 'set_dispatch_paused', true)).paused);
    await keepImage(pic, sender, canisterId, ctx.baseline);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await read('ballots', proposal, 0n, 128), ballots);
    assert.equal((await physical()).stableBytes, bytes);
    await checkRetained();
    const tip = (await read('certified_tip', 1)).some;
    const post = await verify(await range(n - 16, n), tip, n - 16);
    assert.equal(Buffer.from(post).toString('hex'), report.points.at(-1).terminalHash);
    const point = {records: n, stableBytes: bytes, held: Number(before[0].reserved), status: (await poll()).status};
    report.keeps.push(point);
    console.log('KEEP verified', JSON.stringify(point));
    await save();
  }
  await keep();
  const vote = ctx.baseline.wire.vote;
  for (let first = 1; first < seats; first += 100) {
    const group = buyers.slice(first, first + 100);
    const replies = await submitBatch(pic, group.map((actor, i) => ({
      sender: actor, canisterId, method: vote.methodName,
      payload: vote.encodeRequest([proposal, (first + i) % 10 < 7]),
    })));
    for (const bytes of replies) assert.ok('ok' in vote.decodeResponse(bytes));
    n += group.length;
    await expectQuota(ordinary - n);
  }
  let count = 0, yes = 0n, no = 0n;
  for (let first = 0; first < seats; first += 128) {
    for (const b of await read('ballots', proposal, BigInt(first), 128)) {
      assert.equal(b.id, BigInt(count + 1));
      assert.equal(key(b.owner), key(buyers[count]));
      assert.equal(b.vote, count % 10 < 7 ? 1 : 2);
      assert.equal(b.copied, false);
      if (b.vote === 1) yes += b.power;
      else no += b.power;
      count++;
    }
  }
  assert.equal(count, seats);
  const tally = await poll();
  assert.equal(tally.supporters, 7000n);
  assert.deepEqual([tally.yes, tally.no, tally.total], [yes, no, yes + no]);
  await expectQuota(2);
  await refuseEdit();
  await env.advance(11n * DAY);
  assert.equal(await read('finalize', proposal), 'Adopted');
  n++;
  report.vote = {proposal: Number(proposal), pages, yes: 7000, no: 3000, status: (await poll()).status};
  await checkpoint(1);
  await keep();
  await refuseEdit();
  await unchanged(() => read('execute_fee', proposal), /timelock/);
  await env.advance(DAY + 1n);
  await refuseEdit();
  assert.equal((await read('stats')).fee, UNIT);
  await read('execute_fee', proposal);
  n++;
  assert.equal(n, ordinary);
  const updated = await read('stats');
  assert.equal(updated.fee, 2n * UNIT);
  assert.equal(updated.revision, 1n);
  assert.equal((await poll()).status, 'Executed');
  await unchanged(() => read('execute_fee', proposal), /already executed/);
  report.execution = {records: n, fee: Number(updated.fee), revision: 1, status: 'Executed'};
  await checkpoint();
  await refuseEdit();
  await as(buyers[0], 'start_dissolving');
  n++;
  assert.ok((await member()).unlock > 0n);
  const terminal = await checkpoint();
  await checkRetained();

  // Open the entire proposal journey back to its independently certified
  // predecessor, including the first protected exit after fee execution.
  const journey = await range(beforePoll, n);
  const proof = (await read('certified_tip', 1)).some;
  const parent = report.points.find(p => p.records === beforePoll).terminalHash;
  assert.equal(Buffer.from(journey[0].header.context.phash.some).toString('hex'), parent);
  assert.deepEqual(await verify(journey, proof, beforePoll), terminal);
  let i = 0;
  audit(journey[i++], 20, feeCost - 1, proposal);
  for (let j = 0; j < pages; j++) audit(journey[i++], 21, -1, proposal);
  for (let j = 1; j < seats; j++) audit(journey[i++], 22, -1, proposal);
  audit(journey[i++], 23, -1, proposal);
  audit(journey[i++], 30, -1, proposal);
  audit(journey[i++], 6, 0);
  assert.equal(i, journey.length);
  report.journeyRecords = i;
  report.protectedDissolution = true;
  report.complete = true;
  await save();
  console.log('Verified fee execution, dissolution and all', i, 'records after admission began.');
  return {records: n, certifiedJourneyRecords: i, certifiedCheckpoints: retained.size};
}
