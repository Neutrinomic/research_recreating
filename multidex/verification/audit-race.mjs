// Supplemental installed test. Run through verification/paths.sh.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, guardedWallet, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

// Restore only the disposable BTC ledger, never the exchange.
async function snapshot({pic, sender, canisterId: exchange}, {canisterId}, restore) {
  assert.notEqual(canisterId.toText(), exchange.toText());
  const blob = IDL.Vec(IDL.Nat8);
  const input = IDL.Record({canister_id: IDL.Principal, ...(restore
    ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
  const data = {canister_id: canisterId, ...(restore
    ? {snapshot_id: restore} : {replace_snapshot: []})};
  await pic.stopCanister({canisterId, sender});
  try {
    const reply = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [data]),
    });
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

// This pinned, fresh PocketIC instance starts on a whole second and advances
// 1 ns per manual tick, with no auto-progress or clock jumps. Chunked installs
// consume extra rounds and can change the scheduler's ingress shuffle. Anchor
// both batches at known rounds where the USD read precedes cancellation
// for the four-chunk v12 installation. Keep both freshness checks below.
async function alignRound(pic, target) {
  async function height() {
    // pic.getTime() converts to JS milliseconds and loses the low bits.
    const response = await pic.client.serverClient.request({
      method: 'GET', path: pic.client.instancePath + '/read/get_time',
    });
    const [, nanos] = /"nanos_since_epoch"\s*:\s*(\d+)/.exec(await response.text());
    return BigInt(nanos) % 1_000_000_000n;
  }
  const current = await height();
  assert.ok(current <= target, 'unexpected PocketIC setup duration');
  await pic.tick(Number(target - current));
  assert.equal(await height(), target, 'unexpected PocketIC tick interval');
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const admin = (...a) => ctx.call(baseline, ...a);
  const user = (...a) => ctx.callAs(alice, baseline, ...a);
  const [usd, btc, eth] = await installLedgers(ctx);
  const point = await snapshot(ctx, btc);
  for (const l of [usd, btc, eth]) {
    const key = 1n + BigInt(l.asset);
    assert.equal(await admin('configure', l.asset, l.canisterId.toUint8Array()), 0);
    const block = await l.push(alice, l.unit, key);
    assert.equal(await user('claim_push', l.asset, l.unit, key, block), 0);
  }
  async function submit(who, name, ...a) {
    const wire = baseline.wire[name];
    const ticket = await pic.client.submitCall({
      canisterId, sender: who, method: wire.methodName, payload: wire.encodeRequest(a),
    });
    return async () => wire.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  }
  const lot = eth.unit / 10n;
  for (const short of [false, true]) {
    const key = short ? 12n : 11n;
    assert.equal(await user('prepare_withdraw', usd.asset, usd.unit - usd.fee, key,
      await nowNs(pic) + 600_000_000_000n), 0);
    const start = await admin('reserve_status', usd.asset);
    assert.deepEqual([start.valid, start.exact, start.locked], [true, true, usd.unit]);
    if (short) await snapshot(ctx, btc, point);
    const backing = short ? 0n : btc.unit;
    assert.equal(await btc.reserve(), backing);

    await alignRound(pic, short ? 129n : 66n);
    const btcRead = await submit(sender, 'reserve_status', btc.asset);
    const staleRead = await submit(sender, 'reserve_status', usd.asset);
    const order = await submit(alice, 'order', eth.asset, key + 10n, 1, lot, 10_000_000_000n, 0, 0n);
    const cancel = await submit(alice, 'cancel_transfer', key);
    await pic.tick();
    assert.equal(await order(), 0);
    assert.equal(await cancel(), 0);
    const btcRow = await btcRead(), usdRow = await staleRead();
    const changed = start.revision + 2n;
    const final = changed + BigInt(short);
    assert.deepEqual([btcRow.asset, btcRow.valid, btcRow.exact, btcRow.actual, btcRow.floor,
      btcRow.liabilities, btcRow.paused, btcRow.frozen, btcRow.revision],
      [btc.asset, true, !short, backing, btc.unit, btc.unit, short, short, final]);
    // The USD cancellation changes the payment status and leaves custody
    // untouched. Even an equal balance cannot make the stale result valid.
    assert.deepEqual([usdRow.asset, usdRow.valid, usdRow.exact, usdRow.actual, usdRow.liabilities,
      usdRow.locked, usdRow.frozen], [usd.asset, false, false, usd.unit, usd.unit, 0n, false]);
    assert.ok(usdRow.revision >= changed && usdRow.revision <= final);
    assert.equal((await user('transfer_status', key)).status, 6);
    const wallet = await guardedWallet(user);
    assert.deepEqual([wallet.paused, wallet.assets[btc.asset].frozen, wallet.assets[eth.asset].held,
      wallet.assets[usd.asset].free], [short, short, short ? 2n * lot : lot, usd.unit]);
    const fresh = await admin('reserve_status', usd.asset);
    assert.deepEqual([fresh.revision, fresh.valid, fresh.exact, fresh.frozen], [final, true, true, false]);
  }
}
