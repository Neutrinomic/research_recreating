// Fresh-install workload. Run via measurement/run.sh, with the exact generated
// client from the manifest. Each population, width and profiling run is isolated.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {alice, bo, checkReceipt, identity, installLedgers, nowNs} from './ledgers.mjs';
import {capture, systemWindow} from '../measurement/profile.mjs';

const seats = Number(process.env.MDX_SEATS ?? 2);
const width = Number(process.env.MDX_WIDTH ?? 1);
const profile = process.env.MDX_PROFILE === '1';
const sustained = process.env.MDX_SUSTAINED === '1';
assert.ok([2, 12].includes(seats) && [1, 6].includes(width));
assert.ok(!profile || width === 1, 'profile one update at a time');
assert.ok(!sustained || (seats === 12 && width === 6 && !profile));
const users = [alice, bo, ...Array.from({length: seats - 2}, (_, i) => identity(10 + i))];
const amount = 100_000n, price = 25_000n * 100_000_000n;
const deposit = [5_000_000_000n, 100_000_000n];
const waveSize = 6, waves = sustained ? 96 : 8;
const now = () => performance.now();
const list = (n, f) => Array.from({length: n}, (_, i) => f(i));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const order = (side, key, i, limit = price, size = amount) => ({
  sender: users[(2 * i + side) % seats], args: [1, BigInt(key), side, size, limit, 0, 0n],
});

function metrics(samples) {
  const values = samples.map(x => x.ms).sort((a, b) => a - b);
  const at = p => values[Math.ceil(values.length * p) - 1];
  return {count: values.length, p50Ms: at(.50), p95Ms: at(.95), maxMs: at(1)};
}

// Queue distinct ingress messages before the first tick. pic-js awaitCall
// ticks once per ticket, which would add artificial rounds to the burst.
// Use its same local-only ingressStatus protocol, never retry a submission.
async function batch({pic, canisterId, baseline}, entries) {
  const wire = baseline.wire.order;
  const effective = {CanisterId: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const pending = new Map(), replies = [];
  const started = now();
  for (const [index, {sender, args}] of entries.entries()) {
    const start = now();
    const payload = wire.encodeRequest(args);
    const ticket = await pic.client.submitCall({canisterId, sender, method: wire.methodName, payload});
    const messageId = {effective_principal: effective, message_id: ticket.messageId};
    pending.set(index, {start, messageId, bytes: payload.byteLength});
  }
  let rounds = 0;
  while (pending.size) {
    assert.ok(++rounds <= 100, 'burst did not drain within 100 rounds');
    await pic.tick();
    for (const [index, {start, messageId, bytes}] of pending) {
      const result = await pic.client.ingressStatus({messageId});
      if (!result) continue;
      assert.ok(result.body, 'ingress rejected');
      const code = wire.decodeResponse(new Uint8Array(result.body));
      replies[index] = {code, ms: now() - start, bytes, round: rounds};
      pending.delete(index);
    }
  }
  return {ms: now() - started, rounds, replies};
}

function summarize(batches, fills, ms = batches.reduce((sum, b) => sum + b.ms, 0)) {
  const replies = batches.flatMap(b => b.replies);
  const completed = replies.filter(r => r.code === 0).length;
  return {...metrics(replies), ms, completed, fills, refused: replies.length - completed,
    timeouts: 0, maxOutstanding: Math.max(...batches.map(b => b.replies.length)), undrained: 0,
    maxRounds: Math.max(...batches.map(b => b.rounds)), updatesPerSec: completed * 1000 / ms,
    fillsPerSec: fills * 1000 / ms};
}

// A zero from execute_transfer only acknowledges admission. Include the
// asynchronous Takt settlement in latency and charge up to its first receipt.
async function payment(ctx, as, sample, cycles, user, key, value, block, label) {
  const before = await cycles();
  let time;
  const execute = async () => {
    const start = now();
    assert.equal(await as(user, 'execute_transfer', key), 0);
    for (let poll = 1; poll <= 30; poll++) {
      const receipt = await as(user, 'transfer_status', key);
      if (receipt.status === 4) {
        time = {ms: now() - start, poll};
        assert.equal(receipt.block, block);
        assert.equal(receipt.attempts, 1);
        assert.equal(receipt.amount, value);
        return;
      }
      assert.equal(receipt.status, 2);
      await ctx.pic.tick();
    }
    assert.fail('payment did not settle');
  };
  if (label) await sample(label, execute);
  else await execute();
  time.cycleDelta = before - await cycles();
  return time;
}

async function fund(ctx, peers, as, sample, cycles) {
  const times = [];
  for (const [i, user] of users.entries()) {
    const asset = i % 2, key = BigInt(i + 1), value = deposit[asset];
    const expires = await nowNs(ctx.pic) + 600_000_000_000n;
    assert.equal(await as(user, 'prepare_pull', asset, value, key, expires), 0);
    const approval = await peers[asset].approve(user, value, key, expires);
    times.push(await payment(ctx, as, sample, cycles, user, key, value, approval + 1n, i === 0 && 'pull'));
  }
  return {...metrics(times), times};
}

async function withdraw(ctx, quote, as, sample, cycles, previousBlocks, fills) {
  const key = 4000n, value = 100_000_000n, debit = value + quote.fee;
  const exchangeBefore = await quote.reserve(), customerBefore = await quote.balance(alice);
  const position = async () => (await as(alice, 'wallet')).assets[0];
  const before = await position();
  const expires = await nowNs(ctx.pic) + 600_000_000_000n;
  assert.equal(await as(alice, 'prepare_withdraw', 0, value, key, expires), 0);
  assert.equal((await position()).locked, debit);
  const block = BigInt(previousBlocks);
  const time = await payment(ctx, as, sample, cycles, alice, key, value, block, 'withdraw');
  await sample('replay', async () => assert.equal(await as(alice, 'execute_transfer', key), 0));
  const balance = await position();
  assert.equal(balance.locked, 0n);
  assert.equal(balance.free, before.free - debit);
  assert.equal(await quote.balance(alice), customerBefore + value);
  assert.equal(await quote.reserve(), exchangeBefore - debit);
  await checkReceipt(quote, block, {from: ctx.canisterId, to: alice, key, amount: value, pull: false});
  assert.equal((await quote.blocks()).length, previousBlocks + 1);
  const audit = await ctx.call(ctx.baseline, 'reserves', 0);
  assert.ok(audit.valid && audit.exact);
  assert.equal(audit.locked, 0n);
  assert.equal(audit.actual, exchangeBefore - debit);
  assert.equal(audit.actual, audit.liabilities);
  assert.equal(audit.fees, BigInt(fills) * 37_500n);
  return time;
}

async function verify(ctx, peers, as, priorBlocks, expectedFills, cancelled) {
  const maker = new Set(), taker = new Set();
  const receipts = [], makerSequence = [], orderIds = new Set();
  let orders = 0, cancellations = 0;
  for (const [index, user] of users.entries()) {
    let book = await as(user, 'book', 1);
    assert.deepEqual(book.asks, []);
    assert.deepEqual(book.bids, []);
    if (sustained) {
      // One key per principal per wave. Check even the orders no longer
      // present in the packed book. The query preserves input order.
      const keys = list(waves, wave => BigInt(100 + wave * 12 + (index % 2 ? 0 : 6) + Math.floor(index / 2)));
      const rows = await as(user, 'order_status', keys);
      assert.equal(rows.length, keys.length);
      const archive = rows.map((row, i) => {
        assert.equal(row.some.asset, 1);
        const o = row.some.order;
        const seller = index % 2 === 1;
        assert.deepEqual([o.key, o.side, o.status, o.amount, o.price, o.filled, o.held, o.fee],
          [keys[i], seller ? 1 : 0, 2, amount, price, amount, 0n, seller ? 12_500n : 25_000n]);
        const first = BigInt(i * 12 + (seller ? 1 : 7));
        assert.ok(o.id >= first && o.id < first + 6n);
        return o;
      });
      const fills = await as(user, 'my_fills', 0n, 200);
      assert.equal(fills.length, waves);
      assert.equal(new Set(fills.map(r => r.fill.key)).size, waves);
      for (let i = 0; i < fills.length; i++) {
        assert.equal(fills[i].asset, 1);
        assert.equal(fills[i].fill.key, keys[i]);
        const first = BigInt(i * 6 + 1);
        assert.ok(fills[i].fill.id >= first && fills[i].fill.id < first + 6n);
      }
      for (const o of book.orders) assert.deepEqual(o, archive.find(row => row.key === o.key));
      for (const f of book.fills) assert.deepEqual(f, fills.find(row => row.fill.id === f.id).fill);
      book = {orders: archive, fills: fills.map(row => row.fill)};
    }
    orders += book.orders.length;
    for (const ticket of book.orders) {
      assert.ok(!orderIds.has(ticket.id), 'global order ID reused');
      orderIds.add(ticket.id);
    }
    cancellations += book.orders.filter(o => o.status === 3).length;
    assert.ok(book.orders.every(o => o.held === 0n && (o.status === 2 || o.status === 3)));
    const wallet = await as(user, 'wallet');
    assert.ok(wallet.assets.every(a => a.locked === 0n && a.held === 0n));
    const seller = index % 2 === 1;
    const count = BigInt(book.fills.length);
    const byKey = new Map(book.orders.map(o => [o.key, o]));
    assert.equal(byKey.size, book.orders.length);
    assert.equal(wallet.assets[0].free, seller ? count * 24_987_500n : deposit[0] - count * 25_025_000n);
    assert.equal(wallet.assets[1].free, seller ? deposit[1] - count * amount : count * amount);
    receipts.push(book.fills.length);
    for (const fill of book.fills) {
      assert.equal(fill.maker, seller);
      assert.equal(fill.amount, amount);
      assert.equal(fill.gross, 25_000_000n);
      assert.equal(fill.price, price);
      assert.equal(fill.fee, seller ? 12_500n : 25_000n);
      const ids = seller ? maker : taker;
      const ticket = byKey.get(fill.key);
      assert.equal(ticket.status, 2);
      if (seller) makerSequence[Number(fill.id - 1n)] = ticket.id;
      assert.ok(!ids.has(fill.id));
      ids.add(fill.id);
    }
  }
  assert.equal(orders, cancelled ? 128 : 12 * waves);
  for (let i = 1n; i <= BigInt(orders); i++) assert.ok(orderIds.has(i));
  assert.equal(cancellations, cancelled);
  assert.equal(maker.size, expectedFills);
  assert.deepEqual(maker, taker);
  assert.equal(makerSequence.length, expectedFills);
  for (let i = 1; i < makerSequence.length; i++) {
    assert.ok(makerSequence[i] > makerSequence[i - 1], 'same price must follow committed FIFO order');
  }
  if (!cancelled) assert.ok(receipts.every(n => n === 12 * waves / seats));
  for (const peer of peers) {
    const audit = await ctx.call(ctx.baseline, 'reserves', peer.asset);
    assert.ok(audit.valid && audit.exact);
    assert.equal(audit.locked, 0n);
    assert.equal(audit.actual, (deposit[peer.asset] ?? 0n) * BigInt(seats / 2));
    assert.equal(audit.actual, audit.liabilities);
    assert.equal(audit.fees, peer.asset === 0 ? BigInt(expectedFills) * 37_500n : 0n);
    assert.equal((await peer.blocks()).length, priorBlocks[peer.asset]);
  }
  return {orders, fills: maker.size, receipts, cancellations, reconciledLedgers: peers.length};
}

// Fill a real 128-resting-order book after 128 earlier IDs have been used.
// The original 96-order latency stream and the 30-maker sweep stay separate.
async function capacity(ctx, peers, as, sample, priorBlocks, winner) {
  const balances = async () => (await as(bo, 'wallet')).assets.map(a => [a.free, a.held, a.locked]);
  const original = await balances();
  for (let i = 0; i < 128; i += 32) {
    const asks = list(32, j => ({
      asset: 1, key: BigInt(5000 + i + j), side: 1, amount, price, deadline_ns: 0n, post_only: true,
    }));
    assert.deepEqual([...await as(bo, 'maker_batch', asks)], Array(32).fill(0));
  }
  assert.equal((await balances())[1][1], amount * 128n);
  const entries = list(6, i => order(1, 3000 + i, i));
  const full = await batch(ctx, entries);
  assert.deepEqual(full.replies.map(r => r.code), Array(6).fill(7));
  assert.equal(await as(winner.sender, 'order', ...winner.args), 0);
  assert.equal((await as(bo, 'maker_state')).through, 256n);
  await sample('full-book', async () => {
    const book = await as(bo, 'book', 1);
    assert.deepEqual(book.orders.map(t => [t.id, t.status, t.held]),
      list(128, i => [129n + BigInt(i), 1, amount]));
  });
  await sample('cancel', async () => assert.equal(await as(bo, 'cancel', 5000n), 0));
  assert.equal(await as(bo, 'order', ...entries[0].args), 0);
  const [closed, replaced, older] = await as(bo, 'order_status', [5000n, 3000n, 900n]);
  assert.deepEqual([closed.some.order.id, closed.some.order.status], [129n, 3]);
  assert.deepEqual([replaced.some.order.id, replaced.some.order.status], [257n, 1]);
  assert.deepEqual([older.some.order.id, older.some.order.status], [97n, 3]);
  assert.deepEqual({...await as(bo, 'cancel_orders', 1, 256n)}, {code: 0, count: 127});
  assert.equal((await balances())[1][1], amount);
  assert.equal(await as(bo, 'cancel', 3000n), 0);
  assert.deepEqual(await balances(), original);
  for (const p of peers) {
    const audit = await ctx.call(ctx.baseline, 'reserves', p.asset);
    assert.ok(audit.valid && audit.exact);
    assert.equal(audit.actual, (deposit[p.asset] ?? 0n) * BigInt(seats / 2));
    assert.equal(audit.liabilities, audit.actual);
    assert.equal(audit.fees, p.asset === 0 ? 78n * 37_500n : 0n);
    assert.equal((await p.blocks()).length, priorBlocks[p.asset]);
  }
  return {full, rollover: {resting: 128, released: 1, resumedId: Number(replaced.some.order.id)}};
}

async function checkSustained(as, expectedFills) {
  const through = (await as(alice, 'maker_state')).through;
  assert.equal(through, BigInt(12 * waves));
  const prior = await as(alice, 'order_status', [106n]);
  const first = order(0, 106, 0);
  assert.equal(await as(alice, 'order', ...first.args), 0);
  assert.equal(await as(alice, 'order', ...order(0, 106, 0, price - 1n).args), 10);
  assert.deepEqual(await as(alice, 'order_status', [106n]), prior);
  assert.equal((await as(alice, 'maker_state')).through, through);
  let after = 0n, pages = 0;
  const end = BigInt(expectedFills);
  while (after < end) {
    const page = after === 0n ? await as(alice, 'market_data', 1, 0n, 0n, 100, 60)
      : await as(alice, 'market_trades', 1, after, end, 100);
    assert.equal(page.code, 0);
    assert.equal(page.high_water, end);
    assert.equal(page.trades.length, Math.min(100, Number(end - after)));
    for (const row of page.trades) {
      after++;
      assert.deepEqual([row.id, row.amount, row.price], [after, amount, price]);
    }
    assert.deepEqual([page.next_after, page.has_more], [after, after < end]);
    pages++;
  }
  return {pages, lastOrderId: Number(through), replayedOrderId: Number(prior[0].some.order.id)};
}

export async function seed(ctx) {
  const target = fileURLToPath(new URL('../target/', import.meta.url));
  mkdirSync(target, {recursive: true});
  const directory = process.env.MDX_OUTPUT ?? mkdtempSync(join(target, 'load-'));
  const {baseline, pic, canisterId} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const traces = {};
  async function sample(name, action) {
    if (profile) traces[name] = await capture(ctx, directory, name, action);
    else await action();
  }
  const peers = await installLedgers(ctx, users.slice(2));
  for (const p of peers) assert.equal(await ctx.call(baseline, 'configure', p.asset, p.canisterId.toUint8Array()), 0);
  const cycles = async () => {
    const n = Number(await pic.getCyclesBalance(canisterId));
    assert.ok(Number.isSafeInteger(n));
    return n;
  };
  const funding = await fund(ctx, peers, as, sample, cycles);
  const priorBlocks = [];
  for (const p of peers) priorBlocks.push((await p.blocks()).length);
  if (profile) await sample('empty-book', () => as(alice, 'book', 1));
  const stream = [];
  const before = await cycles();
  const start = now();
  for (let wave = 0; wave < waves; wave++) {
    for (const side of [1, 0]) {
      const base = 100 + 12 * wave + (side ? 0 : 6);
      const row = list(waveSize, j => order(side, base + j, j));
      for (let offset = 0; offset < waveSize; offset += width) {
        const run = async () => {
          const result = await batch(ctx, row.slice(offset, offset + width));
          assert.ok(result.replies.every(r => r.code === 0), 'unexpected order refusal');
          stream.push(result);
        };
        if ((wave === 0 || wave === waves - 1) && offset === 0) {
          await sample((wave ? 'late' : 'early') + (side ? '-rest' : '-cross'), run);
        } else await run();
      }
    }
  }
  const elapsed = now() - start;
  const cycleDelta = before - await cycles();
  const extra = sustained ? await checkSustained(as, 6 * waves) : null;
  const proof = await verify(ctx, peers, as, priorBlocks, 6 * waves, 0);
  const results = {
    total: summarize(stream, proof.fills, elapsed), firstWave: summarize(stream.slice(0, 12 / width), 6),
    lastWave: summarize(stream.slice(-12 / width), 6), cycleDelta, proof, stream,
  };
  const save = tail => {
    const report = {seats, width, profile, sustained, wasm: baseline.wasmSha256,
      profiler: hash(process.env.POCKET_IC_BIN), node: process.version,
      ledger: hash(new URL('../../ledger-fixtures/.cache/ic-icrc1-ledger.wasm.gz', import.meta.url)),
      funding, results, traces, ...tail};
    writeFileSync(join(directory, 'load.json'), JSON.stringify(report, null, 2), {flag: 'wx'});
    console.log('Verified load report in ' + directory);
  };
  if (sustained) {
    const payout = await withdraw(ctx, peers[0], as, sample, cycles, priorBlocks[0], proof.fills);
    return save({payout, extra});
  }

  // Same owner and key with six different prices. The chosen order remains
  // outside the multi-maker sweep. The winner need not be the first submitter.
  const hot = list(6, i => order(1, 900, 0, price + BigInt(1 + i)));
  let contention, host;
  const conflict = async () => { contention = await batch(ctx, hot); };
  if (profile) host = await systemWindow(ctx, directory, conflict);
  else await conflict();
  assert.deepEqual(contention.replies.map(r => r.code).sort((a, b) => a - b), [0, 10, 10, 10, 10, 10]);
  const winner = hot[contention.replies.findIndex(r => r.code === 0)];
  const asks = list(30, i => order(1, 1000 + i, i));
  for (let i = 0; i < asks.length; i += width) {
    const result = await batch(ctx, asks.slice(i, i + width));
    assert.ok(result.replies.every(r => r.code === 0));
  }
  let sweep;
  await sample('sweep', async () => {
    sweep = await batch(ctx, [order(0, 2000, 0, price, amount * 30n)]);
    assert.equal(sweep.replies[0].code, 0);
  });
  assert.equal(await as(winner.sender, 'order', ...winner.args), 0);
  assert.equal(await as(winner.sender, 'cancel', 900n), 0);
  const final = await verify(ctx, peers, as, priorBlocks, 78, 1);
  const {full, rollover} = await capacity(ctx, peers, as, sample, priorBlocks, winner);
  const payout = await withdraw(ctx, peers[0], as, sample, cycles, priorBlocks[0], final.fills);
  save({payout, contention, sweep, full, rollover, final, host});
}
