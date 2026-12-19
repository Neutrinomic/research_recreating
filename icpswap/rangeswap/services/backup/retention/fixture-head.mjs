// Disposable host for the tests. Keep this directory separate from the
// encrypted vault. Each complete publication links a new sequential file.
import {randomUUID} from 'node:crypto';
import {closeSync, fsyncSync, linkSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {sha} from '../verify.mjs';

export function fixtureHead(directory, policy) {
  function load() {
    let pair = {manifest: null, audit: null}, previous = null;
    const files = readdirSync(directory).filter(name => !name.endsWith('.tmp')).sort();
    for (const [i, name] of files.entries()) {
      assert.equal(name, String(i + 1).padStart(10, '0') + '.json', 'missing head entry');
      const bytes = readFileSync(join(directory, name));
      const row = JSON.parse(bytes.toString('utf8'));
      assert.equal(row.previous, previous, 'broken head chain');
      previous = sha(bytes);
      pair = row.pair;
    }
    return {entry: files.length + 1, previous, pair};
  }
  const read = () => ({...load().pair, epoch: policy().epoch});
  function append(base, pair) {
    const final = join(directory, String(base.entry).padStart(10, '0') + '.json');
    const temp = join(directory, randomUUID() + '.tmp');
    const fd = openSync(temp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, JSON.stringify({previous: base.previous, pair}));
        fsyncSync(fd);
      } finally { closeSync(fd); }
      try { linkSync(temp, final); } catch (e) {
        if (e.code === 'EEXIST') return false;
        throw e;
      }
      const root = openSync(directory, 'r');
      try { fsyncSync(root); } finally { closeSync(root); }
      return true;
    } finally { unlinkSync(temp); }
  }
  return {
    read,
    publish(expected, next, token) {
      const current = load(), {active, approved, epoch} = policy();
      if (!active || token !== approved || epoch !== next.epoch ||
          !isDeepStrictEqual({...current.pair, epoch}, expected)) return false;
      return append(current, {manifest: next.manifest, audit: next.audit});
    },
    // The setup host supplies this small adapter to the existing enrollment API.
    enrollment: {
      read: () => read().manifest,
      compareAndSwap(old, next) {
        const base = load();
        return base.pair.manifest === old && append(base, {manifest: next, audit: base.pair.audit});
      },
    },
  };
}
