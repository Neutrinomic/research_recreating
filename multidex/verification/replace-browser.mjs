// R-10. Drop each reply after commit but before the gateway records it.
// A cancelled parent cannot tell the desk whether its successor exists.
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174';
const principal = alice.toText(), price = 1_000_000_000n;
const cash = 15_000_000n, other = 9_501_000n, locked = 501_000n;

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const exchange = canisterId.toText();
  assert.equal(new Set([principal, bo.toText(), sender.toText(), exchange]).size, 4);
  const a = (...args) => ctx.callAs(alice, baseline, ...args);
  const b = (...args) => ctx.callAs(bo, baseline, ...args);
  const writes = [], reads = [], requests = [], errors = [], recovered = [];
  const posted = type => requests.filter(e => e.item.type === type);
  let lost = 0, invalidate = false, invalidReads = 0, browserRestarts = 0;
  const hooks = {};
  const desk = await connect({...ctx, async callAs(who, image, method, ...args) {
    const result = await ctx.callAs(who, image, method, ...args);
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push({who: who.toText(), method, args, result: {...result}});
    if (method === 'replace_order') {
      ++lost;
      throw Error('R-10 simulated reply loss after replacement');
    }
    if (method === 'replacement_receipt') reads.push({who: who.toText(), args, result});
    return result;
  }}, hooks);
  assert.equal(desk.replacementReceipt, true);
  const [usd, btc] = desk.peers;
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  for (const [from, gross] of [[alice, cash], [bo, other]]) {
    const key = 801n, block = await usd.push(from, gross, key);
    await checkReceipt(usd, block, {from, to: canisterId, key, amount: gross});
    assert.equal(await ctx.callAs(from, baseline, 'claim_push', 0, gross, key, block), 0);
  }
  async function bid(call, key, limit) {
    assert.equal(await call('order', 1, key, 0, btc.unit, limit, 0, 0n), 0);
  }
  await bid(a, 802n, 400_000_000n);
  await bid(a, 803n, 400_000_000n);
  // Bo uses the same numeric parent key and has an outstanding withdrawal.
  await bid(b, 802n, 300_000_000n);
  const boOrder = (await b('order_status', [802n]))[0].some.order;
  assert.equal(await b('prepare_withdraw', 0, locked - usd.fee, 804n, await nowNs(pic) + 600_000_000_000n), 0);
  const lock = await b('transfer_status', 804n);
  assert.deepEqual([lock.status, lock.amount + lock.fee], [1, locked]);
  const blocks = await histories(), start = (await ctx.call(baseline, 'reserve_status', 0)).revision;
  assert.equal(blocks.length, 5);

  async function audit(revision, held, live) {
    const total = cash + other;
    const reserve = await ctx.call(baseline, 'reserve_status', 0);
    assert.deepEqual([reserve.valid, reserve.exact, reserve.revision, reserve.actual, reserve.liabilities,
      reserve.floor, reserve.locked, reserve.fees, reserve.unresolved],
      [true, true, revision, total, total, total, locked, 0n, 0]);
    assert.equal(await usd.reserve(), total);
    async function wallet(call, quote) {
      const snap = await call('account_snapshot');
      assert.equal(snap.revision, revision);
      assert.deepEqual(snap.wallet.wallet.assets.map(r => [r.free, r.held, r.locked]),
        [quote, ...desk.peers.slice(1).map(() => [0n, 0n, 0n])]);
      assert.ok(snap.markets.every(m => !m.fills.length));
      return snap;
    }
    const mine = await wallet(a, [cash - held, held, 0n]);
    assert.deepEqual(mine.markets[0].orders.filter(o => o.status === 1).map(o => o.key), live);
    const theirs = await wallet(b, [5_997_000n, 3_003_000n, locked]);
    assert.deepEqual(theirs.markets[0].orders, [boOrder]);
    assert.deepEqual(await b('transfer_status', 804n), lock);
    assert.deepEqual(await histories(), blocks);
    return mine.wallet.wallet.assets[0];
  }
  await audit(start, 8_008_000n, [802n, 803n]);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const slot = 'icrc-desk.replace.' + exchange + '.' + principal;
  let browser, page;
  const el = id => page.locator('#' + id);
  const click = id => el(id).click(), text = id => el(id).innerText();
  const marker = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), slot);
  const ready = () => page.waitForFunction(() =>
    !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
  const action = async id => { await click(id); await ready(); };
  const terms = () => page.locator('#terms dt').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.textContent, el.nextElementSibling.textContent])));
  async function open(storageState) {
    browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
      args: ['--disable-dev-shm-usage', '--disable-background-networking']});
    page = await browser.newPage({storageState, viewport: {width: 320, height: 640}});
    page.setDefaultTimeout(15_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(start => {
      const random = crypto.getRandomValues.bind(crypto);
      let next = BigInt(start);
      crypto.getRandomValues = b => b instanceof BigUint64Array && b.length === 1 ? b.fill(next++) : random(b);
    }, storageState ? '9007199254741993' : '9007199254740993');
    await page.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url());
      if (url.origin !== origin) return r.abort();
      const item = req.postDataJSON();
      const reply = await route(desk, origin, {url: req.url(), method: req.method(),
        headers: req.headers(), body: req.postData()});
      if (reply.status !== (item?.type === 'replace' ? 503 : 200) && url.pathname !== '/favicon.ico')
        errors.push([url.pathname, item?.type, reply.status]);
      if (item) {
        const data = JSON.parse(reply.body);
        if (invalidate && item.type === 'replacementStatus' && data.receipt?.cancelled) {
          // Deliver the right new key paired with the wrong parent.
          data.receipt.old_key = '803';
          reply.body = JSON.stringify(data);
          invalidate = false;
          ++invalidReads;
        }
        requests.push({item, data});
      }
      await r.fulfill(reply);
    });
    await page.goto(origin + '/#markets/ckBTC-ckUSDC');
    await page.waitForFunction(() => !document.querySelector('#public').hidden && !document.querySelector('#user').value);
    await select('Alice');
    if (storageState) ++browserRestarts;
  }
  async function select(name) {
    await el('user').selectOption(name);
    await ready();
  }
  async function pending(original) {
    const saved = await marker();
    assert.deepEqual(saved?.item, original);
    assert.deepEqual(await page.evaluate(k => JSON.parse(localStorage.getItem(k)), saved.slot), original);
    assert.ok(await el('recovery').isVisible());
    assert.ok((await text('pending')).includes(original.key));
    for (const id of ['reviewReplace', 'reviewTransfer', 'reviewOrder', 'reviewSwap', 'arm', 'reviewBulk'])
      assert.ok(await el(id).isDisabled(), id);
  }
  async function replace(parent, id, code, revision) {
    const count = writes.length;
    if (!await el('maker').evaluate(n => n.open)) await page.locator('#maker summary').click();
    await el('original').selectOption(String(parent));
    await el('newQuantity').fill('1');
    await el('newPrice').fill('10');
    await click('reviewReplace');
    await el('review').waitFor({state: 'visible'});
    assert.match(await text('explain'), /final even if placement fails/);
    const t = await terms();
    assert.deepEqual([t.Market, t['Old request key'], t['Currently held'], t['New limit buy'], t['New price'],
      t['Funds required'], t['New expiry'], t['Account · Alice'], t.Exchange, await text('confirm')],
      ['ckBTC / ckUSDC', String(parent), '4.004 ckUSDC', '1 ckBTC', '10 ckUSDC', '10.01 ckUSDC',
        'Until cancelled', principal, exchange, 'Cancel and replace']);
    const key = BigInt(t['Request key']);
    assert.ok(key > BigInt(Number.MAX_SAFE_INTEGER));
    if (code) {
      // A competing instruction from a different Alice session wins after
      // review. Even releasing the old hold cannot fund the successor.
      await bid(a, 805n, 300_000_000n);
      await audit(start + 1n, 11_011_000n, [802n, 803n, 805n]);
    }
    assert.equal(writes.length, count);
    await page.waitForFunction(() => document.activeElement?.id === 'back');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'confirm');
    await page.keyboard.press('Enter');
    await el('review').waitFor({state: 'hidden'});
    await ready();
    const result = {code, cancelled: true, placed: !code};
    assert.deepEqual(writes.slice(count), [{who: principal, method: 'replace_order',
      args: [parent, key, btc.unit, price, 0n], result}]);
    const original = posted('replace')[count].item;
    assert.deepEqual([original.key, original.user, original.oldKey, original.oldId, original.token, original.side,
      original.amount, original.price, original.deadline, original.principal, original.exchange],
      [String(key), 'Alice', String(parent), String(id), 1, 0, String(btc.unit), String(price), '0', principal, exchange]);
    await pending(original);
    const receipt = await a('replacement_receipt', key);
    assert.ok(receipt.when_ns > 0n);
    assert.deepEqual({...receipt}, {...result, key, rule: 1, old_key: parent, asset: 1, side: 0,
      amount: btc.unit, price, deadline_ns: 0n, revision, when_ns: receipt.when_ns});
    const hidden = await b('replacement_receipt', key);
    assert.deepEqual([hidden.cancelled, hidden.placed, hidden.old_key, hidden.amount, hidden.revision],
      [false, false, 0n, 0n, 0n]);
    const [old, successor] = await a('order_status', [parent, key]);
    assert.deepEqual([old.some.order.id, old.some.order.status, old.some.order.held], [id, 3, 0n]);
    if (code) assert.equal(successor, null);
    else {
      const next = successor.some.order;
      assert.deepEqual([next.key, next.id, next.status, next.price, next.held, next.created_ns],
        [key, 5n, 1, price, 10_010_000n, receipt.when_ns]);
    }
    return {original, receipt};
  }
  async function check({original, receipt}, bad = false) {
    const count = reads.length, before = writes.length;
    const saved = await marker();
    invalidate = bad;
    await action('check');
    assert.equal(writes.length, before);
    assert.deepEqual(reads.slice(count), [{who: principal, args: [receipt.key], result: receipt}]);
    const {item, data} = posted('replacementStatus').at(-1);
    assert.deepEqual(item, {...original, type: 'replacementStatus'});
    if (bad) {
      assert.equal(invalidReads, 1);
      assert.match(await text('status'), /receipt unavailable or inconsistent/i);
      await pending(original);
      return;
    }
    assert.deepEqual(data.receipt, JSON.parse(JSON.stringify(receipt, (_, v) => typeof v === 'bigint' ? String(v) : v)));
    assert.match(await text('status'), receipt.placed ? /Original cancelled.*Resting/ :
      /Original cancelled.*Replacement failed.*Insufficient/);
    assert.equal(await text('available'), receipt.placed ? '4.99 ckUSDC' : '10.996 ckUSDC');
    assert.equal(await marker(), null);
    assert.equal(await page.evaluate(k => localStorage.getItem(k), saved.slot), null);
    assert.ok(await el('recovery').isHidden());
    recovered.push(receipt);
  }
  try {
    await open();
    const first = await replace(802n, 1n, 6, start + 2n);
    await audit(start + 2n, 7_007_000n, [803n, 805n]);
    // Free enough for the refused order to succeed if sent again. Restart
    // Chromium, rotate the session and discard the gateway's volatile entry.
    assert.equal(await a('cancel', 805n), 0);
    const state = await page.context().storageState();
    await browser.close();
    assert.equal(hooks.forgetReplacement('Alice', first.original.key), true);
    desk.session = randomUUID();
    await open(state);
    await pending(first.original);
    await select('Bo');
    assert.ok(await el('recovery').isVisible());
    assert.match(await text('pending'), /\b804\b/);
    assert.ok(!(await text('pending')).includes(first.original.key));
    await select('Alice');
    await action('refresh');
    await pending(first.original);
    assert.deepEqual([reads.length, writes.length], [0, 1]);
    await check(first, true);
    await audit(start + 3n, 4_004_000n, [803n]);
    await check(first);
    await audit(start + 3n, 4_004_000n, [803n]);
    const second = await replace(803n, 2n, 0, start + 4n);
    assert.notEqual(first.original.key, second.original.key);
    await check(second);
    const final = await audit(start + 4n, 10_010_000n, [second.receipt.key]);
    for (const r of recovered) assert.deepEqual(await a('replacement_receipt', r.key), r);
    assert.deepEqual([writes.length, posted('replace').length, posted('replacementStatus').length,
      reads.length, recovered.length], [2, 2, 3, 3, 2]);
    assert.deepEqual(errors, []);
    const summary = {journey: 'R-10', browserRestarts, replacements: writes.length, lostReplies: lost,
      refused: first.receipt.code, invalidReads, recovered: recovered.length, placed: recovered.filter(r => r.placed).length,
      finalFree: String(final.free), finalHeld: String(final.held), otherLocked: String(lock.amount + lock.fee),
      unchangedLedgers: blocks.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser?.close();
  }
}
