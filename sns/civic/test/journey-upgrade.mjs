// A busy registered app can accept the same approved request once its old
// mandate expires. A second app can upgrade while the first is still busy.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {DAY, setup, UNIT} from './harness.mjs';
import {submitBatch, waitForSettlements} from './launch.mjs';
import {fixture} from './fixture/load.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const digest = data => new Uint8Array(createHash('sha256').update(data).digest());
const empty = new Uint8Array();

export async function seed(ctx) {
  const {pic, sender, baseline} = ctx;
  const create = () => pic.createCanister({sender, controllers:[sender], cycles:100_000_000_000_000n});
  const apps = [await create(), await create()];
  const env = await setup(ctx, {count:4, apps, secureApps:false});
  const {config:c, buyers, outsider, call, transfer, advance, wasm, candidate} = env;
  const {query} = await fixture();
  const [first, second] = apps;
  const swap = (...a) => call('swap', outsider, ...a);
  const gov = (...a) => call('governance', outsider, ...a);
  const root = (...a) => call('root', outsider, ...a);
  const reserved = async () => (await gov('history_capacity', 1)).some.reserved;
  const job = async id => (await root('upgrade_job', id))?.some;
  const proposal = async id => (await gov('proposal', id)).some;
  const run = id => gov('execute_upgrade', id, candidate, empty);
  const ids = [sender, outsider, ...buyers, c.governance, c.root, ...apps];
  assert.equal(new Set(ids.map(id => id.toText())).size, ids.length);

  // Give the second app distinct state while its original controller
  // can still write it. Both applications must be secured before bidding.
  const {increment} = await import('../target/fixture/baseline/fixture.wire.ts');
  const write = await pic.updateCall({sender, canisterId:second, method:increment.methodName,
    arg:increment.encodeRequest([4])});
  assert.equal(increment.decodeResponse(write), true);

  async function checkApp(app, controller, image) {
    const reply = await pic.client.updateCall({
      canisterId:Principal.managementCanister(), sender:controller, effectivePrincipal:{canisterId:app},
      method:'canister_status',
      payload:IDL.encode([IDL.Record({canister_id:IDL.Principal})], [{canister_id:app}]),
    });
    const [status] = IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})], reply.body);
    assert.deepEqual(Uint8Array.from(status.module_hash[0]), digest(image));
    assert.deepEqual((await pic.getControllers(app)).map(p => p.toText()), [controller.toText()]);
    assert.equal(await query(pic, app, outsider, 'count'), app === first ? 7 : 11);
    assert.equal(await query(pic, app, outsider, 'dispatch_paused'), false);
    if (image === candidate) assert.equal(await query(pic, app, outsider, 'release_marker'), 2);
  }
  for (const app of apps) await checkApp(app, sender, wasm);

  const unopened = await swap('sale');
  await env.secureApp(first);
  await assert.rejects(swap('open_sale'), /app custody is not ready/);
  assert.deepEqual(await swap('sale'), unopened);
  await checkApp(first, c.root, wasm);
  await checkApp(second, sender, wasm);
  await env.secureApp(second);
  await checkApp(second, c.root, wasm);
  await swap('open_sale');
  for (const buyer of buyers) {
    await transfer(c.icp, buyer, c.swap, await swap('deposit_subaccount', buyer), 3n * UNIT);
    assert.equal(await call('swap', buyer, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const settlements = [];
  for (const buyer of buyers) settlements.push(await swap('settle_buyer', buyer));
  await waitForSettlements(pic, swap, buyers, settlements);
  await swap('launch');
  await env.handover();

  async function vote(app, proposer, title) {
    const value = {app, old_hash:digest(wasm), new_hash:digest(candidate), args_hash:digest(empty)};
    const id = await call('governance', proposer, 'propose', title, {tag:'Upgrade', value});
    const saved = await proposal(id);
    if (saved.status === 'Building') await gov('continue_roll', id, saved.cursor);
    for (const voter of buyers) {
      if (voter !== proposer) await call('governance', voter, 'vote', id, true);
    }
    return id;
  }
  async function wait(id, execution, status) {
    const mandate = await proposal(id);
    for (let tick = 0; tick < 200; tick++) {
      const row = await job(id);
      assert.equal(row.id, id);
      assert.equal(row.execution, execution);
      assert.equal(row.decided, mandate.decided);
      assert.deepEqual(row.spec, mandate.action.value);
      if (row.status === status &&
          (status !== 'Pausing' || await query(pic, first, outsider, 'dispatch_paused'))) return row;
      assert.ok(['Checking','Pausing','Resuming','Sent'].includes(row.status),
        'unexpected terminal status ' + row.status);
      await pic.tick();
    }
    assert.fail('upgrade ' + id + ' did not reach ' + status + ' in 200 ticks');
  }

  const prior = await vote(first, buyers[0], 'First counter release');
  await advance(5n * DAY + 1n);
  assert.equal(await gov('finalize', prior), 'Adopted');
  assert.equal(await reserved(), 2n);
  const expiry = (await proposal(prior)).decided + 8n * DAY;
  const retry = await vote(first, buyers[1], 'Renew first counter release');
  const independent = await vote(second, buyers[2], 'Second counter release');
  await advance(5n * DAY + 1n);
  for (const id of [retry, independent]) assert.equal(await gov('finalize', id), 'Adopted');
  assert.equal(await reserved(), 6n);
  await pic.setTime(Number(expiry - 10n) * 1000);
  const original = await run(prior);
  assert.equal(await reserved(), 5n);

  // Both requests enter governance before the next round. The retry has
  // no job yet, while the independent release can acquire its own lock.
  const method = baseline.wire.execute_upgrade;
  const batch = await submitBatch(pic, [retry, independent].map(id => ({
    canisterId:c.governance, sender:outsider, method:method.methodName,
    payload:method.encodeRequest([id, candidate, empty]),
  })));
  const [busy, accepted] = batch.map(bytes => method.decodeResponse(bytes));
  assert.match(busy.err, /target busy/);
  assert.equal(await job(retry), undefined);
  assert.equal((await proposal(retry)).status, 'Adopted');
  assert.equal((await job(independent)).execution, accepted.ok);
  assert.equal(await reserved(), 3n);
  await wait(prior, original, 'Pausing');
  await pic.setTime(Number(expiry) * 1000);
  await wait(prior, original, 'Expired');
  await wait(independent, accepted.ok, 'Done');
  await checkApp(first, c.root, wasm);
  await checkApp(second, c.root, candidate);

  // The target is free before governance collects the previous receipt.
  // Resubmit the identical approved bytes without a new vote.
  await assert.rejects(gov('resume_upgrade', retry), /not yet admitted/);
  assert.equal((await proposal(retry)).status, 'Adopted');
  const renewed = await run(retry);
  assert.equal(new Set([original, accepted.ok, renewed]).size, 3);
  assert.equal(await run(retry), renewed);
  await wait(retry, renewed, 'Done');
  assert.equal(await reserved(), 3n);
  await assert.rejects(gov('resume_upgrade', prior), /upgrade expired/);
  assert.equal((await proposal(prior)).status, 'Failed');
  assert.equal(await reserved(), 2n);
  for (const id of [retry, independent]) {
    await gov('resume_upgrade', id);
    assert.equal((await proposal(id)).status, 'Executed');
    await gov('resume_upgrade', id);
    await assert.rejects(run(id), /already executed/);
    assert.equal(await reserved(), id === retry ? 1n : 0n);
  }
  for (const app of apps) await checkApp(app, c.root, candidate);
  async function journal(read, domain) {
    const records = [];
    for (;;) {
      const page = await read('history_page', domain, BigInt(records.length), 16);
      assert.ok(page.blocks.length > 0);
      for (const {block} of page.blocks) {
        const payload = Buffer.from(block.disclosure.value.payload);
        records.push({id:payload.readBigUInt64BE(6), tag:payload[5], delta:payload.readInt32BE(14)});
      }
      if (BigInt(records.length) === page.log_length) return records;
    }
  }
  // Keep the five launch receipts separate from the three upgrade jobs.
  // Their ids identify an app (or the sale), not a proposal.
  const history = await journal(root, 5);
  const custody = apps.flatMap(app => [8,9].map(tag => ({
    id:Buffer.from(app.toUint8Array()).readBigUInt64BE(), tag, delta:0,
  })));
  custody.push({id:0n, tag:11, delta:0});
  assert.deepEqual(history.slice(0,custody.length), custody);
  const installs = history.slice(custody.length);
  const receipts = (await journal(gov, 1)).filter(r => [32,34,35,36].includes(r.tag));
  assert.equal(installs.length, 12);
  assert.equal(receipts.length, 6);
  assert.ok(receipts.every(r => r.delta === -1));
  for (const id of [prior, retry, independent]) {
    const tags = records => records.filter(r => r.id === id).map(r => r.tag);
    assert.deepEqual(tags(installs), id === prior ? [1,2,5,7] : [1,2,4,6]);
    assert.deepEqual(tags(receipts), id === prior ? [32,34] : [32,35]);
  }
  await checkClosedHistories(env, baseline, [['root',5], ['governance',1]]);
  return {prior, retry, independent, original, renewed, other:accepted.ok};
}
