// Reproduce earlier paid launches, governance observations and KEEP steps.
// Each intermediate release is registered before the next one is installed.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {prepare} from '../registry/test/rotation13.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {approveDestination} from './fixture.mjs';
import {describePair} from './images.mjs';

const paths = new Map([
  ['single', 'direct'], ['linked', 'single'], ['series', 'linked'], ['chain', 'series'],
]);

export async function lineage(ctx, images) {
  const {path} = describePair(images);
  assert.ok(paths.has(path), 'expected a historical C13 generation');
  const {f, method, revision, next, ledgers, first, count} = await prepare(ctx, paths.get(path), false);
  const {id, gov, govern, creation} = f;
  assert.deepEqual(next.hash, images.source.hash);
  assert.equal(await govern(...method, revision), 0);
  assert.equal((await govern('metadata')).changes, revision + 1);
  const entry = (await govern('pool_by_creation', creation)).some;
  assert.deepEqual({...entry}, {...f.found, hash:next.hash, phase:3});

  // Only setup may materialize the C13 archive. No ACK, policy changes or
  // reopening while preparing the historical generation for observation.
  const admin = client(ctx.pic, id, images.source.wire, gov);
  const rows = count + 2;
  const index = await admin('prepare_transaction_index', 100);
  assert.deepEqual([index.pool, index.creation, index.legacy_end, index.scanned, index.visible,
    index.completed, index.pending, index.acknowledged], [bytes(id), creation, rows, rows, rows, rows, rows, 0]);
  const lp = Principal.fromUint8Array(first.owner);
  const operator = Principal.selfAuthenticating(new TextEncoder().encode('retained/pool/operator'));
  const role = await client(ctx.pic, id, images.source.wire, operator)('pool_terms');
  assert.equal(role.role, 3);
  const h = await admin('operator_health');
  assert.deepEqual([h.mode, h.dispatch_paused, h.users, h.admissions, h.pending_operations],
    [2, false, 1, rows, 0]);
  const target = {id, creation, entry, tier:entry.tier, mode:2, ledgers, owners:[lp], roles:[operator],
    lp, position:first, trader:null, hold:null, pending:null, credit:null};
  return approveDestination(f, [target], images);
}
