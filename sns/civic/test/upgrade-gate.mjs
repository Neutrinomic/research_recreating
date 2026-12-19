// One registered app, four approved mandates for the same KEEP. Exercise
// control and expiry at the actual installed root before reusing its lock.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DAY, setup, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const digest = data => new Uint8Array(createHash('sha256').update(data).digest());

export async function seed(ctx) {
  const env = await setup(ctx, {count: 4});
  const {pic, config: c, buyers, outsider, app, sender, call, transfer, wasm, candidate, advance} = env;
  const swap = (...a) => call('swap', outsider, ...a);
  const gov = (...a) => call('governance', outsider, ...a);
  const root = (...a) => call('root', outsider, ...a);
  const capacity = async () => (await gov('history_capacity', 1)).some;
  const proposal = async id => (await gov('proposal', id)).some;
  const paused = () => env.queryTarget('dispatch_paused');
  const now = async () => BigInt(Math.floor(await pic.getTime() / 1000));
  const argsBytes = new Uint8Array();
  const spec = {app, old_hash: digest(wasm), new_hash: digest(candidate), args_hash: digest(argsBytes)};
  const run = id => gov('execute_upgrade', id, candidate, argsBytes);

  // Root already holds the only controller seat before the first bid.
  const expected = [];
  await running(wasm, [c.root]);
  await journal(Buffer.from(app.toUint8Array()).readBigUInt64BE(), [8, 9], 0n);
  await assert.rejects(pic.updateCanisterSettings({sender, canisterId: app, controllers: [sender]}),
    /CanisterInvalidController|Only the controllers/);
  await swap('open_sale');
  for (const owner of buyers) {
    await transfer(c.icp, owner, c.swap, await swap('deposit_subaccount', owner), 3n * UNIT);
    assert.equal(await call('swap', owner, 'confirm_bid'), 3n * UNIT);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const ids = [];
  for (const owner of buyers) ids.push(await swap('settle_buyer', owner));
  await waitForSettlements(pic, swap, buyers, ids);
  await swap('launch');
  assert.equal((await gov('stats')).live, true);
  await advance(c.closes + 1n - await now());
  await pic.tick(8);
  await journal(0n, [11], 0n);
  await running(wasm, [c.root]);

  async function approve(title) {
    const [owner, ...others] = buyers;
    const before = await capacity();
    assert.equal(before.reserved, 0n);
    const id = await call('governance', owner, 'propose', title, {tag: 'Upgrade', value: spec});
    const submit = await gov('history_page', 1, before.written, 1);
    const payload = Buffer.from(submit.blocks[0].block.disclosure.value.payload);
    assert.equal(payload[5], 20);
    assert.equal(payload.readBigUInt64BE(6), id);
    // One page, three votes, one decision and two execution records.
    assert.equal(payload.readInt32BE(14), 7);
    const p = await proposal(id);
    if (p.status === 'Building') await gov('continue_roll', id, p.cursor);
    for (const voter of others) await call('governance', voter, 'vote', id, true);
    await advance(5n * DAY + 1n);
    assert.equal(await gov('finalize', id), 'Adopted');
    assert.equal((await capacity()).reserved, 2n);
    return proposal(id);
  }

  async function waitFor(p, execution, status) {
    for (let round = 0; round < 200; round++) {
      const job = (await root('upgrade_job', p.id)).some;
      assert.equal(job.id, p.id);
      assert.equal(job.execution, execution);
      assert.equal(job.decided, p.decided);
      assert.deepEqual(job.spec, p.action.value);
      if (job.status === status && (status !== 'Pausing' || await paused())) return job;
      assert.ok(['Checking', 'Pausing', 'Resuming', 'Sent'].includes(job.status),
        'unexpected terminal status ' + job.status);
      await pic.tick();
    }
    assert.fail('root did not reach ' + status);
  }

  async function journal(id, tags, reserved) {
    // Domain 5 records custody, then Open, Check, Authorize and the result.
    // The test reads the exact prefix while the second job owns its lock.
    for (const tag of tags) expected.push([id, tag]);
    const page = await root('history_page', 5, 0n, 16);
    assert.equal(page.log_length, BigInt(expected.length));
    assert.deepEqual(page.blocks.map(({block}) => {
      const payload = Buffer.from(block.disclosure.value.payload);
      return [payload.readBigUInt64BE(6), payload[5]];
    }), expected);
    const capacity = (await root('history_capacity', 5)).some;
    assert.equal(capacity.written, page.log_length);
    assert.equal(capacity.reserved, reserved);
  }

  async function running(image, owners) {
    const names = principals => principals.map(p => p.toText()).sort();
    assert.deepEqual(names(await pic.getControllers(app)), names(owners));
    assert.deepEqual(await env.status(), digest(image));
    assert.equal(await env.counter(), 7);
    assert.equal(await paused(), false);
  }

  // PocketIC-only fault injection after a successful launch. Impersonate
  // root to add a second controller. The former installer cannot do this.
  // Despite the right hash, Check must fail without a permit or pause.
  const injectControllers = controllers =>
    pic.updateCanisterSettings({sender: c.root, canisterId: app, controllers});
  await injectControllers([sender, c.root]);
  await running(wasm, [sender, c.root]);
  const shared = await approve('Keep counter with shared control');
  await advance(DAY + 1n);
  const denied = await run(shared.id);
  await waitFor(shared, denied, 'Stale');
  await assert.rejects(gov('resume_upgrade', shared.id), /sole controller mismatch/);
  assert.equal((await proposal(shared.id)).status, 'Failed');
  await journal(shared.id, [1, 3], 0n);
  await running(wasm, [sender, c.root]);

  // An unstarted approval releases both slots on a timer wake after
  // expiry. The vote remains adopted and root receives no instruction.
  await injectControllers([c.root]);
  await env.handover();
  await running(wasm, [c.root]);
  const unused = await approve('Keep counter if scheduled');
  const deadline = unused.decided + 8n * DAY;
  await advance(deadline - 1n - await now());
  await pic.tick(6);
  const heldUnused = await capacity();
  assert.equal(heldUnused.reserved, 2n);
  await advance(1n);
  await assert.rejects(run(unused.id), /window expired/);
  await advance(61n);
  await pic.tick(6);
  const released = await capacity();
  assert.equal(released.reserved, 0n);
  assert.equal(released.written, heldUnused.written + 1n);
  const release = await gov('history_page', 1, heldUnused.written, 1);
  const body = Buffer.from(release.blocks[0].block.disclosure.value.payload);
  assert.equal(body[5], 36);
  assert.equal(body.readBigUInt64BE(6), unused.id);
  assert.equal(body.readInt32BE(14), -2);
  assert.deepEqual(await proposal(unused.id), unused);
  assert.equal((await root('upgrade_job', unused.id))?.some, undefined);

  // Move close to expiry *before* admitting the next request. The final
  // clock jump stays below Takt's 120-second remote handler timeout.
  const expiring = await approve('Keep counter before expiry');
  const expiry = expiring.decided + 8n * DAY;
  await advance(expiry - 10n - await now());
  const held = await run(expiring.id);
  const checked = await waitFor(expiring, held, 'Pausing');
  assert.ok(checked.since >= expiring.decided + DAY && checked.since < expiry);
  await journal(expiring.id, [1, 2], 2n);
  assert.equal((await capacity()).reserved, 1n);
  const remaining = expiry - await now();
  assert.ok(remaining > 0n && remaining <= 10n);
  await advance(remaining);
  const expired = await waitFor(expiring, held, 'Expired');
  assert.ok(expired.since >= expiry);
  await journal(expiring.id, [5, 7], 0n);
  await advance(61n);
  await pic.tick(6);
  assert.equal((await capacity()).reserved, 1n);
  await assert.rejects(gov('resume_upgrade', expiring.id), /upgrade expired/);
  assert.equal((await proposal(expiring.id)).status, 'Failed');
  assert.equal((await capacity()).reserved, 0n);
  await running(wasm, [c.root]);

  // A fresh vote can acquire the same target. A failed mandate cannot
  // reuse its authorization, and the original counter survives the KEEP.
  const fresh = await approve('Keep counter with renewed authority');
  await advance(DAY + 1n);
  await assert.rejects(run(expiring.id), /no execution authority/);
  const completed = await run(fresh.id);
  assert.equal(new Set([denied, held, completed]).size, 3);
  await waitFor(fresh, completed, 'Done');
  await gov('resume_upgrade', fresh.id);
  assert.equal((await proposal(fresh.id)).status, 'Executed');
  await assert.rejects(run(fresh.id), /already executed/);
  await assert.rejects(call('root', sender, 'resume_return', app), /committed sale cannot release/);
  await journal(fresh.id, [1, 2, 4, 6], 0n);
  await running(candidate, [c.root]);
  assert.equal(await env.queryTarget('release_marker'), 2);
  await checkClosedHistories(env, ctx.baseline, [['root', 5], ['governance', 1]]);
  return {denied, held, completed, expiry, expiredAt: expired.since};
}
