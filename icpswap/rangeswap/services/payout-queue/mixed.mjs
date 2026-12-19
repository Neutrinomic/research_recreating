// Installed registry V6, C14 and two local ledgers. Only runMixed changes
// pool state. The wallet sees a transport restricted to pending activity.
import {Assert} from 'node:assert';
import {readFileSync, realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {alice, bob} from '../../test/rehearse.mjs';
import {client, digest} from '../registry/test/wallet.mjs';
import {ActivityChanged} from '../owner-activity/client.mjs';
import {args as installArgs, runMixed} from '../owner-activity/test/mixed.mjs';
import {withdrawalQueue} from './client.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const V6 = 'd90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2';
const C14 = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const ledger = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const path = name => fileURLToPath(new URL(name, import.meta.url));

function loopback(pic) {
  const url = new URL(pic.client.serverClient.baseUrl);
  assert.ok(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    && url.port && /^\/instances\/\d+$/.test(pic.client.instancePath), 'loopback PocketIC required');
}

function pin(file, expected) {
  assert.equal(realpathSync(file), file);
  assert.equal(digest(readFileSync(file)), expected, file);
}

export function args(ctx) {
  loopback(ctx.pic);
  assert.equal(ctx.baseline.wasmSha256, V6);
  assert.equal(digest(ctx.baseline.wasm), V6);
  assert.ok(ctx.baseline.wire.create_pool);
  const pool = path('../../target/candidate14');
  assert.equal(resolve(process.env.RANGESWAP_POOL_DIR), pool, 'reviewed C14 pool directory required');
  const registry = path('../registry-v6/target/exact/build/registry');
  pin(registry+'.manifest.json', '151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a');
  pin(registry+'.wasm', V6);
  pin(pool+'/rangeswap.manifest.json', '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a');
  pin(pool+'/rangeswap.wasm', C14);
  pin(path('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'), ledger);
  return installArgs(ctx);
}

// Independent expectations from the fixture's admission order. Bob has
// transaction 2, so Alice's request 44 is her ninth operation in slot 10.
const expected = [
  ['funding', 2], ['manual', 8], ['unknown', 9, 44n], ['feeHold', 10, 55n, 44n],
  ['sparse', 43, 55n, 44n], ['reconnect', 44, 55n, 44n], ['paused', 44, 55n, 44n],
  ['frozen', 44, 55n, 44n], ['released', 44, 44n], ['retry', 45, 211n, 44n],
  ['recovered', 45], ['retired', 45], ['closed', 46],
];
const slots = new Map([[44n, 10], [55n, 11], [211n, 46]]);

function reader(feed, {cached, disconnect} = {}) {
  const replies = [];
  const queue = withdrawalQueue({...feed, async query(method, ...args) {
    assert.equal(method, 'owner_activity');
    assert.equal(feed.wire[method].mode, 'query');
    assert.deepEqual(args, [replies.at(-1)?.some.next ?? [], 32, true]);
    const page = cached && !replies.length ? cached : await feed.query(method, ...args);
    replies.push(page);
    if (replies.length === disconnect) queue.invalidate();
    return page;
  }});
  return {queue, replies};
}

async function check(feed, examined, ids) {
  const {stage, owner, ledgers, pool, registry, creation} = feed;
  const [who, where, service, a, b] = [owner, pool, registry, ...ledgers].map(p => p.toText());
  const meta = await feed.query('metadata');
  const balances = await feed.query('balances');
  const fees = [meta.fee0, meta.fee1];
  const {queue, replies} = reader(feed);
  const result = await queue.read();
  const {items, assets, policy} = result;
  assert.deepEqual([result.owner, result.pool, result.registry, result.creation, result.records],
    [who, where, service, creation, meta.records]);
  assert.deepEqual([result.pendingFunding, policy.mode, policy.canExit, policy.paused, policy.retired],
    [Number(stage === 'funding'), meta.mode, stage !== 'frozen', stage === 'paused',
      ['retired', 'closed'].includes(stage)]);
  assert.deepEqual([result.pages, result.examined, replies.length],
    [Math.ceil(examined/32), examined, Math.ceil(examined/32)]);
  assert.deepEqual(replies.at(-1).some.next, []);
  assert.deepEqual(items.map(item => item.request.id), ids);
  const gross = [0n, 0n], authorized = [0n, 0n];
  for (const [i, id] of ids.entries()) {
    const item = items[i], lost = id === 44n, side = Number(lost);
    const amount = lost ? 1000n : 500n, fee = fees[side];
    const operation = await feed.query('operation', id);
    assert.deepEqual([operation.output.gross, operation.output.fee, operation.output.state],
      [amount, fee, lost ? 3 : 7]);
    assert.deepEqual([item.txIndex, item.leg, item.lane, item.request, item.caller, item.token],
      [slots.get(id), 1, 0, {kind:'ordinary', id}, who, lost ? b : a]);
    assert.deepEqual(item.from, {owner:where, subaccount:[]});
    assert.deepEqual(item.to, {owner:who, subaccount:lost ? Array(32).fill(37) : []});
    assert.deepEqual([item.amount, item.fee, item.netIfPaid, item.state],
      [amount, fee, amount-fee, lost ? 'unknown' : 'feeHold']);
    assert.equal(item.label, 'Withdraw available balance');
    assert.equal(item.memo, null);
    assert.ok(item.guidance.text.length);
    if (lost) {
      assert.deepEqual([item.nextActor, item.guidance.method], ['owner', 'reconcile_at']);
    } else if (policy.paused || !policy.canExit) {
      assert.deepEqual([item.nextActor, item.guidance.method, item.guidance.alternative],
        ['operator', undefined, undefined]);
    } else {
      assert.deepEqual([item.nextActor, item.guidance.method, item.guidance.alternative],
        ['owner', 'resume', 'return_refused']);
    }
    gross[side] += amount;
    authorized[side] += fee;
  }
  assert.deepEqual([result.token0TotalAmount, result.token1TotalAmount], gross);
  assert.deepEqual([balances.reserved0, balances.reserved1], gross);
  assert.deepEqual(assets.map(x => [x.ledger, x.available, x.reserved, x.agreedFees, x.netIfPaid]),
    [a, b].map((token, i) => [token, balances['available'+i], gross[i], authorized[i], gross[i]-authorized[i]]));
  return {result, replies};
}

export async function seed(ctx) {
  loopback(ctx.pic);
  const stages = [];
  let saved, pages = 0, totals;
  await runMixed(ctx, async feed => {
    const [stage, examined, ...ids] = expected[stages.length];
    assert.equal(feed.stage, stage);
    assert.equal(feed.owner.toText(), alice.toText());
    assert.equal(feed.registry.toText(), ctx.canisterId.toText());
    const {result, replies} = await check(feed, examined, ids);
    pages += result.pages;
    stages.push(stage);
    if (stage === 'feeHold') {
      totals = [result.token0TotalAmount, result.token1TotalAmount];
      const other = client(ctx.pic, feed.pool, feed.wire, bob);
      const guest = {...feed, owner:bob, query:other};
      const {result:empty} = await check(guest, 1, []);
      assert.deepEqual(empty.assets.map(x => x.available), [1000n, 0n]);
      await assert.rejects(reader({...feed, query:other}).queue.read(), /mismatch/i);
      await assert.rejects(reader({...guest, query:feed.query}).queue.read(), /mismatch/i);
    }
    if (stage === 'sparse') {
      [saved] = replies;
      const {examined, rows, next} = saved.some;
      assert.deepEqual([examined, rows, next], [32, [], [101n, 0n, 0n]]);
      const limited = reader(feed);
      await assert.rejects(limited.queue.read({maxPages:1}), /page budget/i);
      assert.equal(limited.replies.length, 1);
      const lost = reader(feed, {disconnect:2});
      await assert.rejects(lost.queue.read(), /disconnect|invalidat|cancel/i);
      await assert.rejects(lost.queue.read(), /disconnect|invalidat|cancel/i);
      assert.equal(lost.replies.length, 2);
    }
    if (stage === 'reconnect') {
      // The fixture revoked an LP approval between these two genuine pages.
      // Amounts still match, so only checking the two totals would miss it.
      const stale = reader(feed, {cached:saved});
      await assert.rejects(stale.queue.read(), ActivityChanged);
      assert.equal(stale.replies.length, 2);
      const newer = stale.replies[1].some;
      assert.ok(newer.records > saved.some.records);
      assert.deepEqual(newer.rows, replies[1].some.rows);
      assert.deepEqual([newer.balances.reserved0, newer.balances.reserved1], totals);
    }
  });
  assert.deepEqual(stages, expected.map(row => row[0]));
  console.log('QUEUE_MIXED', JSON.stringify({registry:V6, pool:C14, ledger, stages, pages,
    held:totals.map(String), callerIsolation:true, stale:true, disconnect:true,
    pageBudget:true, retired:true, finalExamined:expected.at(-1)[1]}));
}
