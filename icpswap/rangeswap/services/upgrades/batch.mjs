// Executed by the RSX upgrade rehearser against an isolated PocketIC instance.
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, install, intent, ledger, named, setup, waitFor} from '../../test/rehearse.mjs';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {coordinator} from './coordinator.mjs';
import {pocket} from './pocket.mjs';
export {args} from '../../test/chunked.mjs';

const operator = named('upgrades-operator');
const key = f => f.canisterId.toText();
const pause = async f => {
  assert.equal(await f.admin('set_mode', 2), true);
  assert.equal((await f.admin('set_dispatch_paused', true)).paused, true);
};

export async function seed(ctx) {
  const primary = await populate(ctx, 0, false);
  await pause(primary);
  return {primary, before: await inventory(primary, primary.as)};
}

export async function rollback(ctx) {
  const {primary, before} = ctx.state;
  const island = pocket(ctx);
  assert.equal((await island.status(key(primary))).digest, ctx.baseline.wasmSha256);
  assert.deepEqual(await inventory(primary, primary.as), before);
  assert.equal(await island.mode(key(primary)), 2);
  assert.equal(await island.pause(key(primary), false), true);
  await island.setMode(key(primary), 0);
  assert.equal(await primary.desk('submit', primary.payment), 0);
  assert.equal((await primary.token0.history()).log_length, 2n);
  return 'Rejected incompatible KEEP. Original image, frozen position and both ledgers verified before reopening.';
}

async function populate(ctx, mode, fresh = true) {
  const f = await setup(ctx, {fresh});
  const {token0, desk, expires, admin, pic} = f;
  assert.equal(await admin('set_access', operator.toUint8Array(), 3), true);
  await token0.mint(alice, 3004n);
  await token0.approve(alice, 3002n);
  f.payment = intent(1, 4, 3000, {expires});
  assert.equal(await desk('submit', f.payment), 0);
  assert.equal((await waitFor(pic, desk, 1n)).funding.block.some, 1n);
  const position = {
    id: 2n, op: 1, position: 0n, lower: 60, upper: 180, desired0: 3000n, desired1: 0n,
    liquidity: [503033n], minimum0: 0n, minimum1: 0n, other: Principal.anonymous().toUint8Array(),
    limit: 0, order: 0n, fee0: 2n, fee1: 3n, expires, subaccount: [],
  };
  assert.equal(await desk('liquidity', position), 0);
  await waitFor(pic, desk, 2n);
  assert.equal(await desk('liquidity', {...position, op: 7, id: 3n, position: 1n, limit: 120,
    lower: 0, upper: 0, desired0: 0n, liquidity: []}), 0);
  assert.equal((await desk('position', 1n)).order, 1n);
  if (mode) assert.equal(await admin('set_mode', mode), true);
  return f;
}

// Exhaustive for this known fixture only. Inspect physical custody as well as
// the private generated Wire projections under both releases.
async function inventory(f, as) {
  const lp = as(alice);
  const custody = [];
  for (const token of [f.token0, f.token1]) {
    const {log_length, blocks} = await token.history();
    assert.equal(log_length, BigInt(blocks.length), 'fixture exceeded ledger history page');
    const balances = [await token.balance(f.canisterId)];
    for (const owner of [alice, bob]) {
      const principal = owner.toUint8Array();
      const sub = new Uint8Array(32);
      sub[0] = principal.length;
      sub.set(principal, 1);
      balances.push(await token.balance(owner), await token.balance(f.canisterId, sub), await token.allowance(owner));
    }
    custody.push({ledger: token.id.toText(), balances, blocks});
  }
  return {
    metadata: await lp('metadata'), terms: await lp('pool_terms'),
    ticks: await lp('ticks', -887273, 64),
    positions: await lp('positions', alice.toUint8Array(), 0n, 32),
    marker: await lp('position', 1n), orders: await lp('liquidity_receipt', 3n),
    mint: await lp('liquidity_receipt', 2n), balances: await lp('balances'),
    peer: await as(bob)('balances'), ids: await lp('list_operations', 0n, 32),
    deposit: await lp('operation', 1n), role: (await as(operator)('pool_terms')).role,
    activity: await lp('activity_status'), custody,
  };
}

// A successor can expose richer read-only views. Check those against the
// existing projections before opening the market, even on a newly added API.
async function projections(as, frozen) {
  const lp = as(alice);
  const {metadata, marker, ticks} = frozen;
  const unsigned = words => words.reduceRight((n, limb) => (n << 64n) + limb, 0n);
  const market = (await lp('market_snapshot')).some;
  for (const field of ['mode','tick','sqrt','ledger0','ledger1']) assert.deepEqual(market[field], metadata[field]);
  assert.equal(unsigned(market.price_x192), unsigned(metadata.sqrt) ** 2n);
  const rows = await lp('tick_infos', -887273, 32);
  assert.deepEqual(rows.map(t => [t.id, t.negative, unsigned(t.gross), unsigned(t.net)]),
    ticks.map(t => [t.id, t.negative, unsigned(t.gross), unsigned(t.net)]));
  const ids = [];
  for (const {word, bits} of await lp('tick_bitmaps')) {
    let mask = unsigned(bits);
    for (let i = 0; mask; ++i, mask >>= 1n) if (mask & 1n) ids.push((word * 256 + i) * market.spacing);
  }
  assert.deepEqual(ids, ticks.map(t => t.id));
  const owned = await lp('position_page', true, 0n, 32);
  assert.equal(owned.total, 1);
  assert.equal(unsigned(owned.rows[0].liquidity), unsigned(marker.liquidity));
  for (const field of ['id','lower','upper','principal0','principal1','income0','income1']) {
    assert.equal(owned.rows[0][field], marker[field]);
  }
  const book = await lp('limit_orders', true);
  assert.equal(book.upper.length, 1);
  assert.deepEqual(book.lower, []);
  assert.equal(book.upper[0].position, marker.id);
  for (const field of ['order','placed','limit','lower','upper']) assert.equal(book.upper[0][field], marker[field]);
  const privateBook = await as(bob)('limit_orders', true);
  assert.deepEqual([privateBook.lower, privateBook.upper], [[], []]);
}

export async function verify(ctx) {
  const {pic, sender, state: {primary, before}} = ctx;
  assert.deepEqual(await inventory(primary, primary.as), before);
  const factory = await pic.createCanister({sender, controllers: [sender], cycles: 100_000_000_000_000n});
  const restricted = await populate(ctx, 1);
  const interrupted = await populate(ctx, 0);
  const changed = await populate(ctx, 0);
  const unresolved = await populate(ctx, 2);
  const fixtures = new Map([restricted, primary, interrupted, changed, unresolved].map(f => [key(f), f]));
  const controllers = (f, list) => pic.updateCanisterSettings({sender, canisterId: f.canisterId, controllers: list});
  for (const f of fixtures.values()) await controllers(f, [sender, factory]);

  const island = pocket(ctx, async (target, as, image) => {
    const state = await inventory(fixtures.get(target), as);
    if (image.wire.market_snapshot) await projections(as, state);
    return state;
  });
  const {from, to} = island.artifacts(1, 2);
  const donor = named('direct-inbound');
  const targets = [...fixtures.keys()];
  const members = new Map(targets.map(id => [id, id === key(primary) ? to : from]));
  const grant = {active: true, assumeUnpaused: !ctx.baseline.wire.operator_health, operator: sender.toText(), governance: sender.toText(), factory: factory.toText(),
    targets, from, to, members, fixtureDonor: donor.toText(),
    fixtureModeCounts: ctx.baseline.wire.operator_limits ? null : new Map([
      [key(restricted), 1], [key(interrupted), 0], [key(changed), 0], [key(unresolved), 1],
    ])};
  const directory = fileURLToPath(new URL('target/', import.meta.url));
  mkdirSync(directory, {recursive: true});
  const work = mkdtempSync(directory + 'run-');
  const open = (changes = {}) => coordinator(work, {...island, ...changes}, batch => ({...grant, batch}));
  const tasks = () => open().read()[0].tasks;
  const task = f => tasks().find(t => t.plan.target === key(f));
  const retry = f => open().retry('trial', task(f).plan.id);

  // The local proposal fixture is independent of observed management state.
  grant.targets = [];
  await assert.rejects(open().admit('bad'), /1–1000/);
  grant.targets = Array(1001).fill(key(primary));
  await assert.rejects(open().admit('bad'), /1–1000/);
  grant.targets = [key(primary), key(primary)];
  await assert.rejects(open().admit('bad'), /duplicate/);
  grant.targets = [alice.toText()];
  await assert.rejects(open().admit('bad'), /unknown pool/);
  grant.targets = targets;
  grant.to = {...to, digest: '0'.repeat(64)};
  await assert.rejects(open().admit('bad'), /unapproved candidate/);
  grant.to = to;
  await controllers(restricted, [sender, factory, alice]);
  await assert.rejects(open().admit('bad'), /controller drift/);
  await controllers(restricted, [sender, factory]);
  assert.deepEqual(open().read(), []);

  // A genuinely registry-activated source must not cross the standalone
  // fence, even under the same controller set and an approved grant.
  const managed = await install(ctx, ctx.baseline.wasm, ctx.baseline.constructor.encode([null]));
  const [a, b] = [await ledger(ctx, managed, 2n), await ledger(ctx, managed, 3n)]
    .sort((a, b) => a.id.toText() < b.id.toText() ? -1 : 1);
  const call = async (principal, name, ...args) => {
    const method = ctx.baseline.wire[name];
    const request = {sender: principal, canisterId: managed, method: method.methodName, arg: method.encodeRequest(args)};
    return method.decodeResponse(await pic.updateCall(request));
  };
  await controllers({canisterId: managed}, [sender, factory]);
  assert.equal(await call(sender, 'authorize_registry', factory.toUint8Array()), true);
  assert.equal(await call(factory, 'activate_pool', 7n, alice.toUint8Array(), a.id.toUint8Array(),
    b.id.toUint8Array(), a.fee, b.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  const bound = managed.toText();
  members.set(bound, from);
  grant.targets = [bound];
  assert.deepEqual(await island.registration(bound, false), {registry: factory.toText(), creation: '7', retired: false});
  await assert.rejects(open().admit('managed'), /requires governed transition/);
  assert.equal((await island.status(bound)).digest, from.digest);
  assert.deepEqual(await island.backups(bound), []);
  grant.targets = targets;
  members.delete(bound);
  const original = await open().admit('trial');
  assert.equal(await island.dispatchPaused(key(restricted), false), grant.assumeUnpaused ? null : false);
  await assert.rejects(open().admit('busy'), /busy/);
  await assert.rejects(retry(restricted), /busy/);
  await controllers(restricted, [sender]);
  const installs = [];
  let polls = 0;
  await open({
    async pause(target, paused) {
      const idle = await island.pause(target, paused);
      if (target === key(unresolved) && paused && ++polls <= 3) return false;
      return idle;
    },
    async install(target) {
      installs.push(target);
      if (target === key(unresolved)) throw Error('simulated unknown network delivery');
      await island.install(target);
      if (target === key(interrupted)) throw Error('simulated lost KEEP reply');
      if (target === key(changed)) {
        const ledger = pic.createActor(idlFactory, changed.token0.id);
        ledger.setPrincipal(donor);
        await changed.token0.mint(donor, 3n);
        const transfer = await ledger.icrc1_transfer({to: {owner: changed.canisterId, subaccount: []},
          amount: 1n, fee: [2n], created_at_time: [], memo: [], from_subaccount: []});
        assert.equal(transfer.Ok, 2n);
      }
    },
  }).run();

  assert.deepEqual(tasks().map(t => [t.stage, t.failed]), [
    ['Admitted', true], ['Skipped', false], ['Installing', true], ['Verify', true], ['Installing', true],
  ], JSON.stringify(tasks().map(t => t.events.at(-1))));
  assert.match(task(restricted).events.at(-1).error, /controller drift/);
  assert.match(task(interrupted).events.at(-1).error, /lost KEEP reply/);
  assert.match(task(changed).events.at(-1).error, /inventory mismatch/);
  assert.equal(task(changed).events.findLast(e => e.kind === 'compare').drift.kind, 'direct-inbound');
  assert.deepEqual(installs, [key(interrupted), key(changed), key(unresolved)]);
  assert.equal(polls, 4);
  assert.equal(task(unresolved).events.filter(x => x.kind === 'wait').length, 3);
  assert.match(task(unresolved).events.at(-1).error, /unknown network delivery/);
  await open({install: () => assert.fail('unresolved delivery must remain held')})
    .retry('trial', task(unresolved).plan.id);
  assert.equal(task(unresolved).stage, 'Installing');
  assert.match(task(unresolved).events.at(-1).error, /outcome unresolved/);
  assert.deepEqual(await island.backups(key(unresolved)), [task(unresolved).backup]);
  assert.equal((await island.status(key(unresolved))).state, 'stopped');
  assert.equal((await island.status(key(unresolved))).digest, from.digest);
  assert.equal(await island.mode(key(changed)), 2);
  assert.deepEqual(await island.backups(key(changed)), [task(changed).backup]);
  assert.equal((await island.status(key(interrupted))).state, 'stopped');
  await assert.rejects(open().admit('overlap'), /unresolved/);
  await assert.rejects(open().admit('trial'), /already admitted/);
  await assert.rejects(open().retry('different', task(interrupted).plan.id), /not a failed/);
  await assert.rejects(retry(primary), /not a failed/);

  await controllers(restricted, [sender, factory]);
  grant.operator = alice.toText();
  await assert.rejects(retry(restricted), /revoked/);
  grant.operator = sender.toText();
  grant.to = {...to, version: 3};
  await assert.rejects(retry(restricted), /candidate changed/);
  grant.to = to;
  members.delete(key(restricted));
  await assert.rejects(retry(restricted), /membership changed/);
  members.set(key(restricted), from);
  assert.equal(task(restricted).attempts, 1);

  // The maintenance window does not grant permission to lift an unrelated
  // dispatch hold. Older sources lack the query, so inject that read there.
  await island.pause(key(restricted), true);
  const externalHold = grant.assumeUnpaused ? {dispatchPaused: async () => true} : {};
  await open(externalHold).retry('trial', task(restricted).plan.id);
  assert.match(task(restricted).events.at(-1).error, /external dispatch hold/);
  assert.equal(await island.mode(key(restricted)), 1);
  assert.deepEqual(await island.backups(key(restricted)), []);
  await island.pause(key(restricted), false);

  // Snapshot is complete. Revoke at the commit boundary, then reopen the
  // journal and prove the same snapshot is used on the subsequent retry.
  await open({
    async backup(target) {
      const saved = await island.backup(target);
      grant.active = false;
      return saved;
    },
  }).retry('trial', task(restricted).plan.id);
  assert.equal(task(restricted).stage, 'Ready');
  assert.match(task(restricted).events.at(-1).error, /inactive/);
  assert.equal((await island.status(key(restricted))).digest, from.digest);
  grant.active = true;
  const backup = task(restricted).backup;
  // Lose the unpause reply after dispatch actually starts. No mode mutation
  // has been sent yet and the pool must still be held in mode 2.
  await open({async pause(target, paused) {
    const idle = await island.pause(target, paused);
    if (!paused) throw Error('simulated lost dispatch reply');
    return idle;
  }}).retry('trial', task(restricted).plan.id);
  assert.equal(task(restricted).stage, 'Unpause', task(restricted).events.at(-1).error);
  assert.equal(await island.mode(key(restricted)), 2);
  assert.deepEqual(await island.backups(key(restricted)), [backup]);
  await retry(restricted);
  assert.deepEqual(task(restricted).backup, backup);
  assert.equal(task(restricted).attempts, 5);

  // The new object is built solely from the policy, live status and disk.
  const neverInstall = () => assert.fail('must never resubmit ambiguous KEEP');
  await open({install: neverInstall, async setMode(target, mode) {
    await island.setMode(target, mode);
    throw Error('simulated lost mode reply');
  }}).retry('trial', task(interrupted).plan.id);
  assert.equal(task(interrupted).stage, 'Restoring', task(interrupted).events.at(-1).error);
  assert.equal(await island.mode(key(interrupted)), 0);
  assert.deepEqual(await island.backups(key(interrupted)), [task(interrupted).backup]);
  await open({install: neverInstall, setMode: () => assert.fail('must never replay mode change')})
    .retry('trial', task(interrupted).plan.id);
  assert.equal(task(interrupted).attempts, 3);
  assert.deepEqual(tasks().map(t => t.stage), ['Done', 'Skipped', 'Done', 'Verify', 'Installing'],
    JSON.stringify(tasks().map(t => t.events.at(-1))));
  for (const [f, mode] of [[restricted, 1], [interrupted, 0]]) {
    assert.equal(await island.mode(key(f)), mode);
    assert.equal(await island.dispatchPaused(key(f), true), ctx.current.wire.operator_health ? false : null);
    assert.deepEqual(await island.backups(key(f)), []);
    assert.equal((await island.status(key(f))).digest, to.digest);
    assert.equal(task(f).events.filter(x => x.stage === 'Installing' && x.kind === 'advance').length, 1);
    assert.equal(task(f).events.filter(x => x.kind === 'compare' && x.digest === task(f).frozenHash).length, 2);
    assert.equal(await f.desk('submit', f.payment), 0);
    assert.equal(await f.desk('submit', {...f.payment, amount: 10n}), 2);
    assert.equal((await f.token0.history()).log_length, 2n);
  }
  await assert.rejects(retry(interrupted), /not a failed/);
  await changed.token0.mint(changed.canisterId, 1n);
  await retry(changed);
  assert.equal(task(changed).events.findLast(e => e.kind === 'compare').drift.kind, 'unexplained');
  assert.equal(task(changed).stage, 'Verify');
  assert.match(task(changed).events.at(-1).error, /inventory mismatch/);
  assert.equal(await island.mode(key(changed)), 2);
  assert.deepEqual(tasks().map(t => t.plan), original.tasks.map(t => t.plan));
  assert.equal(open().read()[0].commitment, original.commitment);
  return 'J21 verified two upgrades, one skip, one held drift case, one unresolved delivery. Journal ' + work + '/batches.json';
}
