// The RSX runner upgrades one primary canister. The actual coordinator then
// skips that target and exercises the two other targets against PocketIC.
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {alice, intent, named, setup, waitFor} from '../../../test/rehearse.mjs';
import {coordinator} from '../coordinator.mjs';
import {pocket, sha} from '../pocket.mjs';
import {retention} from './retention.mjs';
export {args} from '../../../test/chunked.mjs';

const key = f => f.canisterId.toText();
const clearHistory = 'clearPoolUpgradeTaskHis', clearErrors = 'clearUpgradeFailedPoolList';
const dependencies = JSON.parse(readFileSync(new URL('./inputs.json', import.meta.url), 'utf8'));
for (const [file, hash] of Object.entries(dependencies)) {
  assert.equal(sha(readFileSync(new URL(file, import.meta.url))), hash, 'review changed input ' + file);
}
const implementation = sha(readFileSync(new URL('./retention.mjs', import.meta.url)));
const funding = async (ctx, fresh) => {
  const f = await setup(ctx, {fresh});
  await f.token0.mint(alice, 704n);
  await f.token0.approve(alice, 702n);
  const request = intent(1, 4, 700, {expires: f.expires});
  assert.equal(await f.desk('submit', request), 0);
  assert.equal((await waitFor(f.pic, f.desk, 1n)).funding.state, 4);
  assert.equal((await f.desk('balances')).available0, 700n);
  return f;
};

export async function seed(ctx) {
  const f = await funding(ctx, false);
  assert.equal(await f.admin('set_mode', 2), true);
  assert.equal((await f.admin('set_dispatch_paused', true)).paused, true);
  return f;
}

export async function verify(ctx) {
  const {pic, sender, state: primary} = ctx;
  assert.equal((await primary.desk('balances')).available0, 700n);
  const factory = await pic.createCanister({sender, controllers: [sender], cycles: 100_000_000_000_000n});
  const restored = await funding(ctx, true), held = await funding(ctx, true);
  const fixtures = new Map([primary, restored, held].map(f => [key(f), f]));
  for (const {canisterId} of fixtures.values()) {
    await pic.updateCanisterSettings({sender, canisterId, controllers: [sender, factory]});
  }
  async function custody(f) {
    const rows = [];
    for (const token of [f.token0, f.token1]) {
      const blocks = await token.history();
      assert.equal(blocks.log_length, BigInt(blocks.blocks.length));
      rows.push({id: token.id.toText(), vault: await token.balance(f.canisterId),
        alice: await token.balance(alice), blocks: blocks.blocks});
    }
    return rows;
  }
  const island = pocket(ctx, async (id, as) => {
    const user = as(alice);
    return {metadata: await user('metadata'), terms: await user('pool_terms'),
      balances: await user('balances'), receipt: await user('operation', 1n), custody: await custody(fixtures.get(id))};
  });
  const {from, to} = island.artifacts(1, 2);
  if (!ctx.baseline.wire.operator_limits) {
    // The setup writes are counted only for this reviewed legacy fixture pair.
    assert.equal(from.digest, 'ad41c0a34103bf9f174d407871f4a83ff335b9482a45a61d05eefe97ce4b7bb9');
    assert.equal(to.digest, 'c8ffbfe1c1e76eb1522f1272456a74e618250374d4a820ad648fc74230736015');
  }
  const root = fileURLToPath(new URL('target/', import.meta.url));
  mkdirSync(root, {recursive: true});
  const directory = mkdtempSync(root + 'trial-');
  const governance = sender.toText();
  const scope = {governance, factory: factory.toText(), active: true};
  const policy = batch => ({...scope, batch, operator: governance, from, to, targets: [...fixtures.keys()],
    members: new Map([...fixtures.keys()].map(id => [id, id === key(primary) ? to : from])),
    fixtureModeCounts: ctx.baseline.wire.operator_limits ? null : new Map([[key(restored), 0], [key(held), 0]])});
  const sends = [];
  const service = coordinator(directory, {...island, async install(id) {
    sends.push(id);
    if (id === key(held)) throw Error('indeterminate KEEP delivery');
    await island.install(id);
    throw Error('simulated lost KEEP reply after commit');
  }}, policy);
  const admin = named('history-admin').toText();
  const grant = {...scope, actor: admin, admins: [admin], epoch: 1};
  const views = () => retention(directory, () => grant);
  const approve = (method, keys) => {
    const card = views().review(method, keys, 'Reviewed final mode, module hash and receipt');
    grant.approved = card.id;
    return card;
  };
  const id = f => 'trial/' + key(f);
  await service.admit('trial');
  assert.equal(views().getPoolUpgradeTaskHisList().length, 3);
  assert.throws(() => approve(clearHistory, [id(primary)]), /active or unresolved/);
  await service.run();
  assert.deepEqual(sends, [key(restored), key(held)]);
  assert.deepEqual(service.read()[0].tasks.map(t => [t.stage, t.failed]), [
    ['Skipped', false], ['Installing', true], ['Installing', true],
  ]);
  assert.equal(views().getUpgradeFailedPoolList().filter(e => e.clearable).length, 0);
  const stale = approve(clearHistory, [id(primary)]);
  await service.retry('trial', id(restored));
  assert.equal(service.read()[0].tasks[1].stage, 'Done');
  assert.throws(() => views()[clearHistory](stale), /stale review/);
  const [settled, unresolved] = views().getUpgradeFailedPoolList();
  assert.equal(settled.clearable, true);
  assert.equal(unresolved.clearable, false);
  assert.throws(() => approve(clearErrors, [settled.key, unresolved.key]), /active or unresolved/);
  assert.throws(() => approve(clearHistory, [id(held)]), /active or unresolved/);

  // One PocketIC tick at a time, including management updates.
  const pools = async () => {
    const rows = [];
    for (const f of fixtures.values()) rows.push({
      status: await island.status(key(f)), backups: await island.backups(key(f)), custody: await custody(f),
    });
    return rows;
  };
  const observed = async () => ({
    journal: sha(readFileSync(directory + '/batches.json')),
    sends: [...sends],
    balances: await restored.desk('balances'), receipt: await restored.desk('operation', 1n),
    pools: await pools(),
  });
  const before = await observed();
  assert.equal(before.pools[2].status.state, 'stopped');
  assert.equal(before.pools[2].backups.length, 1);
  assert.equal(before.pools[2].status.digest, from.digest);
  assert.equal(before.pools[1].status.digest, to.digest);
  assert.equal(before.balances.available0, 700n);
  assert.equal(before.receipt.funding.state, 4);
  assert.deepEqual(sends, [key(restored), key(held)]);
  const reviewed = approve(clearHistory, [id(primary), id(restored)]);
  grant.admins = [];
  assert.throws(() => views()[clearHistory](reviewed), /unauthorized/);
  grant.admins = [admin];
  views()[clearHistory](reviewed);
  assert.deepEqual(views().getPoolUpgradeTaskHis(key(primary)), []);
  assert.deepEqual(views().getPoolUpgradeTaskHisList().map(e => e.key), [id(held)]);
  assert.equal(views().getUpgradeFailedPoolList().length, 2);
  const failureReview = approve(clearErrors, [settled.key]);
  views()[clearErrors](failureReview);
  assert.deepEqual(views().getUpgradeFailedPoolList(), [unresolved]);
  assert.deepEqual(views().audit(), [reviewed, failureReview]);
  assert.deepEqual(views()[clearErrors](failureReview), failureReview);
  assert.deepEqual(await observed(), before);
  await assert.rejects(service.admit('overlap'), /unresolved target/);
  await assert.rejects(service.retry('trial', id(restored)), /not a failed task/);
  assert.equal(service.read()[0].tasks[1].events.filter(e => e.kind === 'failed').length, 1);
  assert.deepEqual(await observed(), before);
  return 'J21 retained 3 tasks and 2 original failures. Hid one Done, one Skipped and one settled failure. '
    + 'Stopped target, snapshot, both ledger histories, target versions and journal unchanged. SHA256 '
    + before.journal + ' head ' + failureReview.id + ' implementation ' + implementation
    + ' dependencies ' + sha(JSON.stringify(dependencies)) + ' directory ' + directory;
}
