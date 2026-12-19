// Alternate setup for the existing recovery assertions on release Wasm.
// This first scenario simulates the registry principal. The replacement
// scenario separately drives activation through the installed registry.
import assert from 'node:assert/strict';
import {bytes, client} from '../../registry/test/wallet.mjs';
import {alice, bob, deadline, install, ledger, named} from '../../../test/rehearse.mjs';
export {alice, bob, deadline, install, ledger, named};
export {intent, waitFor} from '../../../test/rehearse.mjs';

export async function setup(ctx, {fresh} = {}) {
  const {pic, baseline, sender} = ctx;
  assert.equal(baseline.wire.configure, undefined);
  const canisterId = fresh ? await install(ctx, baseline.wasm, baseline.constructor.encode([null])) : ctx.canisterId;
  const as = who => client(pic, canisterId, baseline.wire, who);
  const admin = as(sender), registry = named('returns-registry');
  // Keep the 2/3 fee order expected by the unmodified consent assertions.
  // This PocketIC version assigns the two fixture IDs in reverse text
  // order for the baseline pool and forward order for the extra pool.
  const first = await ledger(ctx, canisterId, fresh ? 2n : 3n);
  const second = await ledger(ctx, canisterId, fresh ? 3n : 2n);
  const [token0, token1] = fresh ? [first, second] : [second, first];
  assert.ok(token0.id.toText() < token1.id.toText());
  const roles = [sender, alice, bob, registry, canisterId, token0.id, token1.id];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  assert.equal(await admin('authorize_registry', bytes(registry)), true);
  assert.equal(await as(registry)('activate_pool', 7n, bytes(named('creator')),
    bytes(token0.id), bytes(token1.id), token0.fee, token1.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  assert.equal(await admin('set_mode', 0), true);
  assert.equal((await admin('metadata')).tick, 0);
  return {pic, canisterId, admin, as, desk:as(alice), token0, token1, expires:await deadline(pic)};
}
