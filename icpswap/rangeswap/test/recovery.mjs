// J5 and A2. The same symbol identifies three different ledgers here.
// Inspect the foreign wallet, staging subaccounts and pool vault directly.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, deadline, install, ledger, named, setup} from './rehearse.mjs';
export {args} from './chunked.mjs';

export async function run(ctx) {
  const {pic, canisterId, admin, desk, as, token0, token1, expires} = await setup(ctx, {fresh:true});
  const foreign = await ledger(ctx, canisterId, 2n);
  const id = foreign.id.toUint8Array();
  const pair = token0.id.toUint8Array();
  const guest = as(Principal.anonymous()), other = as(bob);
  const check = (d = desk) => d('mistransfer_balance', id);
  const status = (d = desk) => d('mistransfer_status', id);
  const sweep = (number, gross = 100n, fee = 2n, d = desk) =>
    d('withdraw_mistransfer', id, number, gross, fee, expires);
  const sub = async d => Uint8Array.from(await d('staging_subaccount'));
  const aliceSub = await sub(desk), bobSub = await sub(other);
  const holdings = async () => [
    await foreign.balance(alice), await foreign.balance(canisterId, aliceSub),
    await foreign.balance(bob), await foreign.balance(canisterId, bobSub),
    await foreign.balance(canisterId),
  ];
  const initial = await desk('balances');
  await foreign.mint(alice, 1000n);
  await foreign.mint(bob, 500n);
  await foreign.stage(alice, 100n);
  await foreign.stage(bob, 40n);
  assert.deepEqual(await holdings(), [898n, 100n, 458n, 40n, 2996n]);
  await assert.rejects(desk('trust_foreign', id, true), /controller required/);
  assert.equal(await admin('trust_foreign', pair, true), false);
  assert.equal((await desk('mistransfer_balance', pair)).code, 1);
  assert.equal((await check(guest)).code, 1);
  assert.equal((await check()).code, 3);
  assert.equal(await admin('trust_foreign', id, true), true);
  assert.equal(await admin('set_mode', 1), true);
  assert.deepEqual({...await check()}, {code:0, balance:100n, fee:2n});
  assert.equal(await admin('set_access', alice.toUint8Array(), 1), true);
  assert.equal((await check()).code, 2);
  assert.equal((await sweep(1n)).code, 2);
  assert.equal(await admin('set_access', alice.toUint8Array(), 0), true);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal((await check()).code, 2);
  assert.equal((await sweep(1n)).code, 2);
  assert.equal(await admin('set_mode', 1), true);
  assert.equal((await status()).id, 0n);

  // In withdrawal-only mode the same quota applies and a trusted return
  // can still dispatch, lose its reply, and resolve via exact evidence.
  await pic.advanceTime(60_001);
  for (let i = 0; i < 9; i++) assert.equal((await check()).balance, 100n);
  assert.equal((await sweep(1n, 99n)).code, 5);
  assert.equal((await sweep(1n)).code, 4);
  assert.equal((await check(other)).balance, 40n);
  assert.equal((await status()).id, 0n);
  assert.deepEqual(await holdings(), [898n, 100n, 458n, 40n, 2996n]);
  await pic.advanceTime(60_001);

  await foreign.changeFee(4n);
  assert.equal((await sweep(1n)).code, 5);
  await foreign.changeFee(2n);
  await foreign.fault(2);
  const lost = await sweep(1n);
  assert.deepEqual({...lost}, {code:0,state:2,id:1n,gross:100n,fee:2n,expires,block:null});
  assert.deepEqual(await holdings(), [996n, 0n, 458n, 40n, 2996n]);
  if (ctx.baseline.wire.recovery_obligations) {
    await assert.rejects(desk('recovery_obligations',0),/controller required/);
    const page=await admin('recovery_obligations',0);
    assert.deepEqual([page.open.length,page.next.some,page.open[0].paired],[1,32,false]);
    assert.deepEqual(page.open[0].status,lost);
    assert.equal((await admin('operator_limits')).foreign_used,1);
  }
  assert.deepEqual(await sweep(1n), lost);
  assert.equal((await sweep(1n, 99n)).code, 6);
  assert.equal((await sweep(2n)).code, 7);
  assert.equal((await status(other)).id, 0n);
  assert.equal(await other('reconcile_mistransfer', id, 1n), false);
  const at = (block, d = desk, number = 1n) => d('reconcile_mistransfer_at', id, number, block);
  await admin('set_dispatch_paused', true);
  assert.equal((await sweep(1n)).code, 2);
  assert.equal((await check()).code, 2);
  assert.equal(await admin('trust_foreign', id, false), false);
  assert.equal(await desk('reconcile_mistransfer', id, 1n), false);
  assert.equal(await at(2n), false);
  assert.deepEqual(await status(), lost);
  assert.deepEqual(await holdings(), [996n, 0n, 458n, 40n, 2996n]);
  await admin('set_dispatch_paused', false);
  assert.equal(await at(2n, guest), false);
  assert.equal(await at(2n, other), false);
  assert.equal(await at(2n, desk, 2n), false);
  assert.equal(await at(1n), false);
  assert.equal(await at(3n), false);
  assert.equal(await desk('reconcile_staged_return_at', id, 1n, 2n), false);
  assert.deepEqual(await status(), lost);
  assert.equal(await admin('trust_foreign', id, false), true);
  assert.equal(await at(2n), false);
  assert.equal(await desk('reconcile_mistransfer', id, 1n), false);
  assert.deepEqual(await status(), lost);
  assert.equal(await admin('trust_foreign', id, true), true);
  assert.equal(await admin('set_mode', 2), true);
  assert.deepEqual(await sweep(1n), lost);
  assert.equal(await at(2n), true);
  if (ctx.baseline.wire.recovery_obligations)
    assert.deepEqual((await admin('recovery_obligations',0)).open,[]);
  assert.equal(await at(2n), false);
  assert.equal(await desk('verify_mistransfer_receipt', id, 1n, 2n), true);
  assert.equal(await desk('verify_mistransfer_receipt', id, 1n, 1n), false);
  assert.equal(await desk('reconcile_mistransfer', id, 1n), false);
  const paid = await status();
  assert.equal(paid.state, 3);
  assert.equal(paid.block.some, 2n);
  assert.equal(await admin('set_mode', 0), true);
  assert.deepEqual(await sweep(1n), paid);

  // A definitive refusal consumes the request, retaining the staged funds.
  await foreign.fault(1);
  const refusal = await sweep(1n, 40n, 2n, other);
  assert.equal(refusal.state, 4);
  assert.deepEqual(await sweep(1n, 40n, 2n, other), refusal);
  assert.deepEqual(await holdings(), [996n, 0n, 458n, 40n, 2996n]);
  const restored = await sweep(2n, 40n, 2n, other);
  assert.equal(restored.state, 3);
  assert.equal(restored.block.some, 3n);
  assert.deepEqual(await holdings(), [996n, 0n, 496n, 0n, 2996n]);
  assert.equal((await foreign.history()).log_length, 4n);
  // The lookup shortcut also requires the exact matching ledger block.
  await foreign.stage(bob, 40n);
  await foreign.fault(2);
  assert.equal((await sweep(3n, 40n, 2n, other)).state, 2);
  assert.equal(await at(3n, other, 3n), false);
  assert.equal(await other('reconcile_mistransfer', id, 3n), true);
  assert.equal((await status(other)).block.some, 5n);
  assert.deepEqual(await holdings(), [996n, 0n, 492n, 0n, 2996n]);
  await pic.advanceTime(601_000);
  assert.deepEqual(await sweep(1n), paid);
  assert.equal((await sweep(2n)).code, 1);
  assert.deepEqual(await desk('balances'), initial);
  assert.equal(await token0.balance(canisterId), 2996n);
  assert.equal(await token1.balance(canisterId), 2996n);
  await pairReturns(ctx, id);
  if (process.env.RANGESWAP_RECOVERY_OFFICIAL === '1') {
    assert.equal(await admin('set_mode', 1), true);
    await archivedReceipt(ctx, {canisterId, admin, desk, other});
    console.log("Verified official return during withdrawal-only mode");
  }
}

export const seed = run;

// Exercise both tokens of an activated pool with no internal user balances.
// The authenticated registry is simulated locally, the ledgers execute real transfers.
async function pairReturns(ctx, foreign) {
  const {baseline, pic, sender} = ctx;
  const pool = await install(ctx, baseline.wasm, baseline.constructor.encode([null]));
  const tokens = [await ledger(ctx, pool, 2n), await ledger(ctx, pool, 3n)];
  if (tokens[0].id.toText() > tokens[1].id.toText()) tokens.reverse();
  const client = caller => async (name, ...args) => {
    const m = baseline.wire[name];
    const request = {sender: caller, canisterId:pool, method:m.methodName, arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
  const registry = named('return-registry');
  const admin = client(sender), manager = client(registry), desk = client(alice), other = client(bob);
  const bytes = p => p.toUint8Array();
  const [a,b] = tokens;
  const [first, second] = tokens.map(t => bytes(t.id));
  assert.equal(await admin('authorize_registry', bytes(registry)), true);
  assert.equal(await manager('activate_pool', 7n, bytes(named('creator')), first, second,
    a.fee, b.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  assert.equal(await admin('set_mode', 0), true);
  const expires = await deadline(pic);
  const initial = await desk('balances');
  const sub = Uint8Array.from(await desk('staging_subaccount'));
  const otherSub = Uint8Array.from(await other('staging_subaccount'));
  assert.ok(sub.some(Boolean));
  assert.notDeepEqual(sub, otherSub);
  for (const token of tokens) {
    await token.mint(alice, 500n);
    await token.mint(bob, 100n);
    await token.stage(alice, 100n);
    await token.stage(bob, 40n);
  }
  const check = (d, token) => d('staged_return_balance', bytes(token.id));
  const sweep = (d, token, id = 1n, gross = 100n) =>
    d('return_staged', bytes(token.id), id, gross, token.fee, expires);
  const observe = async token => [
    await token.balance(alice), await token.balance(pool, sub),
    await token.balance(bob), await token.balance(pool, otherSub), await token.balance(pool),
  ];
  const pending = token => [400n-token.fee, 100n, 60n-token.fee, 40n, 2996n];
  const returned = token => [500n-2n*token.fee, 0n, 60n-token.fee, 40n, 2996n];
  assert.equal((await sweep(desk, a)).code, 2);
  assert.equal((await check(desk, b)).code, 2);
  assert.equal((await desk('staged_return_balance', foreign)).code, 1);
  assert.equal((await desk('mistransfer_balance', first)).code, 1);
  assert.equal((await desk('withdraw_mistransfer', first, 1n, 100n, a.fee, expires)).code, 1);
  assert.equal(await admin('set_mode', 1), true);
  assert.equal((await check(client(Principal.anonymous()), a)).code, 1);
  assert.equal(await admin('set_access', bytes(alice), 1), true);
  assert.equal((await sweep(desk, a)).code, 2);
  assert.equal(await admin('set_access', bytes(alice), 0), true);
  await admin('set_dispatch_paused', true);
  assert.equal((await check(desk, a)).code, 2);
  assert.equal((await sweep(desk, a)).code, 2);
  assert.equal((await desk('staged_return_status', first)).id, 0n);
  await admin('set_dispatch_paused', false);
  assert.deepEqual({...await check(desk, a)}, {code:0, balance:100n, fee:a.fee});
  assert.equal((await sweep(other, a)).code, 5);
  assert.deepEqual(await observe(a), pending(a));
  await a.fault(2);
  const lost = await sweep(desk, a);
  assert.equal(lost.state, 2);
  assert.equal((await sweep(desk, a, 2n)).code, 7);
  assert.deepEqual(await sweep(desk, a), lost);
  assert.deepEqual(await observe(a), returned(a));
  assert.deepEqual(await observe(b), pending(b));
  const recover = (d, ledger, block) => d('reconcile_staged_return_at', ledger, 1n, block);
  assert.equal(await recover(other, first, 2n), false);
  assert.equal(await recover(desk, second, 2n), false);
  assert.equal(await recover(desk, first, 0n), false);
  assert.equal(await desk('reconcile_mistransfer_at', first, 1n, 2n), false);
  assert.equal(await recover(desk, first, 2n), true);
  assert.equal(await recover(desk, first, 2n), false);
  assert.equal((await desk('staged_return_status', first)).block.some, 2n);
  assert.equal((await other('staged_return_status', first)).id, 0n);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal((await sweep(desk, b)).code, 2);
  assert.equal(await admin('set_mode', 1), true);
  // Trust persists across retirement. Neither a pause nor removal from
  // the trust list permits a new transfer, even on the original pool ID.
  const stray = await ledger(ctx, pool, 4n);
  const strayId = bytes(stray.id);
  assert.equal(await admin('trust_foreign', strayId, true), true);
  assert.equal(await manager('retire_pool', 7n), true);
  await stray.mint(alice, 500n);
  await stray.stage(alice, 100n);
  const probe = () => desk('mistransfer_balance', strayId);
  const recoverForeign = (caller = desk) =>
    caller('withdraw_mistransfer', strayId, 1n, 100n, 4n, expires);
  assert.deepEqual({...await probe()}, {code:0, balance:100n, fee:4n});
  assert.equal((await recoverForeign(other)).code, 5);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal((await recoverForeign()).code, 2);
  assert.equal(await admin('set_mode', 1), true);
  assert.equal(await admin('set_access', bytes(alice), 1), true);
  assert.equal((await recoverForeign()).code, 2);
  assert.equal(await admin('set_access', bytes(alice), 0), true);
  assert.equal(await admin('trust_foreign', strayId, false), true);
  assert.equal((await recoverForeign()).code, 3);
  assert.equal(await admin('trust_foreign', strayId, true), true);
  for (let i = 0; i < 8; ++i) assert.equal((await probe()).balance, 100n);
  assert.equal((await recoverForeign()).code, 4);
  assert.equal((await desk('mistransfer_status', strayId)).id, 0n);
  assert.deepEqual(await observe(stray), [396n, 100n, 0n, 0n, 2996n]);
  await pic.advanceTime(60_001);
  const recovered = await recoverForeign();
  assert.equal(recovered.state, 3);
  assert.equal(recovered.block.some, 1n);
  assert.deepEqual(await recoverForeign(), recovered);
  assert.deepEqual(await observe(stray), [492n, 0n, 0n, 0n, 2996n]);
  assert.equal((await stray.history()).log_length, 2n);
  const paid = await sweep(desk, b);
  assert.equal(paid.state, 3);
  assert.equal(paid.block.some, 2n);
  assert.deepEqual(await sweep(desk, b), paid);
  for (const token of tokens) {
    assert.deepEqual(await observe(token), returned(token));
    // A transfer can arrive on the original ID after retirement. Its owner
    // remains able to return it without registering an ordinary pool account.
    await token.stage(alice, 30n);
    const late = await sweep(desk, token, 2n, 30n);
    assert.equal(late.state, 3);
    assert.equal(late.block.some, 4n);
    assert.deepEqual(await observe(token), [500n-4n*token.fee, 0n, 60n-token.fee, 40n, 2996n]);
    assert.equal((await token.history()).log_length, 5n);
  }
  assert.deepEqual(await desk('balances'), initial);
  if (process.env.RANGESWAP_RECOVERY_OFFICIAL === '1') {
    await archivedReceipt(ctx, {canisterId:pool, admin, desk, other});
    console.log("Verified official return after retirement");
  }
}

// This opt-in rehearsal reads the very same receipt on the live DFINITY
// ledger and then through its archive. No test-only pool entry point is used.
async function archivedReceipt(ctx, {canisterId, admin, desk, other}) {
  const {deploy, readTransfer, checkTransfer} = await import('./official/scenario.mjs');
  const token = await deploy({...ctx, canisterId}, 0);
  const {actor} = token;
  const id = token.id.toUint8Array();
  const staging = {owner:canisterId, subaccount:[Uint8Array.from(await desk('staging_subaccount'))]};
  const wallet = {owner:alice, subaccount:[]};
  const move = (to, amount) => actor.icrc1_transfer({
    to, amount, fee:[2n], from_subaccount:[], memo:[], created_at_time:[],
  });
  assert.equal(await admin('trust_foreign', id, true), true);
  assert.deepEqual(await move(staging, 100n), {Ok:2n});
  const result = await desk('withdraw_mistransfer', id, 1n, 100n, 2n, await deadline(ctx.pic));
  assert.equal(result.block.some, 3n);
  const tx = await readTransfer(ctx, token, 3n, false);
  checkTransfer(tx, staging, wallet, 100n, 2n);
  const verify = (caller, block) => caller('verify_mistransfer_receipt', id, 1n, block);
  assert.equal(await verify(desk, 3n), true);
  assert.equal(await actor.icrc1_balance_of(wallet), 9996n);
  assert.equal(await actor.icrc1_balance_of(staging), 0n);
  assert.equal(await actor.icrc1_balance_of({owner:canisterId, subaccount:[]}), 2996n);
  for (const i of [4n,5n]) assert.deepEqual(await move({owner:bob,subaccount:[]}, i), {Ok:i});
  await ctx.pic.tick(20);
  assert.deepEqual(await readTransfer(ctx, token, 3n, true), tx);
  assert.equal(await verify(other, 3n), false);
  assert.equal(await verify(desk, 2n), false);
  assert.equal(await verify(desk, 3n), true);
  assert.equal(await desk('reconcile_mistransfer_at', id, 1n, 3n), false);
  assert.deepEqual(await desk('mistransfer_status', id), result);
  console.log('Verified staged return at DFINITY ledger and archive block 3');
}
