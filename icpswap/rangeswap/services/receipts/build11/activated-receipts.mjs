import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, intent, deadline, waitFor} from '../../../test/rehearse.mjs';
import {seed as exercise, checkTransfer, readTransfer} from './activated-official.mjs';
import {verified, releases} from '../../../test/official/release.mjs';
import {scan, certifiedTip} from '../certified.mjs';
import {icrc3Reader, startBeforeSubmit, sync, reconcile} from '../client.mjs';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {idlFactory} from '../../../peers/ledger/idl.mjs';
export {args} from '../../../test/chunked.mjs';

// Exercise the SDK's Actor, Candid and Certificate logic. Only the transport
// is local to the PocketIC instance created by cdk-rsx.
function readOnlyAgent(pic) {
  return {
    getPrincipal: async () => Principal.anonymous(),
    async query(canisterId, {methodName, arg}) {
      assert.ok(['icrc3_get_blocks', 'icrc3_get_tip_certificate'].includes(methodName));
      const bytes = await pic.queryCall({
        canisterId, method: methodName, arg, sender: Principal.anonymous(),
      });
      return {status: 'replied', reply: {arg: new Uint8Array(bytes)}};
    },
  };
}

export async function seed(ctx) {
  const {pic, canisterId: pool, callAs, baseline} = ctx;
  await pic.resetCertifiedTime();
  await exercise(ctx);
  const desk = (name, ...args) => callAs(alice, baseline, name, ...args);
  const {ledger0, ledger1} = await desk('metadata');
  const [a, b] = [ledger0, ledger1].map(v => Principal.fromUint8Array(Uint8Array.from(v)));
  const subnet = await pic.getCanisterSubnetId(a);
  const rootKey = Uint8Array.from(await pic.getPubKey(subnet));
  const reader = icrc3Reader(readOnlyAgent(pic));
  const config = {reader, ledger: a, rootKey, pool, pageSize: 4};

  await mkdir(new URL('./target/', import.meta.url), {recursive: true});
  const dir = await mkdtemp(fileURLToPath(new URL('./target/checkpoint-', import.meta.url)));
  const watch = (ledger, id, leg) => ({
    ...config, ledger, owner: alice, id, leg, file: dir + '/' + ledger.toText() + '-' + id + '-' + leg,
  });
  const calls = [];
  const signer = {
    rootKey,
    getPrincipal: async () => alice,
    async update(canisterId, {methodName, arg}) {
      assert.equal(canisterId.toText(), pool.toText());
      const decoded = baseline.wire[methodName].decodeRequest(arg);
      calls.push([methodName, ...decoded]);
      const reply = await pic.updateCall({canisterId, sender: alice, method: methodName, arg});
      return {reply: new Uint8Array(reply)};
    },
  };
  const funding = watch(b, 8n, 0);
  const initial = await startBeforeSubmit(funding);
  assert.equal(initial.tip.index, '3');

  const oldTip = await reader.tip(b);
  const oldA = await reader.tip(a);
  await assert.rejects(startBeforeSubmit(funding), /checkpoint exists/);
  const archived = new Set();
  const counted = {
    ...reader,
    async blocks(peer, range) {
      const result = await reader.blocks(peer, range);
      if (peer.toText() !== a.toText()) {
        for (const {id} of result.blocks) archived.add(Number(id));
      }
      return result;
    },
  };
  const walk = await scan({...config, reader: counted}, undefined, () => true);
  assert.equal(walk.tip.index, '13');
  assert.deepEqual(walk.matches, Array.from({length: 14}, (_, i) => BigInt(13 - i)));
  assert.deepEqual([...archived].sort((x, y) => x - y), Array.from({length: 10}, (_, i) => i));
  assert.deepEqual((await sync(watch(a, 1n, 0))).candidates, [3n]); // staged sweep
  assert.deepEqual((await sync(watch(a, 3n, 1))).candidates, [6n]); // custom account
  assert.deepEqual((await sync(watch(a, 4n, 0))).candidates, [8n]); // allowance pull
  assert.deepEqual((await sync(watch(a, 4n, 2))).candidates, [9n]); // refund
  assert.deepEqual((await sync(watch(b, 4n, 1))).candidates, [3n]); // output
  assert.deepEqual((await sync(watch(a, 6n, 0))).candidates, [13n]); // local tail
  assert.deepEqual(await reconcile(watch(a, 7n, 1), signer, baseline.wire), {index: null, applied: false});
  assert.equal(calls.length, 0);

  const actor = pic.createActor(idlFactory, b);
  actor.setPrincipal(alice);
  const grant = (amount, expected) => actor.icrc2_approve({
    spender: {owner: pool, subaccount: []}, amount, fee: [3n], expected_allowance: [expected],
    expires_at: [], from_subaccount: [], memo: [], created_at_time: [],
  });
  assert.deepEqual(await grant(103n, 0n), {Ok: 4n});
  assert.equal(await desk('submit', intent(8, 4, 100, {zero_for_one: false, expires: await deadline(pic)})), 0);

  // Force the bounded callback to time out after the ledger has committed.
  // The first archive takes several rounds to create. No block or response
  // is injected into the ledger or the pool.
  await pic.tick();
  assert.equal((await desk('operation', 8n)).funding.state, 2);
  assert.equal((await reader.blocks(b, {start: 5n, length: 1n})).log_length, 6n);
  await pic.advanceTime(65_000);
  await pic.tick(20);
  const held = await desk('operation', 8n);
  assert.equal(held.funding.state, 3);
  assert.equal(held.settled, false);
  assert.equal((await desk('balances')).available1, 0n);
  const balance = owner => actor.icrc1_balance_of({owner, subaccount: []});
  assert.equal(await balance(pool), 101n);
  assert.equal(await balance(alice), 12886n);

  // Move the genuine receipt to the second archive batch before recovery.
  for (let i = 0n, expected = 0n; i < 5n; i++) {
    const next = i === 4n ? 0n : i + 1n;
    assert.deepEqual(await grant(next, expected), {Ok: 6n + i});
    expected = next;
  }
  await pic.tick(20);
  assert.equal((await reader.blocks(b, {start: 5n, length: 1n})).archived_blocks.length, 1);
  assert.equal(await balance(alice), 12871n);

  // Verify the actual archive module and full transfer separately from the tip walker.
  const {archiveHash} = await verified(releases[1]);
  const receipt = await readTransfer(ctx, {actor, id: b, archiveHash}, 5n, true);
  const wallet = {owner:alice, subaccount:[]}, vault = {owner:pool, subaccount:[]};
  checkTransfer(receipt, wallet, vault, 103n, 3n, vault);
  assert.equal(await desk('verify_receipt', 8n, 0, 5n), true);
  assert.equal(await callAs(bob, baseline, 'verify_receipt', 8n, 0, 5n), false);
  assert.equal(await desk('reconcile_at', 8n, 0, 4n), false);
  assert.deepEqual(await desk('operation', 8n), held);
  console.log('Verified February archive', archiveHash);
  // Alter only decoded client inputs. Neither actual canister is modified.
  const snapshot = await readFile(funding.file, 'utf8');
  let controls = 0;
  async function reject(overrides, reason) {
    await assert.rejects(reconcile({...funding, ...overrides}, signer, baseline.wire), reason);
    assert.equal(await readFile(funding.file, 'utf8'), snapshot);
    assert.equal(calls.length, 0);
    controls++;
  }
  const replaceTip = proof => ({reader: {...reader, tip: async () => proof}});
  await reject(replaceTip([]), /no certified ledger tip/);
  await reject(replaceTip(oldA), /wrong ledger or tip witness/);
  const [fresh] = await reader.tip(b);
  await reject(replaceTip([{...fresh, hash_tree: oldTip[0].hash_tree}]), /wrong ledger or tip witness/);
  await reject({maxBlocks: 6}, /exceeds block budget/);
  await reject({ledger: a}, /wrong checkpoint network or ledger/);
  await reject({reader: icrc3Reader({...readOnlyAgent(pic), getPrincipal: async () => alice})}, /anonymous IC query agent/);
  await reject({owner: bob}, /wrong signing owner/);
  await reject({id: 7n}, /wrong or damaged receipt checkpoint/);

  const corrupt = mutate => ({reader: {
    ...reader,
    async blocks(peer, range) {
      const result = await reader.blocks(peer, range);
      mutate(result, peer.toText() !== b.toText());
      return result;
    },
  }});
  await reject(corrupt((r, archive) => {
    if (!archive && r.blocks.length) r.blocks.pop();
  }), /missing ledger block/);
  await reject(corrupt((r, archive) => {
    if (!archive && r.blocks.length) r.blocks.push(r.blocks[0]);
  }), /duplicate or unexpected block/);
  await reject(corrupt((r, archive) => {
    if (!archive && r.blocks.length) r.blocks[0].id = 0n;
  }), /duplicate or unexpected block/);
  await reject(corrupt((r, archive) => {
    if (!archive && r.blocks.length) Object.fromEntries(r.blocks[0].block.Map).ts.Nat++;
  }), /block hash mismatch/);
  await reject(corrupt((r, archive) => {
    if (!archive) r.log_length--;
  }), /short ledger log/);
  await reject(corrupt((r, archive) => {
    if (archive) r.blocks.pop();
  }), /incomplete archive page/);
  await reject(corrupt((r, archive) => {
    if (archive) r.blocks[0].id = 0n;
  }), /wrong archive block/);
  await reject(corrupt((r, archive) => {
    if (archive) r.archived_blocks.push({});
  }), /incomplete archive page/);
  await reject(corrupt((r, archive) => {
    if (archive) {
      const receipt = r.blocks.find(row => row.id === 5n);
      if (receipt) Object.fromEntries(Object.fromEntries(receipt.block.Map).tx.Map).amt.Nat++;
    }
  }), /block hash mismatch/);
  await reject(corrupt(r => {
    if (r.archived_blocks.length) r.archived_blocks[0].callback[1] = 'icrc1_transfer';
  }), /invalid archive callback/);
  await reject(corrupt(r => {
    if (r.archived_blocks.length) r.archived_blocks[0].callback[0] = pool;
  }), /invalid archive callback/);
  await reject(corrupt(r => {
    if (r.archived_blocks.length) r.archived_blocks[0].args[0].length = 0n;
  }), /invalid archive range/);
  await reject(corrupt(r => {
    if (r.archived_blocks.length) r.archived_blocks.push(r.archived_blocks[0]);
  }), /overlapping archive range/);

  const damaged = JSON.parse(snapshot);
  damaged.tip.hash = '00'.repeat(32);
  await writeFile(funding.file + '.damaged', JSON.stringify(damaged));
  await reject({file: funding.file + '.damaged'}, /checkpoint hash mismatch/);
  assert.deepEqual(await desk('operation', 8n), held);
  assert.equal((await desk('balances')).available1, 0n);
  assert.equal(await balance(pool), 101n);

  // The checkpoint must survive a disconnected caller between verifying
  // the chain and the first signed update. Replay uses a fresh certificate.
  const offline = {...signer, update: async () => { throw new Error('disconnected'); }};
  await assert.rejects(reconcile(funding, offline, baseline.wire), /disconnected/);
  const saved = await readFile(funding.file, 'utf8');
  assert.equal(JSON.parse(saved).tip.index, '10');
  assert.deepEqual(JSON.parse(saved).hints, ['5']);
  await assert.rejects(sync({...funding, ...replaceTip(oldTip)}), /tip rolled back/);
  assert.equal(await readFile(funding.file, 'utf8'), saved);
  assert.deepEqual(await desk('operation', 8n), held);
  const resumed = {...funding, reader: {
    ...reader, blocks: async () => assert.fail('already verified history was rescanned'),
  }};

  assert.deepEqual(await reconcile(resumed, signer, baseline.wire), {index: 5n, applied: true});
  assert.deepEqual(calls, [['verify_receipt', 8n, 0, 5n], ['reconcile_at', 8n, 0, 5n]]);
  const paid = await waitFor(pic, desk, 8n);
  assert.equal(paid.funding.block.some, 5n);
  assert.equal(paid.decision, 5);
  assert.deepEqual(await reconcile(funding, signer, baseline.wire), {index: 5n, applied: false});
  assert.deepEqual(await desk('operation', 8n), paid);
  assert.equal((await desk('balances')).available1, 100n);
  assert.equal((await desk('balances')).reserved0, 198n);
  assert.equal(await balance(pool), 101n);
  assert.equal(await balance(alice), 12871n);
  assert.equal((await reader.blocks(b, {start: 5n, length: 1n})).log_length, 11n);
  await pic.advanceTime(360_000);
  await pic.tick();
  await assert.rejects(certifiedTip(config), /minutes in the future/);
  console.log('Certified recovery', JSON.stringify({pool: baseline.wasmSha256, index: 5, credit: 100, replay: false, controls, archivedA: archived.size}));
}
