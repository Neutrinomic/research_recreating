// The pool starts unconfigured and uses normal registry activation.
// Only the first trusted canister serves a ledger. The other opaque
// principals are fresh empty test canisters used to fill the table.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, install, ledger, named} from './rehearse.mjs';
export {args} from './chunked.mjs';

const bytes = p => p.toUint8Array();
const text = p => Principal.fromUint8Array(p).toText();
const anon = Principal.anonymous();

async function cycleProbe(ctx, visitor) {
  const {baseline, canisterId, sender, pic} = ctx;
  const wire = baseline.wire.cycle_info;
  assert.equal(wire.mode, 'update');
  assert.equal(wire.methodName, 'cycle_info');
  const ingress = await visitor('cycle_info');
  assert.deepEqual(Object.keys(ingress).sort(), ['available','balance']);
  assert.ok(ingress.balance > 0n);
  assert.equal(ingress.available, 0n);

  // The receiving pool reports the offer. This local caller separately
  // reports the IC's actual refund, excluding normal call execution costs.
  const wasm = await readFile(new URL('../target/trusted_cycles.wasm', import.meta.url));
  const target = bytes(canisterId);
  const arg = Uint8Array.of(target.length, ...target, ...wire.encodeRequest([]));
  const peer = await install(ctx, wasm, arg);
  const reply = await pic.updateCall({sender, canisterId:peer, method:'probe', arg:new Uint8Array()});
  const refund = Buffer.from(reply.subarray(0,16));
  assert.equal(refund.readBigUInt64LE(0), 7n);
  assert.equal(refund.readBigUInt64LE(8), 0n);
  const info = wire.decodeResponse(reply.subarray(16));
  assert.ok(info.balance > 0n);
  assert.equal(info.available, 7n);
  console.log('Pool cycle_info reported 0 ingress cycles, 7 offered cycles and all 7 refunded');
}

export async function seed(ctx) {
  const {baseline, canisterId:pool, sender, pic} = ctx;
  const as = who => (name, ...args) => ctx.callAs(who, baseline, name, ...args);
  const admin = as(sender), guest = as(anon), trader = as(alice), operator = as(bob);
  const registry = named('trust-registry');
  const manager = as(registry);
  const grant = (ledger, active = true, user = admin) => user('trust_foreign', bytes(ledger), active);
  const member = (p, user = guest) => user('is_canister_trusted', bytes(p));
  const snapshot = (user = guest) => user('trusted_ledgers');
  async function check(version, principals) {
    const view = await snapshot();
    assert.deepEqual(Object.keys(view).sort(), ['capacity','ledgers','pool','version']);
    assert.equal(text(view.pool), pool.toText());
    assert.equal(view.version, BigInt(version));
    assert.equal(view.capacity, 16);
    assert.deepEqual(view.ledgers.map(text).sort(), principals.map(p => p.toText()).sort());
    assert.deepEqual(await snapshot(admin), view);
    assert.deepEqual(await snapshot(trader), view);
    for (const p of principals) assert.equal(await member(p), true);
    assert.equal(await member(anon), false);
  }
  assert.equal(baseline.wire.trusted_ledgers.mode, 'query');
  assert.equal(baseline.wire.is_canister_trusted.mode, 'query');
  assert.equal(await guest('version'), '0.1.0');
  await check(0, []);
  await cycleProbe(ctx, guest);
  const foreign = await ledger(ctx, pool, 4n);
  assert.equal(await grant(foreign.id), false);
  const pair = [await ledger(ctx, pool, 2n), await ledger(ctx, pool, 3n)];
  if (pair[0].id.toText() > pair[1].id.toText()) pair.reverse();
  const [a,b] = pair;
  assert.equal(await admin('authorize_registry', bytes(registry)), true);
  assert.equal(await manager('activate_pool', 7n, bytes(alice), bytes(a.id), bytes(b.id),
    a.fee, b.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  for (const invalid of [anon,Principal.managementCanister(),pool,a.id,b.id,alice]) {
    assert.equal(await grant(invalid), false);
    assert.equal(await member(invalid), false);
  }
  assert.equal(await admin('set_access', bytes(bob), 3), true);
  for (const caller of [guest,trader,operator,manager]) {
    await assert.rejects(grant(foreign.id, true, caller), /controller required/);
    await assert.rejects(caller('recovery_obligations', 0), /controller required/);
    await assert.rejects(caller('operator_health'), /controller required/);
  }
  await check(0, []);
  assert.equal(await grant(foreign.id), true);
  assert.equal(await grant(foreign.id), true);
  assert.equal(await member(foreign.id, operator), true);
  await assert.rejects(grant(foreign.id, false, operator), /controller required/);
  await check(1, [foreign.id]);

  // Public inspection is independent of permission to spend or read a
  // recovery balance. It cannot consume this trader's ten ledger calls.
  assert.equal(await admin('set_access', bytes(alice), 1), true);
  assert.equal(await member(foreign.id, trader), true);
  assert.equal((await trader('mistransfer_balance', bytes(foreign.id))).code, 2);
  assert.equal(await admin('set_access', bytes(alice), 0), true);
  await pic.advanceTime(60_001);
  for (let i=0; i<10; i++) {
    await snapshot(trader);
    assert.equal(await member(foreign.id, trader), true);
    assert.equal((await trader('mistransfer_balance', bytes(foreign.id))).code, 0);
  }
  assert.equal((await trader('mistransfer_balance', bytes(foreign.id))).code, 4);
  const extra = [];
  for (let i=0; i<16; i++) extra.push(await pic.createCanister({sender, controllers:[sender]}));
  for (const p of extra.slice(0,15)) assert.equal(await grant(p), true);
  await check(16, [foreign.id, ...extra.slice(0,15)]);
  assert.equal(await grant(extra[15]), false);
  assert.equal(await member(extra[15]), false);
  assert.equal(await grant(extra[15], false), true);
  assert.equal(await grant(extra[0]), true);
  await admin('set_dispatch_paused', true);
  assert.equal(await grant(foreign.id, false), false);
  await check(16, [foreign.id, ...extra.slice(0,15)]);
  await admin('set_dispatch_paused', false);
  assert.equal(await grant(foreign.id, false), true);
  assert.equal(await grant(foreign.id, false), true);
  assert.equal(await member(foreign.id), false);
  await check(17, extra.slice(0,15));
  await pic.advanceTime(60_001);
  assert.equal((await trader('mistransfer_balance', bytes(foreign.id))).code, 3);
  assert.equal(await grant(extra[15]), true);
  assert.equal(await manager('retire_pool', 7n), true);
  assert.equal((await guest('cycle_info')).available, 0n);
  await check(18, extra);
  for (const p of extra) assert.equal(await grant(p, false), true);
  await check(34, []);
  assert.equal(await guest('version'), '0.1.0');
  console.log('Trust reached 16 active ledgers, reused a revoked slot and retired at revision 34');
}
