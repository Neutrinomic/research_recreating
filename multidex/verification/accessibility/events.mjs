// J-10. Keyboard trade, live notifications and a quiet scheduled warning expiry.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, identity, checkReceipt} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174';
const reader = process.env.MDX_READER_DIR;
const scale = 100_000_000n;
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core');

async function events() {
  const raw = await readFile(reader + '/events.jsonl', 'utf8');
  const lines = raw.split('\n');
  // Wait for the next read if the last line is still being written.
  lines.pop();
  return lines.map(line => JSON.parse(line));
}

async function observe(id, text) {
  for (let i = 0; i < 80; i++) {
    const rows = await events();
    if (rows.some(e => e.id === id && e.text === text)) return rows;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail('Missing AT-SPI notification for ' + id + ' ' + text);
}

export async function seed(ctx) {
  assert.ok(reader && process.env.DBUS_SESSION_BUS_ADDRESS);
  const desk = await connect(ctx);
  const call = (who, ...cmd) => ctx.callAs(who, ctx.baseline, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0);
  const amount = 10_000_000n, key = 501n;
  const [usd] = desk.peers;
  const block = await usd.push(alice, amount, key);
  await checkReceipt(usd, block, {from: alice, to: ctx.canisterId, amount, key, pull: false});
  await ok(alice, 'claim_push', 0, amount, key, block);
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  const original = await histories();
  const publishers = Array.from({length: 9}, (_, i) => identity(20 + i));
  assert.equal(await ctx.call(ctx.baseline, 'configure_prices', 1n, publishers.map(p => p.toUint8Array())), 0);
  await ok(publishers[8], 'report_anchor', 1, 1n, 1n, 90n * scale, 8, 0n);
  assert.equal(await ctx.call(ctx.baseline, 'begin_prices', 1, 1n, 1n), 0);
  for (const [slot, value] of [[6,0], [0,98], [1,100], [2,100], [4,100], [5,100], [7,100], [3,98]]) {
    await ok(publishers[slot], 'report_price', 1, 1n, 1n, slot, BigInt(value) * scale);
  }

  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
    env: {...process.env, HOME: reader + '/home'},
    args: ['--disable-dev-shm-usage', '--disable-background-networking', '--force-renderer-accessibility=complete']});
  try {
    const page = await browser.newPage({viewport: {width: 320, height: 568}});
    const press = key => page.keyboard.press(key);
    const el = id => page.locator('#' + id);
    const ready = () => page.waitForFunction(() =>
      !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
    const focus = async control => {
      for (let step = 0; step < 150; step++) {
        if (await control.evaluate(b => b === document.activeElement)) return;
        await press('Tab');
      }
      assert.fail('Missing keyboard path to ' + control);
    };
    const activate = async id => { await focus(el(id)); await press('Enter'); };
    const confirm = async () => {
      await page.waitForFunction(() => document.activeElement.id === 'back');
      await activate('confirm');
      await ready();
    };
    const errors = [], commands = [];
    page.setDefaultTimeout(12_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async r => {
      const req = r.request();
      if (new URL(req.url()).origin !== origin) return r.abort();
      const item = req.postDataJSON();
      if (item) commands.push(item.type);
      await r.fulfill(await route(desk, origin, {url: req.url(), method: req.method(),
        headers: req.headers(), body: req.postData()}));
    });
    await page.clock.install();
    await page.goto(origin + '/#markets/ckBTC-ckUSDC');
    await el('public').waitFor();
    await el('user').selectOption('Alice');
    await ready();
    await el('priceRead').click();
    await el('priceWarning').waitFor();
    assert.match(await el('priceWarning').innerText(), /1112 bps/);
    // The requested snapshot gets its own announcement. Wait for it at
    // the reader before starting the timer-only observation window.
    const snapshot = await el('priceNotice').innerText();
    assert.match(snapshot, /^ckBTC snapshot · /);
    await observe('priceNotice', snapshot);
    const marker = async text => {
      await page.evaluate(() => {
        let signal = document.querySelector('#probe');
        if (!signal) {
          signal = document.createElement('span');
          signal.id = 'probe';
          signal.setAttribute('role', 'status');
          signal.style.position = 'absolute';
          document.body.append(signal);
        }
      });
      await page.waitForTimeout(200);
      await page.evaluate(value => { document.querySelector('#probe').textContent = value; }, text);
      return observe('probe', text);
    };
    const initial = await marker('Begin warning check');
    const before = commands.length;
    await page.clock.fastForward(601_000);
    await el('priceWarning').waitFor({state: 'hidden'});
    assert.equal(await el('priceWarning').textContent(), '');
    assert.equal(commands.length, before);
    const ended = await marker('End warning check');
    assert.deepEqual(ended.slice(initial.length, -1), []);
    await page.evaluate(() => document.querySelector('#probe').remove());
    await el('priceClose').click();
    await page.emulateMedia({forcedColors: 'active'});
    assert.ok(await page.evaluate(() => matchMedia('(forced-colors: active)').matches));
    await focus(el('market'));
    await press('Home');
    await ready();
    assert.match(await el('market').locator('option:checked').innerText(), /ckBTC.*ckUSDC/);
    await activate('buy');
    assert.equal(await el('buy').getAttribute('aria-pressed'), 'true');
    assert.match(await el('buy').innerText(), /Buy/i);
    await focus(el('price'));
    await page.keyboard.type('1.25');
    await focus(el('quantity'));
    await page.keyboard.type('0.001');
    await activate('reviewOrder');
    await el('review').waitFor();
    assert.match(await el('terms').innerText(), /Fee per fill.*Maker 0[.]05% · Taker 0[.]10%.*0[.]000001 ckUSDC/s);
    await confirm();
    assert.ok(await el('status').isVisible());
    assert.match(await el('rows').innerText(), /Resting/);
    const resting = await el('status').innerText();
    assert.match(resting, /Resting/);
    await observe('status', resting);
    const cancel = page.locator('#rows .datarow').getByRole('button', {name: 'Cancel', exact: true});
    assert.equal(await cancel.count(), 1);
    await focus(cancel);
    // Dismiss one approval without sending anything and verify the
    // displayed receipt is still readable. Reopen, then actually cancel.
    await press('Enter');
    await el('review').waitFor();
    await press('Escape');
    await el('review').waitFor({state: 'hidden'});
    assert.equal(await el('status').innerText(), resting);
    await focus(cancel);
    await press('Enter');
    await confirm();
    assert.ok(await el('status').isVisible());
    assert.match(await el('rows').innerText(), /Cancelled/);
    const cancelled = await el('status').innerText();
    assert.match(cancelled, /Cancelled/);
    await observe('status', cancelled);
    await marker('End order check');
    await page.waitForTimeout(300);
    const rows = await events();
    assert.equal(rows.filter(row => row.error).length, 0);
    const markers = rows.filter(e => e.id === 'probe');
    assert.deepEqual(markers.map(e => e.text), ['Begin warning check', 'End warning check', 'End order check']);
    assert.equal(rows.indexOf(markers[1]), rows.indexOf(markers[0]) + 1);
    assert.ok(rows.every(e => e.audio.bytes > 10_000 && /^[0-9a-f]{64}$/.test(e.audio.sha256)));
    const messages = [resting, cancelled].map((text, i) => {
      const matches = rows.filter(row => row.text?.includes(i ? 'Cancelled' : 'Resting'));
      assert.equal(matches.length, 1);
      const event = matches[0];
      assert.deepEqual([event.text, event.id, event.role, event.live], [text, 'status', 'status', 'polite']);
      return {outcome: i ? 'Cancelled' : 'Resting', count: matches.length, bytes: event.audio.bytes};
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    const wallet = await call(alice, 'wallet');
    assert.deepEqual([wallet.assets[0].free, wallet.assets[0].held], [amount, 0n]);
    assert.deepEqual(await histories(), original);
    const summary = {journey: 'J-10', viewport: [320, 568], warningExpired: true, silentEvents: 0,
      chromium: browser.version(), forcedColors: true, dismissed: 1, pairByTab: true, horizontalScroll: false,
      messages, markers: markers.length, ledgers: original.length};
    assert.equal(summary.ledgers, 5);
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser.close();
  }
}

