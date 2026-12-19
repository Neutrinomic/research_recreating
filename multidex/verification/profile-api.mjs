// D-03. Fresh PocketIC scenario using the local ledger setup in paths.sh.
// Caller identity comes from the IC message. Two tabs retain independent
// revisions for the same principal, and no display name authorizes payment.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, cy, checkReceipt, identity, installLedgers, memo, nowNs}
  from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const DAY = 86_400_000, SECOND = 1_000_000_000n;
const [don, eve, fay] = [5, 6, 7].map(identity);
const users = [alice, bo, cy, don, eve, fay];
const shortId = who => who.toText().split('-')[0].toUpperCase();
const namePattern = /^[A-Z][a-z]+-[A-Z][a-z]+-[1-9][0-9]{1,3}$/;

function created(p, who, last, recent, promoted = false) {
  assert.deepEqual([...p.owner], [...who.toUint8Array()]);
  assert.deepEqual([p.code, p.short_id, p.changes, p.promoted, p.last, p.recent],
    [0, shortId(who), 0, promoted, last, recent]);
  assert.match(p.username, namePattern);
  assert.ok(p.created_ns > 0n && p.revision > 0n);
  return p;
}

function changed(before, after, fields) {
  assert.ok(after.revision > before.revision);
  assert.deepEqual(after, {...before, ...fields, revision: after.revision});
  return after;
}

export async function seed(ctx) {
  const {pic, canisterId, baseline} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const [usd, btc] = await installLedgers(ctx, [cy, don]);
  for (const l of [usd, btc]) {
    assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
  }
  const journal = () => admin('reserve_status', usd.asset);
  const original = await journal();
  const histories = () => Promise.all([usd.blocks(), btc.blocks()]);
  const uncredited = await histories();
  const wallet = async (who, member, free = 0n) => {
    const w = await as(who, 'wallet');
    assert.equal(w.member, member, who.toText() + ' custody seat');
    assert.deepEqual(w.assets.map(a => [a.free, a.held, a.locked]),
      w.assets.map(a => [a.asset === usd.asset ? free : 0n, 0n, 0n]));
  };
  function tab(who) {
    const read = async () => ({...await as(who, 'my_profile')});
    async function draw(...args) {
      const before = await read();
      for (let attempt = 0; attempt < 4; ++attempt) {
        const row = {...await as(who, ...args)};
        if (row.code !== 7) return row;
        assert.deepEqual(await read(), before, 'a refused draw must not spend a name change');
        await pic.tick(2);
      }
      assert.fail('profile draw did not complete');
    }
    return {
      read,
      open: (last = '', recent = []) => draw('open_profile', last, recent),
      rename: revision => draw('regenerate_name', revision),
      save: async (revision, last, recent) =>
        ({...await as(who, 'save_preferences', revision, last, recent)}),
    };
  }
  async function missing(who, promoted = false) {
    const p = await tab(who).read();
    assert.deepEqual([...p.owner], [...who.toUint8Array()]);
    assert.deepEqual([p.code, p.promoted, p.username, p.last, p.recent], [8, promoted, '', '', []]);
  }
  async function refused(client, attempt, current, code) {
    assert.deepEqual(await attempt, {...current, code});
    assert.deepEqual(await client.read(), current, 'rejected edit must leave the entire record unchanged');
  }

  for (const who of [Principal.anonymous(), ctx.sender]) {
    for (const cmd of [['my_profile'], ['open_profile', 'ICP', ['ICP']],
      ['save_preferences', 0n, 'ICP', []], ['regenerate_name', 0n], ['my_profile']]) {
      const p = await as(who, ...cmd);
      assert.deepEqual([p.code, p.username, p.last, p.recent], [1, '', '', []]);
    }
  }
  const [a, b, c, d, e, f] = users.map(tab);
  const otherTab = tab(Principal.fromText(alice.toText()));
  await missing(alice);
  assert.equal((await a.rename(0n)).code, 8);
  const initial = created(await a.open('ckBTC', ['ckBTC', 'ICP']), alice, 'ckBTC', ['ckBTC', 'ICP']);
  const stale = await otherTab.open('ckSOL', ['ckSOL']);
  assert.deepEqual(stale, initial, 'a populated backend selection wins over local fallback');
  const blank = created(await b.open(), bo, '', []);
  const bob = changed(blank, await b.open('ckETH', ['ckETH']), {last: 'ckETH', recent: ['ckETH']});
  assert.deepEqual(await b.open('ICP', ['ICP']), bob);
  const carol = created(await c.open('ICP', []), cy, 'ICP', []);
  assert.deepEqual(await c.open('ckBTC', ['ckBTC']), carol, 'backend last market alone wins');

  // Count Unicode scalar values rather than bytes or UTF-16 code units.
  const limit = '🪙'.repeat(32), over = limit + '界';
  const eight = Array.from({length: 8}, (_, i) => '🪙'.repeat(31) + String.fromCodePoint(0x1f300 + i));
  assert.equal((await d.open(over, [])).code, 5);
  await missing(don);
  let current = changed(initial, await a.save(initial.revision, limit, eight), {last: limit, recent: eight});
  await refused(otherTab, otherTab.save(stale.revision, 'ICP', []), current, 10);
  await refused(otherTab, otherTab.rename(stale.revision), current, 10);
  for (const [last, recent] of [[over, []], ['ICP', [...eight.slice(0, 7), over]],
    ['ICP', [...eight, 'ninth']]]) {
    await refused(a, a.save(current.revision, last, recent), current, 5);
  }
  assert.deepEqual(await b.read(), bob);
  assert.deepEqual(await c.read(), carol);
  const names = new Set([initial.username]);
  for (let changes = 1; changes <= 5; ++changes) {
    const next = await a.rename(current.revision);
    assert.match(next.username, namePattern);
    names.add(next.username);
    current = changed(current, next, {changes, username: next.username});
    assert.deepEqual(await otherTab.read(), current);
  }
  assert.ok(names.size > 1, 'regeneration must not only increment a counter');
  await refused(otherTab, otherTab.rename(current.revision), current, 13);
  current = changed(current, await otherTab.save(current.revision, '', ['ckSOL']),
    {last: '', recent: ['ckSOL']});
  assert.deepEqual(await a.read(), current);
  assert.deepEqual(await a.open('ICP', ['ICP']), current, 'backend recents alone win');
  const draft = created(await e.open('old', ['old']), eve, 'old', ['old']);
  const touched = created(await f.open('kept', ['kept']), fay, 'kept', ['kept']);

  // Opening, naming and editing alone must not allocate a custody seat,
  // append a custody decision or change a ledger balance.
  for (const who of users) {
    await wallet(who, false);
    assert.deepEqual(await as(who, 'my_transfers'), []);
  }
  assert.equal(await as(alice, 'order', btc.asset, 99n, 0, btc.unit, 100_000_000n, 0, 0n), 4);
  assert.deepEqual(await journal(), original);
  assert.deepEqual(await histories(), uncredited);

  // The same key belongs to five independent customers. Preparing or even
  // signing a transfer is insufficient for promotion until credit posts.
  const key = 801n, expires = await nowNs(pic) + 600n * SECOND;
  const amount = n => BigInt(n) * usd.unit;
  const prepare = async (who, method, value) => {
    assert.equal(await as(who, method, usd.asset, value, key, expires), 0);
    await wallet(who, true);
    const r = await as(who, 'transfer_status', key);
    assert.deepEqual([r.status, r.amount, r.attempts], [1, value, 0]);
    return r;
  };
  await prepare(eve, 'prepare_pull', amount(1));
  assert.equal((await journal()).revision, original.revision + 1n);
  assert.equal(await as(eve, 'cancel_transfer', key), 0);
  assert.deepEqual(await e.read(), draft);
  await prepare(alice, 'prepare_pull', amount(2));
  const pending = await prepare(cy, 'prepare_push', amount(4));
  assert.deepEqual(await c.read(), carol);
  const approval = await usd.approve(alice, amount(2), key, expires);
  assert.deepEqual(await a.read(), current);

  async function execute(who, id, value, pull) {
    assert.equal(await as(who, 'execute_transfer', id), 0);
    let r = await as(who, 'transfer_status', id);
    for (let i = 0; i < 50 && r.status === 2; ++i) {
      await pic.tick(2);
      r = await as(who, 'transfer_status', id);
    }
    assert.deepEqual([r.status, r.asset, r.amount, r.attempts], [4, usd.asset, value, 1]);
    await checkReceipt(usd, r.block, {from: pull ? who : canisterId, to: pull ? canisterId : who,
      amount: value, key: id, created: r.created, pull});
    assert.equal(await as(who, 'execute_transfer', id), 0);
    assert.deepEqual(await as(who, 'transfer_status', id), r);
    return r;
  }
  const posted = await execute(alice, key, amount(2), true);
  assert.equal(posted.block, approval + 1n);
  assert.equal((await usd.allowance(alice, key)).allowance, 0n);
  assert.deepEqual(await otherTab.read(), {...current, promoted: true});
  await wallet(alice, true, amount(2));

  async function claim(who, value, block, created) {
    await checkReceipt(usd, block, {from: who, to: canisterId, amount: value, key, created, pull: false});
    const cmd = ['claim_push', usd.asset, value, key, block];
    assert.equal(await as(who, ...cmd), 0);
    assert.equal(await as(who, ...cmd), 0);
    const r = await as(who, 'transfer_status', key);
    assert.deepEqual([r.kind, r.status, r.amount, r.block], [3, 4, value, block]);
    await wallet(who, true, value);
  }
  const direct = await usd.push(bo, amount(3), key);
  assert.deepEqual(await b.read(), bob);
  await wallet(bo, false);
  await claim(bo, amount(3), direct);
  assert.deepEqual(await b.read(), {...bob, promoted: true});

  // A prepared push binds its exact creation timestamp as well as the
  // sender, amount, fee, recipient and memo. Unclaimed funds confer no rights.
  const sent = await usd.as(cy).icrc1_transfer({
    from_subaccount: [], to: account(canisterId), amount: amount(4), fee: [usd.fee],
    memo: [memo(key)], created_at_time: [pending.created],
  });
  assert.ok('Ok' in sent);
  assert.equal(await as(cy, 'claim_push', usd.asset, amount(4), key, direct), 15);
  assert.deepEqual(await c.read(), carol);
  await wallet(cy, true);
  await claim(cy, amount(4), sent.Ok, pending.created);
  assert.deepEqual(await c.read(), {...carol, promoted: true});

  // Credit and then completely pay out a customer who has never opened
  // a profile. A subsequent first open must remember that earlier credit.
  await claim(don, amount(5), await usd.push(don, amount(5), key));
  await missing(don, true);
  const net = amount(5) - usd.fee;
  assert.equal(await as(don, 'prepare_withdraw', usd.asset, net, 802n, expires), 0);
  await execute(don, 802n, net, false);
  await wallet(don, true);
  await missing(don, true);
  const funded = await journal(), blocks = await histories();
  assert.deepEqual([funded.valid, funded.exact, funded.actual, funded.liabilities, funded.locked,
    funded.fees, funded.pending_pushes, funded.unresolved], [true, true, amount(9), amount(9), 0n, 0n, 0, 0]);
  assert.deepEqual(blocks[1], uncredited[1]);
  assert.equal(blocks[0].length, uncredited[0].length + 6);

  // A read just before expiry does not renew Eve's draft, even with a
  // cancelled deposit on her account. Opening Fay's draft renews only Fay.
  async function advance(ms) { await pic.advanceTime(ms); await pic.tick(2); }
  await advance(6 * DAY);
  assert.deepEqual(await f.open('ignored', []), touched);
  await advance(DAY - 1000);
  assert.deepEqual(await e.read(), draft);
  await advance(2000);
  await missing(eve);
  assert.deepEqual(await f.read(), touched);
  const fresh = created(await e.open(), eve, '', []);
  assert.ok(fresh.created_ns >= draft.created_ns + 7n * 86_400n * SECOND);
  assert.ok(fresh.revision > draft.revision);
  await refused(e, e.save(draft.revision, 'old', ['old']), fresh, 10);
  await refused(e, e.rename(draft.revision), fresh, 10);
  await missing(don, true);
  const late = created(await d.open('ICP', []), don, 'ICP', [], true);
  await advance(6 * DAY);
  await missing(fay);
  assert.deepEqual(await e.read(), fresh);
  assert.deepEqual(await d.read(), late);
  for (const [client, p] of [[a, current], [b, bob], [c, carol]]) {
    assert.deepEqual(await client.read(), {...p, promoted: true});
  }
  for (const [i, who] of users.entries()) {
    await wallet(who, who !== fay, i < 3 ? amount(i + 2) : 0n);
  }
  assert.deepEqual(await journal(), funded);
  assert.deepEqual(await histories(), blocks);
  assert.equal(await usd.reserve(), amount(9));
  assert.deepEqual(await Promise.all([alice, bo, cy, don].map(who => usd.balance(who))),
    [usd.initial - amount(2) - 2n * usd.fee, usd.initial - amount(3) - usd.fee,
      usd.initial - amount(4) - usd.fee, usd.initial - 2n * usd.fee]);
  const result = {renames: 5, quotaCode: 13, preferenceLimits: [8, 32], staleWrites: 4,
    draftsExpired: 2, promoted: 4, pulls: 1, directPushes: 2, preparedPushes: 1,
    withdrawals: 1, custodyAtoms: String(funded.actual)};
  console.log(JSON.stringify(result));
  return result;
}
