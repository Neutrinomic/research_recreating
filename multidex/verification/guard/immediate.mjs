// Immediate replacement on the local guarded desk. Every browser request
// goes through the real loopback handler using a fresh PocketIC instance.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, rm, symlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {connect, route, seedGuardPrices} from '../../exchange/test/desk.mjs';
import {alice, checkReceipt} from '../../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, pic} = ctx;
  const calls = [], errors = [], writes = [], evidence = [];
  const desk = await connect({...ctx,
    // Keep approval clocks deterministic under concurrent host load.
    pic: Object.create(pic, {advanceTime: {value: () => pic.advanceTime(1)}}),
    async callAs(who, image, method, ...args) {
      const result = await ctx.callAs(who, image, method, ...args);
      if (['replace_guarded', 'replace_order', 'cancel', 'order'].includes(method))
        writes.push({method, args, result});
      if (method === 'guard_evidence') evidence.push({key: args[0], result});
      return result;
    }}, {});
  assert.equal(desk.priceGuard, true);
  const a = (...cmd) => ctx.callAs(alice, baseline, ...cmd);
  const refresh = await seedGuardPrices(ctx);
  const [usd] = desk.peers;
  const amount = 500_000_000n;
  const block = await usd.push(alice, amount, 1n);
  await checkReceipt(usd, block, {from: alice, to: ctx.canisterId, amount, key: 1n});
  assert.equal(await a('claim_push', 0, amount, 1n, block), 0);
  assert.equal(await a('order', 1, 2n, 0, 100_000n, 5_000_000_000_000n, 0, 0n), 0);
  const parent = (await a('book', 1)).orders[0];
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  const start = await histories();
  assert.equal(start.length, 5);

  const {chromium} = createRequire(new URL('../../exchange/test/package.json', import.meta.url))(
    process.env.PLAYWRIGHT_PATH || 'playwright-core');
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-dev-shm-usage', '--disable-background-networking']});
  const page = await browser.newPage({viewport: {width: 320, height: 568}});
  const origin = 'http://127.0.0.1:4174';
  const posted = type => calls.filter(c => c.item.type === type);
  let lose = false;
  try {
    page.setDefaultTimeout(15_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url());
      if (url.origin !== origin) return r.abort();
      const item = req.postDataJSON();
      const reply = await route(desk, origin, {method: req.method(), headers: req.headers(),
        url: url.href, body: req.postData()});
      if (item) calls.push({item, reply: JSON.parse(reply.body)});
      if (lose && item?.type === 'replace') {
        lose = false;
        return r.abort();
      }
      await r.fulfill(reply);
    });
    const el = id => page.locator('#' + id), click = id => el(id).click(), text = id => el(id).innerText();
    const ready = () => page.waitForFunction(() => !document.getElementById('refresh').disabled &&
      !document.getElementById('desk').hidden);
    const confirm = async () => {await click('confirm'); await ready();};
    const review = async (price, refusal = false) => {
      const before = writes.length;
      await el('newPrice').fill(price);
      await el('newQuantity').fill('0.001');
      await click('reviewReplace');
      await el('review').waitFor({state: 'visible'});
      assert.match(await text('terms'), /Rule 2.*1 USD = 1 ckUSDC/);
      assert.match(await text('terms'), /60000 ckUSDC/);
      assert.equal(await text('confirm'), refusal ? 'Submit replacement' : 'Cancel and replace');
      if (refusal) {
        assert.match(await text('heading'), /without a replacement/);
        assert.match(await text('explain'), /cancelled and no successor/);
        assert.doesNotMatch(await text('terms'), /Funds required/);
      }
      assert.ok(await page.evaluate(() => {
        const details = document.querySelector('#review .reviewDetails');
        const rect = document.querySelector('#confirm').getBoundingClientRect();
        return document.documentElement.scrollWidth <= innerWidth && details.scrollWidth <= details.clientWidth &&
          rect.top >= 0 && rect.bottom <= innerHeight;
      }));
      assert.equal(writes.length, before);
    };
    await page.goto(origin + '/#markets/ckBTC-ckUSDC');
    await el('user').selectOption('Alice');
    await ready();
    assert.match(await text('priceGuard'), /Price guard on/);
    await page.locator('#maker summary').click();

    // A later primary round at the same price invalidates the first review.
    await review('55000');
    await pic.advanceTime(10_000);
    await refresh(10_000);
    await confirm();
    assert.match(await text('status'), /refused before cancellation.*Price review changed/);
    assert.deepEqual((await a('book', 1)).orders[0], parent);
    assert.equal((await a('wallet')).assets[0].held, 50_050_000n);

    // Drop the reply after commitment, then recover the linked ticket and
    // verify the original publication using the owner's separate evidence.
    await review('55000');
    lose = true;
    await confirm();
    assert.ok(await el('recovery').isVisible());
    assert.equal(lose, false);
    await click('check');
    await ready();
    assert.match(await text('status'), /Original cancelled.*Resting/);
    assert.equal((await a('wallet')).assets[0].held, 55_055_000n);
    assert.equal(writes.length, 2);

    // One E8 tick below the 600 ckUSDC floor. Cancellation is final.
    await review('599.99999999', true);
    await confirm();
    assert.match(await text('status'), /Original cancelled.*Replacement failed.*Limit below/);
    const {held, free} = (await a('wallet')).assets[0];
    assert.deepEqual([held, free], [0n, amount]);
    assert.deepEqual(await histories(), start);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes.map(e => e.method), Array(3).fill('replace_guarded'));
    assert.deepEqual(writes.map(e => ({...e.result})), [
      {code: 23, cancelled: false, placed: false},
      {code: 0, cancelled: true, placed: true},
      {code: 25, cancelled: true, placed: false},
    ]);
    const reviews = posted('priceGuard'), approvals = posted('replace'), checks = posted('replacementStatus');
    assert.deepEqual([reviews.length, approvals.length, checks.length, evidence.length], [3, 3, 3, 2]);
    for (const [i, {item}] of approvals.entries()) {
      const q = reviews[i].reply;
      for (const k of ['rule', 'conversion', 'side', 'price', 'round', 'mark', 'touch', 'epoch'])
        assert.equal(item[k], q[k], k);
      assert.deepEqual(checks[i].item, {...item, type: 'replacementStatus'});
      if (i) {
        const {receipt, evidence: saved} = checks[i].reply;
        assert.deepEqual(saved, {...q, now_ns: receipt.when_ns});
        assert.equal(evidence[i - 1].key, BigInt(item.key));
      }
    }
    const result = {journey: 'Guarded immediate replacement', writes: writes.length, lostReplies: 1,
      evidenceReads: evidence.length, outcomes: writes.map(w => w.result.code), unchangedLedgers: start.length};
    console.log(JSON.stringify(result));
    return result;
  } catch (e) {
    console.error(await page.locator('#status').innerText(), errors,
      calls.slice(-4).map(c => [c.item.type, c.reply.code, c.reply.error]));
    throw e;
  } finally {
    await browser.close();
  }
}

// The SDK resolves @dfinity/pic beside its scenario. Mirror paths.sh in an
// isolated directory, keeping the candidate source tree unchanged.
if (import.meta.main) {
  const {values: {artifact, output}} = parseArgs({options: {artifact: {type: 'string'}, output: {type: 'string'}}});
  assert.ok(artifact && output, 'Pass --artifact MANIFEST --output REPORT');
  const temp = await mkdtemp(join(tmpdir(), 'guard-immediate-'));
  try {
    const test = resolve(import.meta.dirname, '../../exchange/test');
    const script = join(temp, 'verification', 'guard', 'immediate.mjs');
    await mkdir(join(temp, 'verification', 'guard'), {recursive: true});
    await mkdir(join(temp, 'exchange'));
    await symlink(test, join(temp, 'exchange', 'test'));
    await symlink(join(test, 'node_modules'), join(temp, 'node_modules'));
    await copyFile(import.meta.filename, script);
    const run = spawnSync('cdk-rsx', ['test', '--artifact', resolve(artifact), '--scenario', script,
      '--output', resolve(output)], {stdio: 'inherit'});
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    await rm(temp, {recursive: true, force: true});
  }
}
