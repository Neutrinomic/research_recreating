// Paid C14/V5 variant of services/portfolio/test/holdings.mjs. Its original
// C13/V4 scenario deliberately rejects these images and always exits in seed.
// Keep this fixture live through the catalog KEEP. No synthetic catalog rows.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory, init} from '../../../peers/ledger/idl.mjs';
import {alice, bob, deadline, install, intent, waitFor} from '../../../test/rehearse.mjs';
import {active, loadPool} from '../../registry/test/rehearse.mjs';
import {bytes, client, digest} from '../../registry/test/wallet.mjs';
import {image} from '../../index/test/rehearse.mjs';
import {createDiscovery} from '../../index/discovery.mjs';
import {createPortfolio} from '../../portfolio/reader.mjs';

const POOL = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const REGISTRY = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const V1 = 'ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2';
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
export const guest = Principal.anonymous();
export const hex = id => Buffer.from(id).toString('hex');
const principal = id => Principal.fromUint8Array(id);
const account = owner => ({owner, subaccount: []});

async function peers(ctx) {
  const target = fileURLToPath(new URL('../../../target/', import.meta.url));
  const pool = join(target, 'candidate14'), dir = join(target, 'reg14-strict/final/build');
  const pin = async (path, sha) => assert.equal(digest(await readFile(path)), sha, path);
  await pin(join(pool, 'rangeswap.manifest.json'), '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a');
  await pin(join(dir, 'registry.manifest.json'), '4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1');
  const ledger = await readFile(join(target, 'ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'));
  const registry = await image('registry', dir), build = await loadPool(pool);
  assert.deepEqual([digest(ctx.baseline.wasm), digest(registry.wasm), digest(build.wasm), digest(ledger)],
    [V1, REGISTRY, POOL, LEDGER]);
  assert.equal(build.wire.configure, undefined);
  assert.equal(build.wire.owner_activity.mode, 'query');
  return {registry, build, ledger};
}

// All 128 token identities are used. The final pool shares the first pair
// at a different tier, so a pair-only match cannot pass the recovery test.
export async function activate(ctx) {
  const {registry, build, ledger} = await peers(ctx);
  const {pic, sender, canisterId} = ctx;
  const registryId = await install(ctx, registry.wasm, registry.constructor.encode([null]));
  const f = await active({...ctx, baseline: registry, canisterId: registryId}, build);
  const {gov, govern, bank, token} = f;
  const roles = [sender, gov, alice, bob, guest, registryId, canisterId];
  assert.equal(new Set(roles.map(p => p.toText())).size, roles.length);
  const user = client(pic, registryId, registry.wire, sender);
  const watch = client(pic, registryId, registry.wire, guest);
  await bank.mint(sender, 385n);
  await bank.approve(sender, 383n);
  assert.equal((await user('move_funds', 1n, 2, 381n, 2n, await deadline(pic))).state, 2);
  const created = [{id:f.id, creation:f.creation, asset:token.id, tier:3000}];
  let nonce = 2n;
  for (let n = 2; n <= 128; n++) {
    const asset = n === 128 ? token.id : await install(ctx, ledger, IDL.encode(init({IDL}), [3n]));
    const tier = n === 128 ? 500 : 3000;
    if (n !== 128) assert.equal(await govern('set_token', bytes(asset), 3n, true), 0);
    const id = await install(ctx, build.wasm, build.arg);
    assert.equal(await client(pic, id, build.wire, sender)('authorize_registry', bytes(registryId)), true);
    await pic.updateCanisterSettings({canisterId:id, sender, controllers:[gov, registryId]});
    assert.equal(await govern('queue_pool', bytes(id)), 0);
    const expires = await deadline(pic);
    const pass = await user('issue', nonce++, bytes(bank.id), bytes(asset), tier, 3n, expires);
    assert.equal(pass.state, 4);
    const result = await user('create_pool', nonce++, pass.ticket, [0n, 1n << 32n, 0n], expires);
    assert.equal(result.state, 2);
    assert.ok(result.creation > created.at(-1).creation);
    created.push({id, creation:result.creation, asset, tier});
  }
  assert.equal((await govern('revenue')).some.earned, 384n);
  const entries = [];
  for (let i = 0; i < 5; i++) {
    const page = await watch('pools', 3, entries.at(-1)?.creation ?? 0n, 32);
    assert.equal(page.length, i === 4 ? 0 : 32);
    entries.push(...page);
  }
  assert.equal(new Set(entries.flatMap(e => [hex(e.ledger0), hex(e.ledger1)])).size, 128);
  assert.equal(new Set(entries.map(e => hex(e.id))).size, 128);
  for (const [i, row] of entries.entries()) {
    const source = created[i];
    assert.deepEqual([row.id, row.creation, row.phase, row.tier, hex(row.hash)],
      [bytes(source.id), source.creation, 3, source.tier, POOL]);
    assert.deepEqual([hex(row.ledger0), hex(row.ledger1)].sort(),
      [hex(bytes(bank.id)), hex(bytes(source.asset))].sort());
  }
  console.log('CATALOG_MARKET', JSON.stringify({
    pool:POOL, registry:REGISTRY, ledger:LEDGER, baseline:V1, paid:entries.length, ledgers:128,
  }));
  return {entries, govern, gov, watch, registryId, registryWire:registry.wire, poolWire:build.wire};
}

export async function open(ctx, f, ordinal, who) {
  const {pic, sender} = ctx;
  const row = f.entries[ordinal - 1], id = principal(row.id);
  const desk = client(pic, id, f.poolWire, who);
  assert.equal(await client(pic, id, f.poolWire, f.gov)('set_mode', 0), true);
  const {fee0, fee1} = await desk('metadata');
  const expires = await deadline(pic);
  const assets = [];
  for (const [i, raw] of [row.ledger0, row.ledger1].entries()) {
    const ledger = principal(raw);
    const as = who => {
      const actor = pic.createActor(idlFactory, ledger);
      actor.setPrincipal(who);
      return actor;
    };
    const wallet = as(who), fee = await wallet.icrc1_fee();
    const balance = target => wallet.icrc1_balance_of(account(target));
    assert.equal(fee, i === 0 ? fee0 : fee1);
    const before = await balance(who);
    // Keep spendable credit at the first pool for swaps on both sides of KEEP.
    const amount = ordinal === 1 ? 4500n : 3000n;
    await as(sender).mint(account(who), amount + fee * 2n);
    const approved = await wallet.icrc2_approve({spender:account(id), amount:amount + fee, fee:[fee],
      expected_allowance:[0n], expires_at:[], from_subaccount:[], memo:[], created_at_time:[]});
    assert.ok('Ok' in approved);
    const request = intent(i + 1, 4, amount, {zero_for_one:i === 0, expires, fee0, fee1});
    assert.equal(await desk('submit', request), 0);
    const receipt = await waitFor(pic, desk, request.id);
    assert.deepEqual([receipt.decision, receipt.funding.state], [5, 4]);
    assert.equal(await balance(who), before);
    assert.equal(await balance(id), amount);
    assets.push({balance, fee, before});
  }
  const mint = {id:3n, op:1, position:0n, lower:-60, upper:60, desired0:3000n, desired1:3000n,
    liquidity:[], minimum0:0n, minimum1:0n, other:bytes(guest), limit:0, order:0n, fee0, fee1, expires, subaccount:[]};
  assert.equal(await desk('liquidity', mint), 0);
  await waitFor(pic, desk, 3n);
  const p = await desk('position', 1n);
  assert.deepEqual([p.owner, p.id], [bytes(who), 1n]);
  assert.ok(p.liquidity.some(v => v > 0n));
  return {desk, id, mint, assets, who};
}

export function readers(ctx, f, catalog) {
  const peers = new Map(f.entries.map(e => [hex(e.id), f.poolWire]));
  peers.set(hex(bytes(f.registryId)), f.registryWire);
  peers.set(hex(bytes(ctx.canisterId)), catalog.wire);
  const settings = {registry:bytes(f.registryId), registryWire:f.registryWire, poolWire:f.poolWire,
    catalog:bytes(ctx.canisterId), catalogWire:catalog.wire,
    query(peer, method, arg) {
      assert.equal(peers.get(hex(peer))?.[method]?.mode, 'query');
      return ctx.pic.queryCall({sender:guest, canisterId:principal(peer), method, arg});
    }};
  return {direct:createDiscovery(settings), wallet:createPortfolio(settings)};
}

export async function close(ctx, last, view) {
  const {desk, id, mint, assets, who} = last;
  const [p] = view.positions;
  assert.equal(view.recovery, true);
  assert.deepEqual([view.entry.id, p.owner], [bytes(id), bytes(who)]);
  assert.deepEqual(p, await desk('position', 1n));
  assert.equal((await desk('pool_terms')).can_exit, true);
  const request = {...mint, id:4n, op:4, position:p.id, lower:0, upper:0, desired0:0n, desired1:0n,
    liquidity:p.liquidity, minimum0:p.principal0, minimum1:p.principal1, expires:await deadline(ctx.pic)};
  assert.equal(await desk('liquidity', request), 0);
  const result = await waitFor(ctx.pic, desk, 4n);
  assert.deepEqual([result.output.state, result.refund.state], [4, 4]);
  assert.equal(await desk('liquidity', request), 0);
  await ctx.pic.tick(4);
  assert.deepEqual(await desk('operation', 4n), result);
  const net = [];
  for (const [i, t] of assets.entries()) {
    const gross = p['principal' + i];
    assert.ok(gross > t.fee);
    assert.equal(await t.balance(who), t.before + gross - t.fee);
    assert.equal(await t.balance(id), 3000n - gross);
    net.push(Number(gross - t.fee));
  }
  return net;
}
