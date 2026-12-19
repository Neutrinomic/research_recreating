// P-06 on local ICRC spot. The extra seller is another wallet. No pool or
// season exists on this image, so neither branch of P-06 is covered here.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {Principal} from '@icp-sdk/core/principal';
import {connect, route} from '../exchange/test/desk.mjs';
import {account, alice, bo, cy, checkReceipt} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BTC = 1, LOT = 1_000_000n, PRICE = 100n * 100_000_000n, GROSS = 1_000_000n;
const ids = (first, last) => Array.from({length: last - first + 1}, (_, i) => BigInt(i + first));
const bid = key => ({key, asset: BTC, side: 0, amount: LOT, price: PRICE, post_only: false, deadline_ns: 0n});
const guest = Principal.anonymous();

// pic-js awaitCall ticks per message. Submit the whole burst first and
// inspect every ingress result after exactly one PocketIC round.
async function burst({baseline, pic, canisterId}, batches) {
  const wire = baseline.wire.maker_batch;
  const effective = {CanisterId: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const pending = [];
  for (const keys of batches) {
    const payload = wire.encodeRequest([keys.map(bid)]);
    const ticket = await pic.client.submitCall({canisterId, sender: alice, method: wire.methodName, payload});
    pending.push({effective_principal: effective, message_id: ticket.messageId});
  }
  await pic.tick();
  for (const [i, messageId] of pending.entries()) {
    const result = await pic.client.ingressStatus({messageId});
    assert.ok(result?.body, 'maker batch ' + i + ' did not complete in the first tick');
    const codes = [...wire.decodeResponse(new Uint8Array(result.body))];
    assert.deepEqual(codes, batches[i].map(() => 0));
  }
}

function checkPage(page, high, after, expected, more = false) {
  assert.deepEqual([page.code, page.high_water, page.next_after, page.has_more, page.gap],
    [0, high, expected.at(-1) ?? after, more, false]);
  assert.deepEqual(page.fills.map(row => row.fill.id), expected);
  assert.ok(page.fills.every(row => row.asset === BTC));
  return page.fills.map(row => row.fill);
}

async function archive(call, who, snapshot) {
  const orders = [], fills = [];
  let pages = 0;
  for (;;) {
    assert.ok(++pages <= 4, 'archive cursor did not drain');
    const page = await call(who, 'account_archive', snapshot.revision,
      orders.at(-1)?.id ?? 0n, fills.at(-1)?.id ?? 0n);
    assert.deepEqual([...page.owner], [...who.toUint8Array()]);
    assert.deepEqual([page.code, page.revision], [0, snapshot.revision]);
    for (const [rows, name, seen] of [[page.orders, 'order', orders], [page.fills, 'fill', fills]]) {
      assert.ok(rows.length <= 64);
      for (const row of rows) {
        assert.equal(row.asset, BTC);
        assert.ok(row[name].id > (seen.at(-1)?.id ?? 0n), 'non-increasing ' + name + ' ID');
        seen.push(row[name]);
      }
    }
    if (!page.has_more) break;
    assert.equal(Math.max(page.orders.length, page.fills.length), 64);
  }
  const current = snapshot.markets.find(m => m.asset === BTC);
  return {pages, archivedFills: fills.length, archivedOrders: orders.length,
    orders: orders.concat(current.orders), fills: fills.concat(current.fills)};
}

async function browserHistory(desk, history) {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core');
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-dev-shm-usage', '--disable-background-networking']});
  const origin = 'http://127.0.0.1:4174', errors = [], calls = [];
  const first = history.orders[0], key = String(first.key);
  const slot = 'icrc-desk.' + desk.session + '.Alice.cancellations';
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 940}});
    page.setDefaultTimeout(12_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async r => {
      const request = r.request(), url = new URL(request.url());
      if (url.origin !== origin) return r.abort();
      if (request.postData()) calls.push(request.postDataJSON());
      const reply = await route(desk, origin, {method: request.method(), headers: request.headers(),
        url: request.url(), body: request.postData()});
      if (reply.status !== 200 && url.pathname !== '/favicon.ico') errors.push(url.pathname + ' ' + reply.status);
      await r.fulfill(reply);
    });
    await page.goto(origin + '/#markets/ckBTC-ckUSDC');
    await page.locator('#public').waitFor();
    await page.locator('#tradesHeading').click();
    const printed = async (last, first) => {
      await page.waitForFunction(([last, count]) => {
        const rows = document.querySelectorAll('#trades [data-trade-id]');
        return rows.length === count && rows[0].dataset.tradeId === String(last);
      }, [last, last - first + 1]);
      assert.deepEqual(await page.locator('#trades [data-trade-id]').evaluateAll(rows =>
        rows.map(row => row.dataset.tradeId)), ids(first, last).reverse().map(String));
    };
    await printed(203, 192);
    assert.match(await page.locator('#marketSummary').innerText(), /24h volume 203 ckUSDC/);
    for (const [last, first] of [[203, 104], [103, 4], [3, 1]]) {
      await page.locator('#olderTrades').click();
      await printed(last, first);
    }
    assert.ok(await page.locator('#olderTrades').isHidden());
    await page.getByRole('button', {name: 'Back to latest'}).click();
    await printed(203, 192);
    await page.locator('#tradesHeading').click();
    assert.deepEqual(calls.filter(c => c.type === 'older'), ['104', '4'].map(before =>
      ({type: 'older', market: BTC, before, through: '203'})));
    assert.ok(calls.every(c => ['public', 'tape', 'older'].includes(c.type)));
    // Reopen with a saved cancellation whose order filled before the
    // cancellation was acknowledged. A status check must be read-only.
    await page.evaluate(({slot, key}) => localStorage.setItem(slot, JSON.stringify([
      {type: 'cancel', user: 'Alice', key, token: 1, generation: 'previous-tab'},
    ])), {slot, key});
    await page.locator('#user').selectOption('Alice');
    await page.waitForFunction(() => !document.querySelector('#refresh').disabled &&
      !document.querySelector('#desk').hidden);
    assert.ok((await page.locator('#pending').innerText()).includes(key));
    await page.locator('#check').click();
    await page.waitForFunction(id => document.querySelector('#status').textContent.includes('Order #' + id),
      String(first.id));
    assert.match(await page.locator('#status').innerText(), /Filled/);
    assert.ok(calls.some(c => c.type === 'status' && c.key === key && c.user === 'Alice' && c.market === BTC));
    assert.equal(await page.evaluate(slot => JSON.parse(localStorage.getItem(slot) || '[]').length, slot), 0);

    await page.locator('#accountHistory > summary').click();
    await page.waitForFunction(() => document.querySelector('#historyNotice')?.textContent.includes('Revision '));
    await page.locator('#historyKind').selectOption('fill');
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#historyJSON').click()]);
    const rows = JSON.parse(await readFile(await file.path(), 'utf8'));
    await file.delete();
    const newest = history.fills.slice().reverse();
    assert.deepEqual(rows.map(r => [r.trade_id, r.time_ns, r.key, r.source]),
      newest.map(f => [String(f.id), String(f.at_ns), String(f.key),
        f.id <= BigInt(history.archivedFills) ? 'Archived' : 'Current']));
    assert.ok(rows.every(r => r.type === 'fill' && r.market === 'ckBTC-ckUSDC' &&
      r.amount === '0.01' && r.gross === '1' && r.fee === '0.001'));
    assert.ok(calls.every(c => ['public', 'read', 'depth', 'status', 'tape', 'older', 'history','profile','preferences'].includes(c.type)));
    assert.deepEqual(errors, []);
    return rows.length;
  } finally {
    await browser.close();
  }
}

export async function seed(ctx) {
  const {baseline, pic, canisterId} = ctx;
  const call = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const desk = await connect(ctx), [usd, btc] = desk.peers;
  const cash = 250n * usd.unit;
  const gift = await btc.as(bo).icrc1_transfer({from_subaccount: [], to: account(cy),
    amount: LOT + btc.fee, fee: [btc.fee], memo: [], created_at_time: []});
  assert.ok('Ok' in gift);
  for (const [who, ledger, amount] of [[alice, usd, cash], [bo, btc, 202n * LOT], [cy, btc, LOT]]) {
    const key = 501n, block = await ledger.push(who, amount, key);
    assert.equal(await call(who, 'claim_push', ledger.asset, amount, key, block), 0);
    await checkReceipt(ledger, block, {from: who, to: canisterId, amount, key, pull: false});
  }
  const blocks = () => Promise.all([usd.blocks(), btc.blocks()]);
  const before = await blocks();
  const order = async (who, key, side, lots) =>
    assert.equal(await call(who, 'order', BTC, key, side, lots * LOT, PRICE, 0, 0n), 0);
  const page = (who, after = 0n, through = 0n, limit = 200) =>
    call(who, 'my_fill_page', after, through, limit);
  const tape = (after = 0n, through = 0n) => call(guest, 'market_data', BTC, after, through, 100, 60);
  const snapshot = who => call(who, 'account_snapshot');
  const statuses = (who, keys) => call(who, 'order_status', keys);
  const append = async (who, makerKey, buyerKey) => {
    await pic.advanceTime(125_000);
    await pic.tick();
    await order(who, makerKey, 1, 1n);
    await order(alice, buyerKey, 0, 1n);
  };
  await order(bo, 701n, 1, 201n);
  const batches = Array.from({length: 7}, (_, i) => ids(1001 + 32 * i, Math.min(1201, 1032 + 32 * i)));
  await burst(ctx, batches);
  const [[maker], [rest]] = await Promise.all([statuses(bo, [701n]), statuses(alice, [701n])]);
  assert.equal(rest, null);
  const ask = maker.some.order;
  assert.deepEqual([ask.id, ask.status, ask.filled, ask.held, ask.gross, ask.fee],
    [1n, 2, 201n * LOT, 0n, 201n * GROSS, 201n * 500n]);

  await append(cy, 801n, 1202n);
  const old = await snapshot(alice), first = await page(alice), start = await tape();
  const prefix = checkPage(first, 202n, 0n, ids(1, 200), true);
  assert.deepEqual([start.code, start.high_water, start.next_after, start.has_more, start.volume_24h],
    [0, 202n, 100n, true, 202n * GROSS]);
  await append(bo, 702n, 1203n);
  const second = await page(alice, first.next_after, first.high_water);
  const suffix = checkPage(second, 202n, 200n, [201n, 202n]);
  const delta = checkPage(await page(alice, first.high_water), 203n, 202n, [203n]);
  const fills = [...prefix, ...suffix, ...delta];
  assert.equal(new Set(fills.slice(0, 201).map(f => f.at_ns)).size, 1, '201 trades must share one timestamp');
  assert.ok(fills[200].at_ns < fills[201].at_ns && fills[201].at_ns < fills[202].at_ns);
  const keys = fills.map(f => f.key);
  assert.deepEqual(keys.slice(-2), [1202n, 1203n]);
  // Cross-message execution order is unspecified. Within each ingress
  // batch the accepted trades must form one contiguous ordered group.
  for (const group of batches) {
    const index = keys.indexOf(group[0]);
    assert.ok(index >= 0);
    assert.deepEqual(keys.slice(index, index + group.length), group);
  }
  for (const f of fills) assert.deepEqual([f.maker, f.side, f.amount, f.price, f.gross, f.fee],
    [false, 0, LOT, PRICE, GROSS, 1_000n]);
  assert.deepEqual(await call(alice, 'my_fills', 0n, 200), first.fills);
  checkPage(await page(alice, 203n), 203n, 203n, []);
  checkPage(await page(guest), 203n, 0n, []);
  checkPage(await page(cy, 201n, 201n), 201n, 201n, []);
  const only = checkPage(await page(cy, 201n), 203n, 201n, [202n]);
  assert.deepEqual([only[0].maker, only[0].key], [true, 801n]);
  const sales = [...checkPage(await page(bo), 203n, 0n, ids(1, 200), true),
    ...checkPage(await page(bo, 200n), 203n, 200n, [201n, 203n])];
  for (const f of sales) assert.deepEqual([f.key, f.maker, f.side, f.fee, f.at_ns],
    [f.id === 203n ? 702n : 701n, true, 1, 500n, fills[Number(f.id - 1n)].at_ns]);
  for (const [after, through, limit, code] of [[204n, 0n, 1, 2], [0n, 204n, 1, 2],
    [203n, 202n, 1, 2], [0n, 0n, 0, 5], [0n, 0n, 201, 5]]) {
    const invalid = await page(alice, after, through, limit);
    assert.deepEqual([invalid.code, invalid.has_more, invalid.fills], [code, false, []]);
  }

  const middle = await tape(start.next_after, start.high_water);
  const end = await tape(middle.next_after, start.high_water);
  for (const [part, last, more] of [[middle, 200n, true], [end, 202n, false]]) {
    assert.deepEqual([part.code, part.high_water, part.next_after, part.has_more, part.volume_24h],
      [0, 202n, last, more, 202n * GROSS]);
  }
  const recent = await tape(start.high_water);
  assert.deepEqual([recent.code, recent.high_water, recent.next_after, recent.has_more, recent.volume_24h],
    [0, 203n, 203n, false, 203n * GROSS]);
  assert.deepEqual(recent.candles.map(c => c.volume), [201n * LOT, LOT, LOT]);
  const prints = fills.map(({id, at_ns, amount, price}) => ({id, at_ns, amount, price}));
  assert.deepEqual([start, middle, end, recent].flatMap(p => p.trades.map(t => ({...t}))), prints);

  const now = await snapshot(alice);
  assert.ok(now.revision > old.revision);
  for (const [who, revision, orderId, fillId, code] of [
    [alice, old.revision, 0n, 0n, 10], [bo, now.revision, 2n, 0n, 2],
    [cy, now.revision, 0n, 1n, 2], [alice, now.revision, 206n, 0n, 2],
    [alice, now.revision, 0n, 203n, 2], [guest, now.revision, 0n, 0n, 2],
  ]) {
    const denied = await call(who, 'account_archive', revision, orderId, fillId);
    assert.deepEqual([denied.code, denied.orders, denied.fills, denied.has_more], [code, [], [], false]);
  }
  const history = await archive(call, alice, now);
  assert.ok(history.pages >= 2 && history.archivedOrders > 64 && history.archivedFills > 64);
  assert.deepEqual(history.fills, fills);
  assert.deepEqual(history.orders.map(t => t.id), [...ids(2, 202), 204n, 206n]);
  assert.deepEqual(history.orders.map(t => t.key), keys);
  for (let i = 0; i < keys.length; i += 100) {
    const rows = await statuses(alice, keys.slice(i, i + 100));
    assert.deepEqual(rows.map(r => r.some.order), history.orders.slice(i, i + 100));
  }
  const seller = await archive(call, bo, await snapshot(bo));
  assert.deepEqual(seller.fills, sales);
  assert.deepEqual(seller.orders.map(t => t.id), [1n, 205n]);
  assert.deepEqual(seller.orders[0], ask);
  assert.deepEqual(await statuses(cy, [keys[0], keys.at(-1)]), [null, null]);
  // The large ask stayed in the book while its first fills moved out.
  // Its receipt must include both pieces and omit the later separate sale.
  const resolved = await desk.run({type: 'status', user: 'Bo', key: '701', market: BTC});
  assert.deepEqual(resolved.order, ask);
  assert.deepEqual(resolved.fills, sales.slice(0, 201));
  const replay = bid(keys[0]);
  assert.deepEqual([...await call(alice, 'maker_batch', [replay, {...replay, amount: 2n * LOT}])], [0, 10]);
  assert.equal(await call(alice, 'cancel', keys[0]), 13);
  assert.equal((await snapshot(alice)).revision, now.revision);

  const downloaded = await browserHistory(desk, history);
  const quoteFees = 203n * 1_500n;
  for (const [owner, quote, base] of [[alice, cash - 203n * (GROSS + 1_000n), 203n * LOT],
    [bo, 202n * (GROSS - 500n), 0n], [cy, GROSS - 500n, 0n]]) {
    const wallet = await call(owner, 'wallet');
    assert.deepEqual(wallet.assets.map(a => [a.free, a.held, a.locked]),
      [quote, base, 0n, 0n, 0n].map(n => [n, 0n, 0n]));
  }
  for (const [ledger, total, fees] of [[usd, cash, quoteFees], [btc, 203n * LOT, 0n]]) {
    const audit = await ctx.call(baseline, 'reserve_status', ledger.asset);
    assert.deepEqual([audit.valid, audit.exact, audit.actual, audit.liabilities, audit.fees, audit.revision],
      [true, true, total, total, fees, now.revision]);
  }
  assert.deepEqual(await blocks(), before);
  console.log(JSON.stringify({sameTimestamp: 201, batches: batches.length, pinned: Number(first.high_water),
    appended: delta.length, archivePages: history.pages, archivedOrders: history.archivedOrders,
    archivedFills: history.archivedFills, downloaded, quoteFees: String(quoteFees),
    pools: 'unimplemented', seasons: 'unimplemented'}));
}
