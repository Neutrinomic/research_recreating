// Local PocketIC. Create paid registry generations and use the real ledgers
// so the KEEP must preserve both an LP claim and an owner's reserved payout.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {deadline, intent, named, waitFor} from '../../test/rehearse.mjs';
import {bytes, client, install, seed} from '../registry/test/wallet.mjs';
export {args} from '../registry/test/wallet.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;

export async function pull(pic, wire, id, owner, token, fees, index, request, amount) {
  const desk = client(pic, id, wire, owner);
  const start = await token.balance(id);
  await token.mint(owner, amount + 2n * token.fee);
  const approval = await token.as(owner).icrc2_approve({
    spender:{owner:id, subaccount:[]}, amount:amount + token.fee, expected_allowance:[0n],
    from_subaccount:[], fee:[token.fee], expires_at:[fees.expires], memo:[], created_at_time:[],
  });
  assert.ok('Ok' in approval);
  assert.equal(await desk('submit', intent(request, 4, amount, {...fees, zero_for_one:index === 0})), 0);
  assert.equal((await waitFor(pic, desk, request)).funding.state, 4);
  assert.equal(await token.balance(owner), 0n);
  assert.equal(await token.balance(id), start + amount);
}

async function populate(ctx, f, source, ordinal, mode, withHold) {
  const {pic, canisterId, sender} = ctx;
  const {gov, govern, b, x, y, bank, token} = f;
  const {wire, wasm, arg} = source;
  const tier = [3000, 500][ordinal];
  const id = await install(ctx, wasm, arg);
  assert.equal(await client(pic, id, wire, sender)('authorize_registry', bytes(canisterId)), true);
  await pic.updateCanisterSettings({canisterId:id, sender, controllers:[gov, canisterId]});
  assert.equal(await govern('queue_pool', bytes(id)), 0);
  const number = BigInt(2 + 2 * ordinal);
  const expires = await deadline(pic);
  const pass = await b('issue', number, y, x, tier, 3n, expires);
  assert.equal(pass.state, 4);
  const opened = await b('create_pool', number + 1n, pass.ticket, [0n, 1n << 32n, 0n], expires);
  const {creation} = opened;
  assert.deepEqual([opened.state, opened.pool], [2, bytes(id)]);
  assert.ok(creation > 0n);
  const ledgers = [bank, token].sort((a,b) => a.id.toText() < b.id.toText() ? -1 : 1);
  const [left, right] = ledgers;
  const entry = (await govern('pool_by_creation', creation)).some;
  assert.deepEqual(entry, {id:bytes(id), creation, phase:3, creator:bytes(f.bob),
    ledger0:bytes(left.id), ledger1:bytes(right.id), tier, spacing:ordinal ? 10 : 60, hash:source.hash});

  // Always move past creator-only operation before using restricted mode.
  const admin = client(pic, id, wire, gov);
  assert.equal(await admin('set_mode', 0), true);
  const lp = named('registered/lp/' + creation), trader = named('registered/trader/' + creation);
  const fees = {fee0:left.fee, fee1:right.fee, expires:await deadline(pic)};
  const maker = client(pic, id, wire, lp), taker = client(pic, id, wire, trader);
  await pull(pic, wire, id, lp, left, fees, 0, 1n, 3000n);
  await pull(pic, wire, id, lp, right, fees, 1, 2n, 3000n);
  const mint = {...fees, id:3n, op:1, position:0n, lower:-60, upper:60, desired0:3000n,
    desired1:3000n, liquidity:[], minimum0:0n, minimum1:0n, other:bytes(Principal.anonymous()),
    limit:0, order:0n, subaccount:[]};
  assert.equal(await maker('liquidity', mint), 0);
  await waitFor(pic, maker, mint.id);
  const position = await maker('position', 1n);
  assert.deepEqual([position.owner, position.principal0, position.principal1], [bytes(lp), 2999n, 2999n]);
  await pull(pic, wire, id, trader, right, fees, 1, 1n, 500n);
  let hold = null, pending = null;
  if (withHold) {
    hold = intent(2n, 5, 100n, {...fees, zero_for_one:false});
    const tip = await height(right);
    await right.admin.set_fee(right.fee + 1n);
    try {
      assert.equal(await taker('submit', hold), 0);
      pending = await waitFor(pic, taker, hold.id, r => r.output.state === 7);
    } finally {
      await right.admin.set_fee(right.fee);
    }
    assert.deepEqual([pending.settled, pending.output.gross, pending.output.fee, pending.output.block],
      [false, 100n, right.fee, null]);
    assert.equal(await height(right), tip);
  }
  if (mode !== 0) assert.equal(await admin('set_mode', mode), true);
  await pic.tick(12);
  const h = await admin('operator_health');
  assert.deepEqual([h.mode, h.users, h.admissions, h.pending_operations, h.workflow_pending,
    h.logical_calls, h.physical_calls], [mode, 2, withHold ? 5 : 4, Number(withHold), 0, 0, 0]);
  assert.equal((await admin('operator_limits')).modes, mode === 0 ? 1 : 2);
  const credit = await taker('balances');
  assert.deepEqual([credit.available1, credit.reserved1], withHold ? [400n, 100n] : [500n, 0n]);
  return {id, creation, entry, tier, mode, ledgers, owners:[lp, trader], roles:[],
    lp, trader, position, hold, pending, credit};
}

async function directory(govern, targets, hash) {
  const entries = targets.map(t => ({...t.entry, hash}));
  assert.deepEqual(await govern('pools', 3, 0n, 32), entries);
  for (const row of entries) {
    assert.deepEqual((await govern('pool_by_creation', row.creation)).some, row);
    assert.deepEqual((await govern('get_pool', row.ledger1, row.ledger0, row.tier)).some, row);
    const active = (await govern('pool_profile', row.creation)).some;
    assert.deepEqual([active.creation, active.pool, active.hash], [row.creation, row.id, hash]);
  }
}

// V5 has a single approved destination. Rotate it once for the entire group.
export async function approveDestination(f, targets, {source, destination}) {
  const {govern, gov} = f;
  const before = await govern('metadata');
  assert.deepEqual([before.governance, before.hash], [bytes(gov), source.hash]);
  assert.equal(await govern('approve_hash', destination.hash), 0);
  await directory(govern, targets, source.hash);
  const revision = before.changes + 1;
  assert.deepEqual(await govern('metadata'), {...before, hash:destination.hash, changes:revision});
  return {...f, targets, revision};
}

export async function fixture(ctx, images, settings = {}) {
  const {count = 2, modes = [0, 1], hold = true} = settings;
  assert.ok(count === 1 || count === 2);
  assert.equal(typeof hold, 'boolean');
  assert.ok(modes.length >= count && modes.slice(0, count).every(m => [0, 1, 2].includes(m)));
  const f = await seed(ctx);
  assert.equal(await f.govern('approve_hash', images.source.hash), 0);
  const targets = [];
  for (let i = 0; i < count; i++) {
    targets.push(await populate(ctx, f, images.source, i, modes[i], hold && i === 0));
  }
  assert.equal((await f.b('wallet')).available, 8n - 3n * BigInt(count));
  return approveDestination(f, targets, images);
}

// Called only after all registrations and mode restorations have succeeded.
export async function settleHold({pic}, {source, destination}, f) {
  const {targets, govern, revision} = f;
  assert.equal((await govern('metadata')).changes, revision + targets.length);
  await directory(govern, targets, destination.hash);
  const {id, trader, hold, pending, ledgers:[left, right]} = targets[0];
  assert.ok(hold && pending);
  const {amount} = hold;
  const verify = async paid => {
    for (const t of targets) {
      const sent = paid && t.hold ? amount : 0n;
      assert.deepEqual([await left.balance(t.id), await right.balance(t.id)], [3000n, 3500n - sent]);
      assert.equal(await right.balance(t.trader), sent ? sent - right.fee : 0n);
      for (const {wire} of [source, destination]) {
        const owner = client(pic, t.id, wire, t.trader);
        assert.equal((await owner('metadata')).mode, t.mode);
        assert.deepEqual(await owner('balances'), {...t.credit, reserved1:t.credit.reserved1 - sent});
        assert.deepEqual(await client(pic, t.id, wire, t.lp)('position', 1n), t.position);
        if (t.hold) assert.deepEqual(await owner('operation', hold.id), paid ?? pending);
      }
    }
  };
  await verify(null);
  const old = client(pic, id, source.wire, trader), current = client(pic, id, destination.wire, trader);
  const open = async () => (await current('owner_activity', [], 32, true)).some.rows.map(r => r.operation.status);
  assert.deepEqual(await open(), [pending]);
  assert.equal(await right.admin.icrc1_fee(), right.fee);
  const start = await height(right), untouched = await height(left);
  assert.equal(await client(pic, id, destination.wire, f.gov)('resume', hold.id), false);
  assert.equal(await old('resume', hold.id), true);
  const paid = await waitFor(pic, current, hold.id);
  assert.deepEqual([paid.output.state, paid.output.gross, paid.output.fee, paid.output.block.some],
    [4, amount, right.fee, start]);
  for (const owner of [old, current]) {
    assert.equal(await owner('verify_receipt', hold.id, 1, start), true);
    assert.equal(await owner('submit', hold), 0);
    assert.equal(await owner('resume', hold.id), false);
  }
  await pic.tick(12);
  assert.deepEqual(await open(), []);
  await verify(paid);
  assert.deepEqual([await height(left), await height(right)], [untouched, start + 1n]);
  return paid;
}
