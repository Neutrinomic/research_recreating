// Local PocketIC adapter. No network selection, wallet or mainnet deployment path.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = bytes => Buffer.from(bytes).toString('hex');
const id = {canister_id: IDL.Principal};
const blob = IDL.Vec(IDL.Nat8);
const snapshot = IDL.Record({id: blob, taken_at_timestamp: IDL.Nat64, total_size: IDL.Nat64});
const status = IDL.Record({
  status: IDL.Variant({running: IDL.Null, stopping: IDL.Null, stopped: IDL.Null}),
  version: IDL.Nat64,
  settings: IDL.Record({controllers: IDL.Vec(IDL.Principal)}),
  module_hash: IDL.Opt(blob),
});

export function artifact(image, version) {
  assert.ok(Number.isSafeInteger(version) && version > 0, 'positive release number required');
  assert.ok(image.wasm.length > 0 && image.wasm.length <= 4 * 1024 * 1024, 'invalid release size');
  const digest = sha(image.wasm);
  assert.equal(image.wasmSha256, digest, 'manifest digest mismatch');
  return {version, digest, constructorDigest: sha(image.constructor.encode([null]))};
}

export function pocket({pic, sender, baseline, current}, inventory) {
  const url = new URL(pic.client.serverClient.baseUrl);
  assert.ok(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    && url.port && /^\/instances\/\d+$/.test(pic.client.instancePath), 'loopback PocketIC required');
  const options = target => ({canisterId: Principal.fromText(target), sender});
  const management = async (target, method, fields, values, results) => {
    const {canisterId} = options(target);
    const bytes = await pic.updateCall({
      canisterId: Principal.managementCanister(), sender, method,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      arg: IDL.encode([IDL.Record({...id, ...fields})], [{canister_id: canisterId, ...values}]),
    });
    return IDL.decode(results, bytes)[0];
  };
  const wire = (target, image, principal) => async (name, ...args) => {
    const method = image.wire[name];
    const request = {...options(target), sender: principal, method: method.methodName, arg: method.encodeRequest(args)};
    return method.decodeResponse(await (method.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
  const admin = target => wire(target, baseline, sender);
  return {
    actor: sender.toText(),
    artifacts: (from, to) => ({from: artifact(baseline, from), to: artifact(current, to)}),
    async status(target) {
      const row = await management(target, 'canister_status', {}, {}, [status]);
      return {
        version: String(row.version), state: Object.keys(row.status)[0],
        controllers: row.settings.controllers.map(x => x.toText()).sort(),
        digest: hex(row.module_hash[0]),
      };
    },
    async dispatchPaused(target, successor) {
      const image = successor ? current : baseline;
      if (!image.wire.operator_health) return null;
      const row = await wire(target, image, sender)('operator_health');
      assert.equal(typeof row.dispatch_paused, 'boolean', 'malformed operator health response');
      return row.dispatch_paused;
    },
    async work(target, successor) {
      const image = successor ? current : baseline;
      const read = wire(target, image, sender);
      const activity = await read('activity_status');
      const reactor = {incoming: String(activity.incoming), outgoing: String(activity.outgoing)};
      if (!image.wire.operator_health) return {...reactor, legacy: true};
      const row = await read('operator_health');
      assert.equal(row.dispatch_paused, true);
      assert.equal(row.mode, 2);
      assert.equal(row.retired, false, 'retired pool');
      assert.equal(String(row.reactor_outgoing), reactor.outgoing);
      return {...reactor, workflow: row.workflow_pending, logical: row.logical_calls,
        physical: row.physical_calls};
    },
    async registration(target, successor) {
      const row = await wire(target, successor ? current : baseline, sender)('pool_terms');
      return {registry: Principal.fromUint8Array(row.registry).toText(),
        creation: String(row.creation), retired: row.retired};
    },
    async limits(target, successor) {
      const image = successor ? current : baseline;
      if (!image.wire.operator_limits) return null;
      const row = await wire(target, image, sender)('operator_limits');
      assert.ok(Number.isInteger(row.modes) && row.modes >= 0 && row.modes <= 255);
      assert.equal(typeof row.can_restore_mode, 'boolean');
      return {modes: row.modes, canRestore: row.can_restore_mode};
    },
    mode: async target => (await admin(target)('metadata')).mode,
    setMode: async (target, mode) => assert.equal(await admin(target)('set_mode', mode), true, 'mode refused'),
    async pause(target, paused) {
      const row = await admin(target)('set_dispatch_paused', paused);
      assert.equal(row.paused, paused, 'dispatch refused');
      return row.pending_call_callbacks === 0n && row.pending_timer_callbacks === 0;
    },
    async wait() { await pic.advanceTime(30_000); await pic.tick(2); },
    stop: target => pic.stopCanister(options(target)),
    start: target => pic.startCanister(options(target)),
    async backup(target) {
      const data = await management(target, 'take_canister_snapshot',
        {replace_snapshot: IDL.Opt(blob), uninstall_code: IDL.Opt(IDL.Bool)},
        {replace_snapshot: [], uninstall_code: [false]}, [snapshot]);
      assert.ok(data.id.length && data.total_size > 0n);
      return {id: hex(data.id), taken: String(data.taken_at_timestamp), size: String(data.total_size)};
    },
    async backups(target) {
      const list = await management(target, 'list_canister_snapshots', {}, {}, [IDL.Vec(snapshot)]);
      return list.map(row => ({id: hex(row.id), taken: String(row.taken_at_timestamp), size: String(row.total_size)}));
    },
    remove: (target, saved) => management(target, 'delete_canister_snapshot',
      {snapshot_id: blob}, {snapshot_id: Buffer.from(saved.id, 'hex')}, []),
    install: target => pic.upgradeCanister({
      ...options(target), wasm: Uint8Array.from(current.wasm), arg: current.constructor.encode([null]),
      upgradeModeOptions: {skip_pre_upgrade: [], wasm_memory_persistence: [{keep: null}]},
    }),
    inspect: (target, successor) => inventory(target,
      principal => wire(target, successor ? current : baseline, principal), successor ? current : baseline),
  };
}
