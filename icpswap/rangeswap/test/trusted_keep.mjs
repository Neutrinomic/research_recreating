// Populate the previous default-feature pool, keep the same canister and
// prove a lost foreign transfer without repeating the ledger payment.
import assert from 'node:assert/strict';
import {alice, deadline, ledger, named} from './rehearse.mjs';
export {args} from './chunked.mjs';
const bytes = p => p.toUint8Array();

export async function seed(ctx) {
  const {baseline, canisterId:pool, call, callAs, pic, sender} = ctx;
  const admin = (...args) => call(baseline, ...args);
  const registry = named('keep-trust-registry');
  const pair = [await ledger(ctx, pool, 2n), await ledger(ctx, pool, 3n)];
  if (pair[0].id.toText() > pair[1].id.toText()) pair.reverse();
  const [a,b] = pair;
  assert.equal(await admin('authorize_registry', bytes(registry)), true);
  assert.equal(await callAs(registry, baseline, 'activate_pool', 3n, bytes(alice), bytes(a.id), bytes(b.id),
    a.fee, b.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  const unused = bytes(await pic.createCanister({sender, controllers:[sender]}));
  const token = await ledger(ctx, pool, 4n);
  const id = bytes(token.id);
  assert.equal(await admin('trust_foreign', unused, true), true);
  assert.equal(await admin('trust_foreign', id, true), true);
  assert.equal(await admin('trust_foreign', unused, false), true);
  await token.mint(alice, 500n);
  await token.stage(alice, 100n);
  await token.fault(2);
  const lost = await callAs(alice, baseline, 'withdraw_mistransfer', id, 1n, 100n, 4n, await deadline(pic));
  assert.equal(lost.state, 2);
  assert.equal(await token.balance(alice), 492n);
  const pause = await admin('set_dispatch_paused', true);
  assert.equal(pause.paused, true);
  assert.equal(pause.pending_call_callbacks, 0n);
  return {token, id, unused, lost};
}

export async function verify({state, baseline, current, call, callAs}) {
  const {token, id, unused, lost} = state;
  const view = await call(current, 'trusted_ledgers');
  assert.equal(view.version, 3n);
  assert.deepEqual(view.ledgers, [id]);
  assert.equal(await call(current, 'is_canister_trusted', unused), false);
  for (const image of [baseline,current]) {
    assert.deepEqual(await callAs(alice, image, 'mistransfer_status', id), lost);
  }
  assert.equal(await callAs(alice, baseline, 'reconcile_mistransfer_at', id, 1n, 1n), true);
  assert.equal((await callAs(alice, current, 'mistransfer_status', id)).block.some, 1n);
  assert.equal(await token.balance(alice), 492n);
  assert.equal((await token.history()).log_length, 2n);
  assert.equal(await call(baseline, 'trust_foreign', id, false), true);
  const final = await call(current, 'trusted_ledgers');
  assert.equal(final.version, 4n);
  assert.deepEqual(final.ledgers, []);
}
