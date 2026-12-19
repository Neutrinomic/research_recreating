// Receiver-only PocketIC experiment. Run the same script on V4 and V5.
// No ingress during a measured window. Probe pause on a separate time jump.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
export {args} from '../../../test/chunked.mjs';

export async function seed({pic, canisterId, sender, baseline, call}) {
  const fees = (method, ...args) => call(baseline, method, ...args);
  const principal = x => Principal.selfAuthenticating(Uint8Array.of(x)).toUint8Array();
  const labels = [11, 12, 13].map(principal);
  // PocketIC can debit elapsed storage in batches. Install a second copy on
  // the same subnet and pause its dispatcher for a simultaneous idle control.
  const twin = await pic.createCanister({sender, controllers: [sender],
    cycles: 100_000_000_000_000n, targetSubnetId: await pic.getCanisterSubnetId(canisterId)});
  await pic.installCode({sender, canisterId: twin, wasm: baseline.wasm,
    arg: baseline.constructor.encode([null])});
  const idle = async (name, ...args) => {
    const m = baseline.wire[name];
    const request = {sender, canisterId: twin, method: m.methodName, arg: m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
  const cycles = async id => {
    const n = await pic.getCyclesBalance(id);
    assert.ok(Number.isSafeInteger(n) && n > 0);
    return n;
  };
  const dispatch = async (invoke, paused) => {
    const row = await invoke('set_dispatch_paused', paused);
    assert.equal(row.paused, paused);
    assert.equal(row.pending_call_callbacks, 0n);
    return row.pending_timer_callbacks;
  };
  for (const invoke of [fees, idle]) {
    assert.equal(await invoke('configure', ...labels), true);
    assert.equal(await dispatch(invoke, invoke === idle), 0);
  }
  const {policy} = await fees('status');
  assert.equal(policy.automatic, false);
  const samples = [];
  for (const mode of ['disabled', 'automatic']) {
    const automatic = mode === 'automatic';
    if (automatic) {
      for (const invoke of [fees, idle])
        assert.equal(await invoke('set_policy', {...policy, automatic}), true);
    }
    for (const minutes of [1, 360]) {
      // pic.advanceTime uses integer milliseconds. Clear sub-ms installation
      // and policy timing skew so the jump covers exactly N minute deadlines.
      const ms = minutes * 60_000 + 1;
      const prior = await fees('status');
      assert.equal(prior.policy.automatic, automatic);
      const before = await cycles(canisterId);
      const idleBefore = await cycles(twin);
      await pic.advanceTime(ms);
      await pic.tick(24);
      const after = await cycles(canisterId);
      const idleAfter = await cycles(twin);
      const loss = before - after;
      const idleLoss = idleBefore - idleAfter;
      const status = await fees('status');
      assert.deepEqual([status.phase, status.count, status.completed], [0, 0, 0n]);
      if (automatic && minutes === 1) assert.ok(status.last_check > 0n);
      else assert.equal(status.last_check, prior.last_check);
      assert.equal((await idle('status')).last_check, 0n);
      const row = {mode, minutes, before, after, loss, idleLoss, excess: loss - idleLoss,
        checkBefore: String(prior.last_check), checkAfter: String(status.last_check)};
      // Matching, independent jump. These are counts outstanding at the time
      // the controller update runs. Self-calls can drain within the same tick.
      row.quietPending = await dispatch(fees, false);
      assert.equal(row.quietPending, 0);
      await pic.advanceTime(ms);
      await pic.tick();
      row.pausePending = await dispatch(fees, true);
      await pic.tick(24);
      row.drainedPending = await dispatch(fees, true);
      assert.equal(row.drainedPending, 0);
      assert.equal(await dispatch(fees, false), 0);
      await pic.tick(24);
      samples.push(row);
      console.log('WAKE_ROW', JSON.stringify(row));
    }
  }
  assert.equal(await dispatch(idle, true), 0);
  const result = {hash: baseline.wasmSha256, rounds: 24, samples};
  console.log('WAKE_COST', JSON.stringify(result));
  return result;
}
