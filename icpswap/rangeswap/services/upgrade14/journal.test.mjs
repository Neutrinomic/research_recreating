// Only private temporary directories and the local journal. No transport.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {journal, PersistenceFailure} from './journal.mjs';

const checksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const mode = path => fs.statSync(path).mode & 0o777;

function fixture(t) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'rangeswap-journal-'));
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  const open = () => journal(directory);
  const append = row => open().exclusive((rows, save) => { rows.push(row); save(); });
  return {directory, file:join(directory,'batches.json'), lock:join(directory,'writer.lock'), open, append};
}

// Task order stays as approved even if the second registration finished first.
function batch(id = 'original') {
  const targets = ['left','right'].map((pool,i) => ({pool, creation:String(10+i), id:id+'/'+pool}));
  const plan = {id, targets, revision:21};
  const tasks = targets.map(({id},i) => ({
    id, stage:'Done', confirmed:23-i, sentAt:22-i, failed:false, attempts:1,
    events:[{number:1, attempt:0, stage:'Admitted'}, {number:2, attempt:1, stage:'Done'}],
  }));
  return {plan, commitment:checksum(plan), tasks};
}

test('only saved batches are visible across restarts and every replacement is private', async t => {
  const {open, append, file, directory} = fixture(t);
  assert.deepEqual(open().read(), []);
  await append(batch());
  const first = fs.statSync(file);
  assert.equal(first.mode & 0o777, 0o600);
  assert.deepEqual(open().read(), [batch()]);
  await assert.rejects(open().exclusive(rows => {
    rows.push(batch('unsaved'));
    throw Error('writer stopped');
  }), /writer stopped/);
  assert.deepEqual(open().read(), [batch()]);
  await append(batch('next'));
  assert.notEqual(fs.statSync(file).ino, first.ino);
  assert.equal(mode(file), 0o600);
  assert.deepEqual(open().read(), [batch(), batch('next')]);
  assert.deepEqual(fs.readdirSync(directory), ['batches.json']);
});

for (const point of ['file', 'directory']) {
  test('a '+point+' sync failure reports uncertain persistence and leaves a complete journal', async t => {
    const {open, append, file, directory, lock} = fixture(t);
    await append(batch());
    const failure = Error('interrupted '+point+' sync');
    let returned = false;
    await assert.rejects(open().exclusive((rows, save) => {
      rows.push(batch('next'));
      // Interrupt only this synchronous save. The first fsync is on the
      // temporary image and the second is on the directory after rename.
      const original = fs.fsyncSync;
      const sync = t.mock.method(fs, 'fsyncSync', fd => {
        const stat = fs.fstatSync(fd);
        const target = stat.isDirectory() ? 'directory' : 'file';
        if (point === target) throw failure;
        original(fd);
      });
      syncBuiltinESMExports();
      try {
        save();
        returned = true;
      } finally {
        sync.mock.restore();
        syncBuiltinESMExports();
      }
    }), error => error instanceof PersistenceFailure && error.cause === failure);
    assert.equal(returned, false);
    assert.equal(fs.existsSync(lock), false);
    const expected = point === 'file' ? [batch()] : [batch(),batch('next')];
    assert.deepEqual(open().read(), expected);
    assert.equal(mode(file), 0o600);
    for (const name of fs.readdirSync(directory)) assert.equal(mode(join(directory,name)), 0o600);
    // A surviving temporary image must never supersede the named journal.
    await append(batch('later'));
    assert.deepEqual(open().read(), [...expected,batch('later')]);
  });
}

test('two instances cannot overlap writes while the first awaits an external result', async t => {
  const {open, append, lock} = fixture(t);
  const gate = Promise.withResolvers();
  const writing = open().exclusive(async (rows, save) => {
    rows.push(batch());
    save();
    rows.push(batch('pending'));
    await gate.promise;
    save();
  });
  try {
    assert.equal(mode(lock), 0o700);
    await assert.rejects(append(batch('other')), {code:'EEXIST'});
    assert.deepEqual(open().read(), [batch()]);
    assert.equal(fs.existsSync(lock), true);
  } finally {
    gate.resolve();
    await writing;
  }
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(open().read(), [batch(),batch('pending')]);
});

test('an inherited lock blocks writes until explicit operator review', async t => {
  const {open, append, lock} = fixture(t);
  await append(batch());
  fs.mkdirSync(lock, {mode:0o700});
  await assert.rejects(append(batch('next')), {code:'EEXIST'});
  assert.deepEqual(open().read(), [batch()]);
  assert.equal(fs.existsSync(lock), true);
});

test('unsafe directory and replacement file permissions stop access', async t => {
  const {directory, file, open, append} = fixture(t);
  fs.chmodSync(directory, 0o750);
  assert.throws(open, /private journal directory required/);
  fs.chmodSync(directory, 0o700);
  await append(batch());
  const reader = open();
  const replacement = join(directory, 'replacement');
  fs.copyFileSync(file, replacement);
  fs.chmodSync(replacement, 0o640);
  fs.renameSync(replacement, file);
  assert.throws(reader.read, /unsafe journal/);
  await assert.rejects(append(batch('next')), /unsafe journal/);
  fs.chmodSync(file, 0o600);
  assert.deepEqual(open().read(), [batch()]);
});

test('truncation, unsupported schema and bad checksums abort before the writer callback', async t => {
  const {open, append, file, lock} = fixture(t);
  await append(batch());
  const text = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(text);
  for (const [invalid, reason] of [
    [text.slice(0,-4), SyntaxError],
    [JSON.stringify({...data, schema:2}), /unsupported journal/],
    [JSON.stringify({...data, checksum:null}), /damaged journal/],
    [JSON.stringify({...data, batches:[]}), /damaged journal/],
  ]) {
    fs.writeFileSync(file, invalid);
    await assert.rejects(open().exclusive(() => assert.fail('invalid journal loaded')), reason);
    assert.equal(fs.existsSync(lock), false);
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  }
});

test('a valid outer checksum cannot substitute for plan, task, event and revision consistency', async t => {
  const {open, append, file} = fixture(t);
  await append(batch());
  for (const [change, reason] of [
    [row => row.plan.targets[0].creation = '99', /damaged approval/],
    [row => row.tasks.pop(), assert.AssertionError],
    [row => row.tasks.reverse(), assert.AssertionError],
    [row => row.tasks[0].stage = 'Opening', assert.AssertionError],
    [row => row.tasks[0].events[1].number++, assert.AssertionError],
    [row => row.tasks[0].confirmed++, /registration history gap/],
    [row => row.tasks[1].confirmed++, /registration history gap/],
    [row => delete row.tasks[1].confirmed, /registration history gap/],
  ]) {
    const batches = [batch()];
    change(batches[0]);
    fs.writeFileSync(file, JSON.stringify({schema:1, batches, checksum:checksum(batches)}));
    assert.throws(open().read, reason, String(change));
  }
});
