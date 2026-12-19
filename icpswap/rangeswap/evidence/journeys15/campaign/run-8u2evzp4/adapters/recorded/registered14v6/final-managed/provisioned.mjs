import assert from 'node:assert/strict';
import {provision} from '../../../services/registry/test/provision.mjs';
import {digest} from '../../../services/registry/test/wallet.mjs';

export async function provisionedPool(ctx, accounts, image) {
  assert.equal(ctx.baseline.wasmSha256, '041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c');
  assert.equal(digest(image.wasm), '6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  assert.equal(image.wire.configure, undefined);
  const pool = await provision(ctx, accounts, image);
  const job = (await accounts.govern('provision_status', 1n)).some;
  assert.equal(job.phase, 5);
  assert.deepEqual([...job.target], [...pool.toUint8Array()]);
  assert.equal(job.next, Math.ceil(image.wasm.length / 524288));
  console.log('PROVISIONED', JSON.stringify({
    registry: ctx.baseline.wasmSha256, pool: digest(image.wasm), phase: job.phase,
    version: String(job.version), chunks: job.next, bytes: image.wasm.length,
  }));
  return pool;
}
