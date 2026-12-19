import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixtureHead} from './fixture-head.mjs';
import {sha} from '../verify.mjs';

function fixture() {
  mkdirSync('target', {recursive: true});
  const dir = mkdtempSync('target/test-head-');
  const policy = {active: true, epoch: 1, approved: sha('reviewed')};
  const restart = () => fixtureHead(dir, () => policy);
  assert.equal(restart().enrollment.compareAndSwap(null, sha('initial')), true);
  const old = restart().read();
  const next = {manifest: sha('next'), audit: sha('receipt'), epoch: policy.epoch};
  const publish = () => restart().publish(old, next, sha('reviewed'));
  return {dir, policy, restart, old, next, publish};
}

test('reopening after a lost reply yields the exact pair and refuses a stale second publication', () => {
  const f = fixture();
  assert.equal(f.publish(), true);
  assert.deepEqual(f.restart().read(), f.next);
  assert.equal(f.publish(), false);
  assert.equal(f.restart().enrollment.compareAndSwap(f.old.manifest, sha('racer')), false);
  assert.deepEqual(f.restart().read(), f.next);
  assert.equal(readdirSync(f.dir).length, 2);
});

test('enrollment wins a race and a later enrollment retains the prior audit head', () => {
  const f = fixture();
  assert.equal(f.restart().enrollment.compareAndSwap(f.old.manifest, sha('racer')), true);
  assert.equal(f.publish(), false);
  const current = f.restart().read();
  assert.equal(current.manifest, sha('racer'));
  assert.equal(current.audit, null);
  const g = fixture();
  assert.equal(g.publish(), true);
  assert.equal(g.restart().enrollment.compareAndSwap(g.next.manifest, sha('later')), true);
  assert.equal(g.restart().read().audit, g.next.audit);
});

test('an old policy, revoked grant or different digest leaves the pair unmodified', () => {
  const f = fixture();
  f.policy.epoch++;
  assert.equal(f.publish(), false);
  f.policy.epoch--;
  f.policy.active = false;
  assert.equal(f.publish(), false);
  f.policy.active = true;
  f.policy.approved = sha('other');
  assert.equal(f.publish(), false);
  assert.deepEqual(f.restart().read(), f.old);
  assert.equal(readdirSync(f.dir).length, 1);
});

test('a changed historical head entry invalidates the chain after restart', () => {
  const f = fixture();
  assert.equal(f.publish(), true);
  const path = join(f.dir, '0000000001.json');
  const first = JSON.parse(readFileSync(path));
  first.pair.manifest = sha('altered');
  writeFileSync(path, JSON.stringify(first));
  assert.throws(() => f.restart().read(), /broken head chain/);
});
