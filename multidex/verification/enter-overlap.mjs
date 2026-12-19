// J-08 on the continuous book. Delay actual PocketIC replies in the browser,
// leaving the exchange free to process other customers' orders.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const P = 100_000_000n, price = 1_025_000_000n;

export async function seed(ctx) {
  const {baseline, canisterId} = ctx;
  const as = (who, ...args) => ctx.callAs(who, baseline, ...args);
  const ingress = [], requests = [], errors = [];
  // Count both sides of the wallet bridge. Its duplicate filter must not
  // hide a duplicate browser POST, even if the actor would consume one key.
  const desk = await connect({...ctx, callAs(who, image, method, ...args) {
    if (method === 'order') ingress.push([who.toText(), ...args]);
    return ctx.callAs(who, image, method, ...args);
  }});
  const [usd, , , , sol] = desk.peers;
  for (const [from, p, amount] of [[alice, usd, 100n * usd.unit], [bo, sol, 2n * sol.unit]]) {
    const key = 901n, block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    assert.equal(await as(from, 'claim_push', p.asset, amount, key, block), 0);
  }
  const ledgers = () => Promise.all([usd.blocks(), sol.blocks()]);
  const before = await ledgers();
  const ask = async (key, n, limit) =>
    assert.equal(await as(bo, 'order', sol.asset, key, 1, n, limit, 0, 0n), 0);
  const account = async () => {
    const {revision, markets, wallet} = await as(alice, 'account_snapshot');
    const {orders, fills} = markets.find(m => m.asset === sol.asset);
    const {free, held, locked} = wallet.wallet.assets[usd.asset];
    return {revision, orders, fills, free, held, locked};
  };
  await ask(1n, sol.unit, 102n * P);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-dev-shm-usage', '--disable-background-networking']});
  const page = await browser.newPage({viewport: {width: 1280, height: 940}});
  const origin = 'http://127.0.0.1:4174';
  page.setDefaultTimeout(12000);
  const field = id => page.locator('#' + id);
  const press = key => page.keyboard.press(key);
  const ready = () => page.waitForFunction(() =>
    !document.querySelector('#desk').hidden && !document.querySelector('#refresh').disabled);
  const focus = id => page.waitForFunction(id => document.activeElement.id === id, id);
  const levels = () => page.locator('#asks .levelPrice').allTextContents();
  const pending = () => page.evaluate(session =>
    JSON.parse(localStorage.getItem('icrc-desk.' + session + '.Alice')), desk.session);
  let gate;
  function delay(type) {
    const reply = Promise.withResolvers(), release = Promise.withResolvers();
    const timeout = setTimeout(() => reply.reject(Error('No ' + type + ' reply')), 12000);
    gate = {type, reply, release, timeout};
    return {captured: reply.promise, deliver: release.resolve};
  }
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url());
    if (url.origin !== origin) return r.abort();
    const item = req.postDataJSON();
    if (item?.type === 'order') requests.push(item);
    const held = item && gate?.type === item.type ? gate : null;
    if (held) held.type = null;
    const response = await route(desk, origin, {url: req.url(), method: req.method(),
      headers: req.headers(), body: req.postData()});
    if (response.status !== 200 && url.pathname !== '/favicon.ico') errors.push(url.pathname + ' ' + response.status);
    if (held) {
      clearTimeout(held.timeout);
      held.reply.resolve(JSON.parse(response.body));
      await held.release.promise;
    }
    return r.fulfill(response);
  });
  try {
    await page.goto(origin + '/#markets/ckSOL-ckUSDC');
    await field('user').selectOption('Alice');
    await ready();
    const initial = await levels();
    assert.deepEqual(initial, ['102']);
    await field('buy').click();
    await field('quantity').fill('2');
    await field('price').fill('10.20');
    await ask(2n, sol.unit / 2n, 101n * P);
    const start = await account();
    assert.equal(start.orders.length, 0);
    // Trigger a real depth refresh without a pointer event moving focus
    // away from the editor. Correct the last digit during the read.
    const refresh = delay('read');
    await field('refresh').evaluate(b => b.click());
    const snapshot = await refresh.captured;
    assert.deepEqual(snapshot.book.asks.map(r => r.price), ['10100000000', '10200000000']);
    await focus('price');
    await press('End');
    await press('Backspace');
    await page.keyboard.type('5');
    await field('price').evaluate(i => i.setSelectionRange(3, 5));
    const draft = () => page.evaluate(() => {
      const i = document.querySelector('#price');
      return [document.activeElement.id, i.value, document.querySelector('#quantity').value,
        i.selectionStart, i.selectionEnd];
    });
    const editing = await draft();
    assert.deepEqual(editing, ['price', '10.25', '2', 3, 5]);
    refresh.deliver();
    await ready();
    const refreshed = await levels();
    assert.deepEqual(refreshed, ['102', '101']);
    assert.deepEqual(await draft(), editing);

    // Enter on a field starts review. A second Enter activates Go back.
    await press('Enter');
    await focus('back');
    // The old consent is unusable as soon as the dialog closes, even
    // before the asynchronous close event has been delivered.
    await field('back').evaluate(back => back.addEventListener('click', () => {
      if (!document.querySelector('#review').open) document.querySelector('#confirm').click();
    }, {once: true}));
    await press('Enter');
    await field('review').waitFor({state: 'hidden'});
    assert.deepEqual([requests.length, ingress.length, await pending()], [0, 0, null]);
    assert.deepEqual(await account(), start);
    const review = async () => {
      await press('Enter');
      await focus('back');
      const key = await page.locator('#terms dd').last().textContent();
      assert.match(key, /^[1-9][0-9]*$/);
      assert.match(await field('terms').innerText(), /10[.]25 ckUSDC/);
      await press('Tab');
      await focus('confirm');
      return key;
    };
    const expected = (key, n) => ({type: 'order', user: 'Alice', key, token: sol.asset,
      amount: String(n), price: String(price), side: 0, kind: 0, deadline: '0'});
    const wire = (key, n) => [alice.toText(), sol.asset, BigInt(key), 0, n, price, 0, 0n];
    const first = await review();
    // Deliver the previous dialog’s queued close event after the new
    // review opens. A late event must leave this approval intact.
    await field('review').evaluate(dialog => {
      if (!dialog.open) throw Error('Second review was not opened');
      dialog.dispatchEvent(new Event('close'));
    });
    const response = delay('order');
    await press('Enter');
    await press('Enter');
    assert.equal((await response.captured).code, 0);
    const one = expected(first, 2n * sol.unit);
    assert.deepEqual(requests, [one]);
    assert.deepEqual(ingress, [wire(first, 2n * sol.unit)]);
    assert.deepEqual(await pending(), one);
    assert.ok(await field('reviewOrder').isDisabled());
    const committed = await account();
    assert.deepEqual([committed.revision, committed.held, committed.free, committed.orders.length],
      [start.revision + 1n, 20_520_500n, 79_479_500n, 1]);
    response.deliver();
    await ready();
    assert.equal(await pending(), null);
    assert.match(await field('status').innerText(), /Resting/);
    assert.ok(await field('reviewOrder').isEnabled());
    assert.deepEqual(await account(), committed);

    // The first order is still outstanding. A second approval at the same
    // price gets a different key and reservation, behind it in the queue.
    await field('quantity').fill('1');
    const second = await review();
    assert.notEqual(first, second);
    await press('Enter');
    await ready();
    assert.deepEqual(requests, [one, expected(second, sol.unit)]);
    assert.deepEqual(ingress, [wire(first, 2n * sol.unit), wire(second, sol.unit)]);
    assert.equal(await pending(), null);
    const both = await account();
    assert.deepEqual([both.revision, both.free, both.held, both.locked, both.fills],
      [start.revision + 2n, 69_219_250n, 30_780_750n, 0n, []]);
    assert.deepEqual(both.orders[0], committed.orders[0]);
    assert.deepEqual(both.orders.map(o => [o.key, o.status, o.price, o.remaining, o.held]), [
      [BigInt(first), 1, price, 2n * sol.unit, 20_520_500n],
      [BigInt(second), 1, price, sol.unit, 10_260_250n],
    ]);
    for (const key of [first, second]) {
      const row = page.locator('#rows .datarow').filter({hasText: 'Key ' + key});
      assert.match(await row.innerText(), /Resting/);
    }
    await ask(3n, sol.unit / 2n, price);
    await field('refresh').click();
    await ready();
    const final = await account();
    assert.deepEqual(final.fills.map(f => [f.key, f.maker, f.amount, f.price, f.gross, f.fee]),
      [[BigInt(first), true, sol.unit / 2n, price, 5_125_000n, 2_562n]]);
    assert.deepEqual(final.orders[1], both.orders[1]);
    assert.deepEqual([final.orders[0].remaining, final.free, final.held, final.locked],
      [1_500_000_000n, 69_221_813n, 25_650_625n, 0n]);
    assert.deepEqual([requests.length, ingress.length], [2, 2]);
    assert.deepEqual(await ledgers(), before);
    assert.deepEqual(errors, []);
    const result = {journey: 'J-08', depthLevels: [initial.length, refreshed.length],
      selection: editing.slice(3), unconfirmedSends: 0, firstConfirmSends: 1,
      distinctKeys: new Set(requests.map(r => r.key)).size, liveOrders: both.orders.length,
      held: String(both.held), fifoFill: String(final.fills[0].amount), unchangedLedgers: before.length};
    console.log(JSON.stringify(result));
    return result;
  } finally {
    clearTimeout(gate?.timeout);
    gate?.release.resolve();
    await browser.close();
  }
}
