// Installed J21 rehearsal. Each run starts a disposable V5 registry and
// creates the actual pool generations on the selected C13 history.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture, settleHold} from './fixture.mjs';
import {releases, V5} from './images.mjs';
import {lineage} from './lineage.mjs';
import {local, selection} from './local.mjs';
export {args} from './fixture.mjs';

async function exercise(directory, ctx, images, f) {
  const host = local(ctx, images, f);
  const approvals = new Map();
  const open = () => coordinator(directory, host, key => approvals.get(key));
  const end = f.revision + f.targets.length;
  const batch = async (id, release, expected) => {
    const targets = selection(f, release);
    const plan = await open().review(id, targets);
    approvals.set(id, plan);
    await open().admit(id);
    const result = await open().run(id);
    const details = JSON.stringify(result);
    assert.equal(result.tasks.length, targets.length, details);
    for (const [i, task] of result.tasks.entries()) {
      assert.equal(task.stage, expected, details);
      assert.deepEqual([task.pool, task.creation], [targets[i].pool, targets[i].creation]);
      assert.equal(task.revision, expected === 'Done' ? f.revision + i + 1 : null);
    }
    assert.equal(result.confirmed, expected === 'Done' ? targets.length : 0);
    assert.equal(result.waitingFor, null);
    assert.deepEqual(open().status(id), result);
    assert.equal((await f.govern('metadata')).changes, end);
    return result;
  };
  const before = [];
  for (const t of f.targets) before.push(await host.limits(t.id.toText(), false));
  const live = async () => {
    const statuses = [];
    for (const [i, t] of f.targets.entries()) {
      const pool = t.id.toText(), creation = String(t.creation);
      const status = await host.status(pool);
      const digest = images.destination.wasmSha256;
      assert.deepEqual([status.state, status.digest], ['running', digest]);
      assert.deepEqual(await host.profile(pool, creation), {pool, creation, digest, version:status.version});
      assert.equal(await host.mode(pool), t.mode);
      assert.equal(await host.dispatchPaused(pool, true), false);
      assert.equal((await host.limits(pool, true)).modes, before[i].modes + (t.mode === 2 ? 0 : 2));
      assert.deepEqual(await host.backups(pool), []);
      statuses.push(status);
    }
    return statuses;
  };

  const fresh = await batch('fresh', images.source, 'Done');
  const installed = await live();
  const current = await batch('current', images.destination, 'Skipped');
  assert.deepEqual(await live(), installed, 'skipping current releases must preserve each pool version');

  let withdrawal = null;
  if (images.path === 'direct') {
    const {output:{gross, fee, block}} = await settleHold(ctx, images, f);
    withdrawal = {gross, fee, net:gross - fee, block:block.some};
  }
  assert.equal((await f.govern('metadata')).changes, end);
  const report = {path:images.path, registry:V5, from:images.source.wasmSha256,
    to:images.destination.wasmSha256, start:f.revision, end, fresh, current, withdrawal};
  console.log('UPGRADE14_PATH', JSON.stringify(report, (_, v) => typeof v === 'bigint' ? String(v) : v));
  return 'Registered and verified ' + fresh.confirmed + ' KEEP upgrades on ' + images.path +
    ', then skipped all current releases without changing their versions.';
}

export async function seed(ctx) {
  pocket(ctx); // Check the loopback PocketIC transport before creating any fixtures.
  assert.equal(ctx.baseline.wasmSha256, V5);
  const path = process.env.RANGESWAP_PATH;
  assert.ok(path, 'Set RANGESWAP_PATH to the reviewed pool history');
  const images = await releases(path);
  const f = path === 'direct' ? await fixture(ctx, images) : await lineage(ctx, images);
  assert.equal(f.targets.length, path === 'direct' ? 2 : 1);
  const directory = mkdtempSync(join(tmpdir(), 'rangeswap-upgrade14-'));
  try {
    assert.equal(statSync(directory).mode & 0o777, 0o700);
    return await exercise(directory, ctx, images, f);
  } finally {
    rmSync(directory, {recursive:true, force:true});
  }
}
