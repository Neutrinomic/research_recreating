import assert from 'node:assert/strict';
import {alice, bob, deadline, install, intent, ledger, named, waitFor} from '../rehearse.mjs';
import {recoveryWallet} from './recovery.mjs';
export {args} from '../chunked.mjs';

const bytes = p => p.toUint8Array();
const as = (ctx, who) => (name, ...args) => ctx.callAs(who, ctx.baseline, name, ...args);

export async function seed(ctx) {
  const {pic, canisterId:pool, sender} = ctx;
  const registry = named('staged-registry'), manager = as(ctx, registry);
  const admin = as(ctx, sender), desk = as(ctx, alice);
  const tokens = [await ledger(ctx, pool, 2n), await ledger(ctx, pool, 3n)];
  if (tokens[0].id.toText() > tokens[1].id.toText()) tokens.reverse();
  const [a,b] = tokens;
  const fees = {fee0:a.fee, fee1:b.fee, expires:await deadline(pic)};
  const foreign = await ledger(ctx, pool, 4n);
  assert.equal(await admin('authorize_registry', bytes(registry)), true);
  assert.equal(await manager('activate_pool', 7n, bytes(named('creator')), bytes(a.id), bytes(b.id),
    a.fee, b.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  assert.equal(await admin('set_mode', 0), true);
  assert.equal(await admin('trust_foreign', bytes(foreign.id), true), true);
  const options = {owner:alice, pool, call:desk,
    now:async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n};
  const w = recoveryWallet(options);
  await assert.rejects(recoveryWallet({...options, pool:b.id}).returnStatus(a.id), /pool mismatch/);
  await assert.rejects(recoveryWallet({...options, owner:bob}).legStatus(1n, 0), /mismatch/);
  assert.equal(await w.legStatus(1n, 0), null);

  // The staged top-up block cannot prove the pool's subsequent funding
  // transfer. Check the real funding block and then its recorded outcome.
  await a.mint(alice, 1000n);
  assert.equal(await a.stage(alice, 100n), 0n);
  await a.fault(2);
  assert.equal(await desk('submit', intent(1, 3, 100, fees)), 0);
  await waitFor(pic, desk, 1n, op => op.funding.state === 3);
  const wrong = await w.reviewLegEvidence(1n, 0, 0n);
  assert.equal(wrong.method, 'reconcile_at');
  assert.equal(wrong.destination, pool.toText());
  assert.equal((await w.confirmEvidence(wrong)).accepted, false);
  assert.equal((await w.legStatus(1n, 0)).state, 'unknown');
  const actual = await w.reviewLegEvidence(1n, 0, 1n);
  assert.equal((await w.confirmEvidence(actual)).accepted, true);
  await waitFor(pic, desk, 1n);
  assert.equal((await w.legStatus(1n, 0)).block, 1n);
  const verify = await w.reviewLegEvidence(1n, 0);
  assert.equal(verify.method, 'verify_receipt');
  assert.equal((await w.confirmEvidence(verify)).accepted, true);
  assert.equal((await a.history()).log_length, 2n);

  const gross = 100n - a.fee;
  const sub = Array(32).fill(17);
  await a.fault(2);
  assert.equal(await desk('submit', intent(2, 5, gross, {...fees, subaccount:sub})), 0);
  await waitFor(pic, desk, 2n, op => op.output.state === 3);
  const lookup = await w.reviewLegEvidence(2n, 1);
  assert.equal(lookup.method, 'reconcile');
  assert.deepEqual(lookup.subaccount, sub);
  assert.equal((await w.confirmEvidence(lookup)).accepted, true);
  await waitFor(pic, desk, 2n);
  assert.equal((await w.legStatus(2n, 1)).block, 2n);
  assert.equal(await a.balance(alice, Uint8Array.from(sub)), gross - a.fee);
  assert.equal(await a.balance(pool), 2996n);

  // A return reviewed during withdrawal-only mode must be reviewed again
  // when the same pool retires. Further transfers may arrive on the old ID.
  await a.stage(alice, 50n);
  assert.equal(await admin('set_mode', 1), true);
  const stale = await w.reviewReturn(a.id, 1n, fees.expires);
  assert.equal(stale.retired, false);
  assert.equal(await manager('retire_pool', 7n), true);
  await assert.rejects(w.confirmReturn(stale), /changed/);
  assert.equal((await w.returnStatus(a.id)).state, 'none');
  for (const token of [a, b, foreign]) {
    await pic.advanceTime(60_001);
    if (token !== a) {
      await token.mint(alice, 500n);
      await token.stage(alice, 50n);
    }
    const before = await token.balance(alice);
    const block = (await token.history()).log_length;
    const plan = await w.reviewReturn(token.id, 1n, fees.expires);
    assert.deepEqual([plan.pool, plan.retired, plan.creation, plan.destination, plan.net],
      [pool.toText(), true, 7n, alice.toText(), 50n-token.fee]);
    assert.equal(plan.method, token === foreign ? 'withdraw_mistransfer' : 'return_staged');
    assert.equal(await token.balance(pool, Uint8Array.from(plan.staging)), 50n);
    await token.fault(2);
    const result = await w.confirmReturn(plan);
    assert.equal(result.status.state, 'unknown');
    assert.equal(result.status.confirmedNet, 0n);
    await assert.rejects(w.confirmReturn(plan), /Stale/);
    await assert.rejects(w.reviewReturn(token.id, 2n, fees.expires), /previous/);
    if (token !== foreign) await assert.rejects(w.reviewReturnEvidence(token.id, 1n), /index/);
    const miss = await w.reviewReturnEvidence(token.id, 1n, block - 1n);
    assert.equal((await w.confirmEvidence(miss)).accepted, false);
    const proof = await w.reviewReturnEvidence(token.id, 1n, block);
    assert.equal(proof.method, token === foreign ? 'reconcile_mistransfer_at' : 'reconcile_staged_return_at');
    const resolved = await w.confirmEvidence(proof);
    assert.equal(resolved.accepted, true);
    assert.equal(resolved.status.block, block);
    assert.equal((await w.returnStatus(token.id)).confirmedNet, plan.net);
    assert.equal(await token.balance(alice), before + plan.net);
    assert.equal(await token.balance(pool), 2996n);
    assert.equal(await token.balance(pool, Uint8Array.from(plan.staging)), 0n);
    assert.equal((await token.history()).log_length, block + 1n);
  }
  if (process.env.RANGESWAP_RECOVERY_OFFICIAL === '1') {
    await official(ctx, {pool, desk, admin, w});
    await official(ctx);
  }
}

// A second pool exercises an ordinary ICRC funding receipt on the same
// pinned release, with its own ledger, archive, signing adapter and history.
async function official(ctx, retired) {
  const {deploy, readTransfer, checkTransfer} = await import('../official/scenario.mjs');
  const {pic, sender, baseline} = ctx;
  await pic.advanceTime(60_001);
  const pool = retired?.pool ?? await install(ctx, baseline.wasm, baseline.constructor.encode([null]));
  const connect = sender => async (name, ...args) => {
    const m = baseline.wire[name];
    const request = {sender, canisterId:pool, method:m.methodName, arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
  const desk = retired?.desk ?? connect(alice), admin = retired?.admin ?? connect(sender);
  const w = retired?.w ?? recoveryWallet({owner:alice, pool, call:desk});
  const peer = await deploy({...ctx, canisterId:pool}, 0);
  const {actor, id} = peer;
  let request;
  if (retired) {
    assert.equal(await admin('trust_foreign', bytes(id), true), true);
  } else {
    const registry = named('official-registry');
    const other = await ledger(ctx, pool, 3n);
    const first = id.toText() < other.id.toText();
    const [a,b] = first ? [id,other.id] : [other.id,id];
    const [fee0,fee1] = first ? [2n,3n] : [3n,2n];
    assert.equal(await admin('authorize_registry', bytes(registry)), true);
    assert.equal(await connect(registry)('activate_pool', 2n, bytes(alice), bytes(a), bytes(b),
      fee0, fee1, 3000, 60, [0n, 1n << 32n, 0n]), true);
    assert.equal(await admin('set_mode', 0), true);
    request = intent(1, 3, 100, {fee0, fee1, zero_for_one:first, expires:await deadline(pic)});
  }
  const staged = {owner:pool, subaccount:[Uint8Array.from(await desk('staging_subaccount'))]};
  const transfer = (to, amount) => actor.icrc1_transfer({
    to, amount, fee:[2n], from_subaccount:[], memo:[], created_at_time:[],
  });
  assert.deepEqual(await transfer(staged, 100n), {Ok:2n});
  if (retired) {
    const plan = await w.reviewReturn(id, 1n, await deadline(pic));
    assert.equal((await w.confirmReturn(plan)).status.block, 3n);
  } else {
    assert.equal(await desk('submit', request), 0);
    assert.equal((await waitFor(pic, desk, 1n)).funding.block.some, 3n);
  }
  const tx = await readTransfer(ctx, peer, 3n, false);
  checkTransfer(tx, staged, {owner:retired ? alice : pool, subaccount:[]}, 100n, 2n);
  const verify = async () => {
    const evidence = retired ? await w.reviewReturnEvidence(id, 1n, 3n) : await w.reviewLegEvidence(1n, 0, 3n);
    assert.equal(evidence.method, retired ? 'verify_mistransfer_receipt' : 'verify_receipt');
    assert.equal((await w.confirmEvidence(evidence)).accepted, true);
  };
  await verify();
  for (const amount of [4n,5n]) assert.deepEqual(await transfer({owner:bob,subaccount:[]}, amount), {Ok:amount});
  await pic.tick(20);
  assert.deepEqual(await readTransfer(ctx, peer, 3n, true), tx);
  await verify();
  console.log('Wallet verified DFINITY block 3 before and after archive delegation for',
    retired ? 'retired-pool recovery' : 'ordinary staged funding');
}
