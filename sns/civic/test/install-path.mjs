import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {encodeAwaitCanisterCallRequest} from '@dfinity/pic/dist/pocket-ic-client-types.js';
import {DAY, setup, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const digest = data => new Uint8Array(createHash('sha256').update(data).digest());
const argsBytes = new Uint8Array();

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, buyers, outsider, app, call, transfer, wasm, candidate, advance} = env;
  const swap = (...a) => call('swap', outsider, ...a);
  const gov = (...a) => call('governance', outsider, ...a);
  const root = (...a) => call('root', outsider, ...a);
  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), 3n * UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, ids);
  assert.equal(await swap('launch'), null);
  await env.handover();
  const sole = async () => {
    const controllers = await pic.getControllers(app);
    return controllers.length === 1 && controllers[0].toText() === c.root.toText();
  };
  assert.ok(await sole());
  assert.deepEqual(await env.status(), digest(wasm));
  const spec = image => ({
    app, old_hash: digest(wasm), new_hash: digest(image), args_hash: digest(argsBytes),
  });
  const proposal = async id => (await gov('proposal', id)).some;
  const job = async id => (await root('upgrade_job', id))?.some;
  const reserved = async () => (await gov('history_capacity', 1)).some.reserved;
  async function approve(owner, image, title) {
    const id = await call('governance', owner, 'propose', title, {tag:'Upgrade', value:spec(image)});
    const saved = await proposal(id);
    if (saved.status === 'Building') await gov('continue_roll', id, saved.cursor);
    for (const voter of buyers) {
      if (voter !== owner) await call('governance', voter, 'vote', id, true);
    }
    assert.equal((await proposal(id)).status, 'Open');
    return id;
  }
  const other = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const winner = await approve(buyers[0], candidate, 'Keep the counter');
  const rival = await approve(buyers[1], other, 'Competing release');
  await advance(5n * DAY + 1n);
  for (const id of [winner, rival]) assert.equal(await gov('finalize', id), 'Adopted');
  assert.equal(await reserved(), 4n);
  const mandate = await proposal(winner);
  assert.equal(mandate.action.tag, 'Upgrade');
  const expected = spec(candidate);
  assert.deepEqual(Uint8Array.from(mandate.action.value.app), app.toUint8Array());
  for (const pin of ['old_hash', 'new_hash', 'args_hash']) {
    assert.deepEqual(Uint8Array.from(mandate.action.value[pin]), expected[pin]);
  }
  const run = (id, image, args = argsBytes) => gov('execute_upgrade', id, image, args);
  await assert.rejects(run(winner, candidate), /timelock/);
  await advance(DAY + 1n);
  await assert.rejects(root('install_approved', winner, spec(candidate), mandate.decided,
    candidate, argsBytes), /only governance/);
  await assert.rejects(run(winner, other), /hash mismatch/);
  await assert.rejects(run(winner, candidate, Uint8Array.of(1)), /hash mismatch/);
  assert.equal(await job(winner), undefined);
  assert.equal(await reserved(), 4n);

  // Project only this upgrade's records. Fresh V3 custody has already
  // recorded preparation and confirmation before the first bid.
  const prior = (await root('history_capacity', 5)).some;
  assert.equal(prior.written, ctx.baseline.wire.custody_origins ? 2n : 0n);
  assert.equal(prior.reserved, 0n);
  const execution = await run(winner, candidate);
  assert.equal(await reserved(), 3n);

  // Queue a competing, adopted mandate before driving any more rounds.
  // Both proposals use the same predecessor. Management has not installed
  // either one yet, so the lock itself has to exclude the competitor.
  const method = ctx.baseline.wire.execute_upgrade;
  const messageId = encodeAwaitCanisterCallRequest(await pic.client.submitCall({
    canisterId: c.governance, sender: outsider, method: method.methodName,
    payload: method.encodeRequest([rival, other, argsBytes]),
  }));
  const checkpoints = [];
  const newRelease = async () => {
    let marker;
    try {
      marker = await env.queryTarget('release_marker');
    } catch (error) {
      assert.match(error.message, /method.*release_marker|release_marker.*method/i);
      return false;
    }
    assert.equal(marker, 2);
    return true;
  };
  const paused = () => env.queryTarget('dispatch_paused');
  for (let tick = 0; tick < 200; tick++) {
    const row = await job(winner);
    assert.equal(row.execution, execution);
    assert.equal(row.id, winner);
    assert.equal(row.decided, mandate.decided);
    assert.deepEqual(row.spec, mandate.action.value);
    if (row.status === 'Checking') {
      await pic.tick();
      continue;
    }
    const blocked = await paused();
    if (row.status === 'Pausing' && !blocked) {
      await pic.tick();
      continue;
    }
    // The target can already run the new code while the source still
    // records Sent. The release marker exists only on the new module.
    const installed = await newRelease();
    const step = row.status === 'Sent' && installed ? 'Installed' : row.status;
    if (checkpoints.at(-1)?.step === step) {
      await pic.tick();
      continue;
    }
    const capacity = (await root('history_capacity', 5)).some;
    const page = await root('history_page', 5, prior.written, 16);
    assert.equal(page.log_length, capacity.written);
    const kinds = page.blocks.map(({block}) => {
      const body = Buffer.from(block.disclosure.value.payload);
      assert.equal(body.readBigUInt64BE(6), winner);
      return body[5];
    });
    assert.deepEqual(kinds, [1, 2, 4, 6].slice(0, Number(capacity.written - prior.written)));
    const data = {
      step, execution: String(row.execution), count: await env.counter(),
      sole: await sole(), paused: blocked, newRelease: installed,
      inWindow: row.since >= row.decided + DAY && row.since < row.decided + 8n * DAY,
      records: Number(capacity.written - prior.written), reserved: Number(capacity.reserved),
      checked: kinds.includes(2), permitted: kinds.includes(4), confirmed: kinds.includes(6),
    };
    assert.ok(data.sole && data.inWindow, 'controller or decision window mismatch');
    assert.equal(data.paused, !data.newRelease);
    assert.equal(data.count, 7);
    checkpoints.push(data);
    if (row.status === 'Done') break;
    await pic.tick();
  }
  assert.deepEqual(checkpoints.map(c => c.step), ['Pausing', 'Sent', 'Installed', 'Done']);
  const refused = await pic.client.ingressStatus({messageId});
  assert.ok(refused, 'competing execution still pending');
  assert.match(method.decodeResponse(new Uint8Array(refused.body)).err, /target busy/);
  assert.equal(await job(rival), undefined);
  assert.equal(await reserved(), 2n);
  assert.deepEqual(await env.status(), digest(candidate));
  assert.equal(await env.queryTarget('release_marker'), 2);
  assert.equal(await paused(), false);
  assert.equal(await env.counter(), 7);
  assert.equal(await run(winner, candidate), execution);
  await gov('resume_upgrade', winner);
  assert.equal((await proposal(winner)).status, 'Executed');
  assert.equal(await reserved(), 1n);
  await assert.rejects(run(winner, candidate), /already executed/);
  const stale = await run(rival, other);
  assert.notEqual(stale, execution);
  assert.equal(await reserved(), 1n);
  for (let tick = 0; tick < 200 && (await job(rival)).status === 'Checking'; tick++) await pic.tick();
  assert.equal((await job(rival)).status, 'Stale');
  await assert.rejects(gov('resume_upgrade', rival), /predecessor/);
  assert.equal((await proposal(rival)).status, 'Failed');
  assert.equal(await reserved(), 0n);
  assert.deepEqual(await env.status(), digest(candidate));
  // Root records only one sequence for the first mandate. The competing
  // instruction acquires a lock only later and stops at stale preflight.
  const finalLog = await root('history_page', 5, prior.written, 16);
  assert.equal(finalLog.log_length, prior.written + 6n);
  assert.deepEqual(finalLog.blocks.map(({block}) => {
    const body = Buffer.from(block.disclosure.value.payload);
    return [body.readBigUInt64BE(6), body[5]];
  }), [[winner,1], [winner,2], [winner,4], [winner,6], [rival,1], [rival,3]]);
  await checkClosedHistories(env, ctx.baseline, [['root',5], ['governance',1]]);
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow:'civic.upgrade', version:1, execution:String(execution), checkpoints,
    }), {flag:'wx'});
  }
  return {execution, winner, rival};
}
