// Trusted local operator directory. The checksum detects corruption, not rollback.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, rmdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const terminal = task => ['Done', 'Skipped'].includes(task.stage);

export class PersistenceFailure extends Error {}

// Single writer across batches and restarts. A stale directory lock needs operator review.
// A failed write must stop the entire runner, even if a different task would be runnable.
export function journal(directory) {
  const root = resolve(directory);
  assert.equal(realpathSync(root), root, 'real journal path required');
  const owner = lstatSync(root);
  assert.ok(owner.isDirectory() && owner.uid === process.getuid() && !(owner.mode & 0o077),
    'private journal directory required');
  const file = join(root, 'batches.json'), lock = join(root, 'writer.lock');
  const read = () => {
    if (!existsSync(file)) return [];
    const current = lstatSync(file);
    assert.ok(current.isFile() && current.uid === owner.uid && !(current.mode & 0o077), 'unsafe journal');
    const {schema, batches, checksum} = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(schema, 1, 'unsupported journal');
    assert.ok(Array.isArray(batches) && checksum === digest(batches), 'damaged journal');
    for (const batch of batches) {
      assert.equal(batch.commitment, digest(batch.plan), 'damaged approval');
      assert.equal(batch.tasks.length, batch.plan.targets.length);
      const revisions = [];
      for (const [i, task] of batch.tasks.entries()) {
        assert.equal(task.id, batch.plan.targets[i].id);
        assert.equal(task.stage, task.events.at(-1)?.stage);
        for (const [index, e] of task.events.entries()) assert.equal(e.number, index+1);
        if (task.confirmed !== undefined) revisions.push(task.confirmed);
      }
      revisions.sort((a,b)=>a-b);
      revisions.forEach((value,i)=>assert.equal(value, batch.plan.revision+i+1, 'registration history gap'));
    }
    return batches;
  };
  const write = batches => {
    try {
      const bytes = JSON.stringify({schema:1, batches, checksum:digest(batches)}) + '\n';
      const temp = join(root, randomUUID() + '.tmp');
      const fd = openSync(temp, 'wx', 0o600);
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      renameSync(temp, file);
      const parent = openSync(root, 'r');
      try { fsyncSync(parent); } finally { closeSync(parent); }
    } catch (error) {
      throw new PersistenceFailure('journal write failed', {cause:error});
    }
  };
  return {
    read,
    async exclusive(action) {
      mkdirSync(lock, {mode:0o700});
      try {
        const all = read();
        return await action(all, () => write(all));
      } finally { rmdirSync(lock); }
    },
  };
}

export function overview(batch) {
  const tasks = batch.tasks.map((t, i) => {
    const {pool,creation} = batch.plan.targets[i];
    const latest = t.events.at(-1);
    const missing = t.stage === 'Confirming';
    const possibleOpen = ['Restoring','Cleanup','Removing'].includes(t.stage);
    const action = terminal(t) ? 'none' :
      t.stage === 'TakingSnapshot' ? 'inspectSnapshot' :
      t.stage === 'Installing' ? 'observeInstall' :
      missing ? 'observeRegistration' :
      possibleOpen ? 'verifyLiveState' : t.failed ? 'reviewAndRetry' : 'continue';
    return {id:t.id, pool, creation, stage:t.stage, attempts:t.attempts, action,
      error:latest.error ?? null, possibleOpen, revision:t.confirmed ?? null,
      snapshot:t.backup?.id ?? null};
  });
  const held = tasks.find(t => t.stage === 'Confirming');
  return {batch:batch.plan.id, revision:batch.plan.revision,
    confirmed:tasks.filter(t=>t.revision !== null).length,
    waitingFor:held?.id ?? null, tasks};
}
