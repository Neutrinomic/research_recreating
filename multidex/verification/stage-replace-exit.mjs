// D-06. An empty decision query is inconclusive, even after the proposed
// deadline. Keep the approved replacement visible while the owner withdraws
// only free cash. Lose the separate payment response after settlement.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, identity, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174', principal = alice.toText();
const held = 10_010_000n, free = 5_000_000n, funding = held + free;

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx, exchange = canisterId.toText();
  const a = (...args) => ctx.callAs(alice, baseline, ...args);
  const calls = [], writes = [], errors = [], lost = [], blanks = [], hooks = {};
  const posted = type => calls.filter(c => c.item.type === type);
  let browser, page, browserRestarts = 0, lostPayoutReplies = 0;
  const desk = await connect({...ctx, async callAs(who, image, method, ...args) {
    if (method === 'replace_with_stage') {
      lost.push([who.toText(), ...args]);
      throw Error('D-06 simulated loss before dispatch');
    }
    const result = await ctx.callAs(who, image, method, ...args);
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push([who.toText(), method, ...args]);
    if (method === 'stage_replacement') blanks.push({owner: who.toText(), result});
    return result;
  }}, hooks);
  const [usd, btc] = desk.peers, fee = usd.fee, net = free - fee, ledger = usd.canisterId.toText();
  const sources = Array.from({length: 9}, (_, i) => identity(40 + i));
  assert.equal(new Set([alice, bo, canisterId, sender, ...sources].map(p => p.toText())).size, 13);
  assert.equal(await ctx.call(baseline, 'configure_prices', 1n, sources.map(p => p.toUint8Array())), 0);
  const block = await usd.push(alice, funding, 801n);
  await checkReceipt(usd, block, {from: alice, to: canisterId, key: 801n, amount: funding});
  assert.equal(await a('claim_push', 0, funding, 801n, block), 0);
  assert.equal(await a('order', 1, 802n, 0, btc.unit, 1_000_000_000n, 0, 0n), 0);
  const parent = (await a('order_status', [802n]))[0].some.order;
  assert.deepEqual([parent.id, parent.status, parent.held], [1n, 1, held]);
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  const before = await histories();
  assert.equal(before.length, 5);
  async function audit(available) {
    const wallet = await a('wallet');
    assert.deepEqual(wallet.assets.map(r => [r.free, r.held, r.locked]),
      [[available, held, 0n], ...desk.peers.slice(1).map(() => [0n, 0n, 0n])]);
    assert.deepEqual((await a('order_status', [802n]))[0].some.order, parent);
    const reserve = await ctx.call(baseline, 'reserve_status', 0), total = available + held;
    assert.deepEqual([reserve.valid, reserve.exact, reserve.actual, reserve.liabilities,
      reserve.floor, reserve.fees, reserve.locked, reserve.unresolved],
      [true, true, total, total, total, 0n, 0n, 0]);
    assert.equal(await usd.reserve(), total);
    return reserve.revision;
  }
  const start = await audit(free);
  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const slot = 'icrc-desk.replace.' + exchange + '.' + principal, payoutSlot = slot + '.withdrawal';
  const saved = key => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const el = id => page.locator('#' + id), click = id => el(id).click(), text = id => el(id).innerText();
  const ready = () => page.waitForFunction(() =>
    !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
  const action = async id => { await click(id); await ready(); };
  const select = async name => { await el('user').selectOption(name); await ready(); };
  const terms = () => page.locator('#terms dt').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.textContent, el.nextElementSibling.textContent])));
  async function open(storageState) {
    browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
      args: ['--disable-dev-shm-usage', '--disable-background-networking']});
    page = await browser.newPage({storageState, viewport: {width: 320, height: 640}});
    page.setDefaultTimeout(15_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      const random = crypto.getRandomValues.bind(crypto);
      let next = 9_007_199_254_740_993n;
      crypto.getRandomValues = b => b instanceof BigUint64Array && b.length === 1 ? b.fill(next++) : random(b);
    });
    await page.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url());
      if (url.origin !== origin) return r.abort();
      const item = req.postDataJSON();
      const reply = await route(desk, origin, {url: req.url(), method: req.method(),
        headers: req.headers(), body: req.postData()});
      if (reply.status !== (item?.type === 'stageReplace' ? 503 : 200) && url.pathname !== '/favicon.ico')
        errors.push([url.pathname, item?.type, reply.status]);
      if (item) {
        const data = JSON.parse(reply.body);
        if (storageState && item.type === 'status') {
          // A restarted wallet bridge has no cached dispatch response.
          // On the first read, return a wrong amount on the correct key.
          delete data.entry;
          if (!posted('status').length) data.tx.amount = String(net - 1n);
          reply.body = JSON.stringify(data);
        }
        calls.push({item, data});
      }
      if (item?.type === 'withdraw') {
        ++lostPayoutReplies;
        return r.abort();
      }
      await r.fulfill(reply);
    });
    await page.goto(origin + '/#markets/ckBTC-ckUSDC');
    await page.waitForFunction(() => !document.querySelector('#public').hidden && !document.querySelector('#user').value);
    if (storageState) ++browserRestarts;
  }
  try {
    await open();
    await select('Alice');
    if (!await el('maker').evaluate(n => n.open)) await page.locator('#maker summary').click();
    await el('original').selectOption('802');
    await click('stageReplaceResting');
    await el('stageNewQuantity').fill('1');
    await el('stageNewPrice').fill('11');
    await el('stageNewDuration').selectOption('15');
    await click('reviewStageReplace');
    await el('review').waitFor({state: 'visible'});
    const review = await terms(), key = review['New request key'], deadline = review['Deadline in IC nanoseconds'];
    assert.deepEqual([review['Original key'], review['Original hold'], review.Reserved, review['Account · Alice'],
      review.Exchange], ['802', '10.01 ckUSDC', '11.011 ckUSDC', principal, exchange]);
    await action('confirm');
    const stage = posted('stageReplace')[0].item, marker = await saved(slot);
    assert.deepEqual(lost, [[principal, 802n, 1n, false, BigInt(key), 1, 0, btc.unit,
      1_100_000_000n, 1n, BigInt(deadline), false]]);
    assert.deepEqual([stage.key, stage.principal, stage.exchange, stage.deadline], [key, principal, exchange, deadline]);
    async function pending(exit = null) {
      assert.deepEqual(await saved(slot), marker);
      assert.deepEqual(marker.item, stage);
      assert.deepEqual(await saved(marker.slot), stage);
      assert.deepEqual(await saved(payoutSlot), exit);
      assert.ok(await el('recovery').isVisible());
      const notice = await text('pending');
      assert.match(notice, /Staged replacement unconfirmed/i);
      assert.ok(notice.includes(exit ? exit.item.key : key));
      for (const id of ['reviewOrder', 'reviewReplace', 'reviewStageReplace', 'reviewStage'])
        assert.ok(await el(id).isDisabled(), id);
    }
    async function empty(exit) {
      const count = writes.length, reads = blanks.length;
      await action(exit ? 'checkStageExit' : 'check');
      assert.deepEqual([writes.length, blanks.length], [count, reads + 1]);
      const {owner, result} = blanks.at(-1);
      assert.deepEqual([owner, result.key, result.code, result.rule, result.cancelled, result.parked, result.revision],
        [principal, BigInt(key), 0, 0, false, false, 0n]);
      assert.deepEqual(posted('stageReplaceStatus').at(-1).item, {...stage, type: 'stageReplaceStatus'});
      assert.match(await text('status'), /Staged replacement unconfirmed.*Do not send it again/i);
      await pending(exit);
    }
    await pending();
    await empty();
    await pic.advanceTime(16_000);
    await pic.tick();
    assert.ok(await nowNs(pic) > BigInt(deadline));
    await pending();
    assert.equal(await audit(free), start);
    assert.deepEqual(await histories(), before);
    assert.ok(await el('reviewTransfer').isDisabled());
    await el('token').selectOption('0');
    await ready();
    await click('withdraw');
    await el('amount').fill('5');
    await click('reviewTransfer');
    assert.ok(await el('review').isHidden());
    assert.match(await text('status'), /Amount plus fees exceeds your available ckUSDC/);
    await click('maximum');
    assert.equal(await el('amount').inputValue(), '4.999');
    await click('reviewTransfer');
    const t = await terms();
    assert.match(t['Available funds'], /only your free balance.*replacement remains unconfirmed/i);
    assert.deepEqual([t['Pending staged replacement'], t.Receive, t['Total debit'], t['Transfer fee'],
      t['Remaining exchange balance'], t.From, t.To, t.Ledger, t['Account · Alice'], t.Exchange, await text('confirm')],
      [key, '4.999 ckUSDC', '5 ckUSDC', '0.001 ckUSDC', '0 ckUSDC', 'Exchange reserve',
        'Alice · own default ledger account', ledger, principal, exchange, 'Withdraw funds']);
    assert.notEqual(t['Request key'], key);
    assert.deepEqual(writes, []);
    await action('confirm');
    const {item, data} = posted('withdraw')[0], payoutKey = BigInt(item.key);
    assert.deepEqual([item.key, item.amount, item.token, data.code, data.tx.status],
      [t['Request key'], String(net), 0, 0, 4]);
    const exit = {item, stage, fee: String(fee), ledger};
    await pending(exit);
    const settled = await audit(0n);
    const state = await page.context().storageState();
    await browser.close();
    assert.equal(hooks.forgetStageReplacement('Alice', key), true);
    desk.session = randomUUID();
    await open(state);
    await select('Bo');
    assert.ok(await el('recovery').isHidden());
    await select('Alice');
    await pending(exit);
    await empty(exit);
    await action('check');
    const status = {type: 'status', user: 'Alice', key: item.key};
    assert.equal(posted('status')[0].data.tx.amount, String(net - 1n));
    assert.match(await text('status'), /Withdrawal unconfirmed/i);
    await pending(exit);
    await action('check');
    assert.deepEqual(posted('status').map(c => c.item), [status, status]);
    const recovered = posted('status')[1].data;
    assert.deepEqual([recovered.request, recovered.exchange, recovered.principal, recovered.tx.key, recovered.tx.status],
      [status, exchange, principal, item.key, 4]);
    assert.match(await text('status'), /Withdrawal confirmed.*4\.999 ckUSDC/);
    await pending();
    await empty();
    assert.equal(await audit(0n), settled);
    const payout = await a('transfer_status', payoutKey);
    assert.deepEqual([payout.kind, payout.status, payout.asset, payout.amount, payout.fee, payout.attempts],
      [2, 4, 0, net, fee, 1]);
    await checkReceipt(usd, payout.block, {from: canisterId, to: alice, key: payoutKey,
      amount: net, created: payout.created, pull: false});
    assert.equal(await usd.balance(alice), usd.initial - funding - fee + net);
    const after = await histories();
    assert.deepEqual(after.slice(1), before.slice(1));
    assert.deepEqual(after[0].slice(0, -1), before[0]);
    assert.equal(after[0].length, before[0].length + 1);
    assert.deepEqual(writes, [[principal, 'prepare_withdraw', 0, net, payoutKey, BigInt(item.expires)],
      [principal, 'execute_transfer', payoutKey]]);
    assert.deepEqual([posted('stageReplace').length, posted('stageReplaceStatus').length,
      posted('withdraw').length, lostPayoutReplies], [1, 3, 1, 1]);
    assert.deepEqual(errors, []);
    const summary = {journey: 'D-06', preDispatchLosses: lost.length, emptyReads: blanks.length,
      browserRestarts, pending: !!await saved(slot), withdrawals: posted('withdraw').length, lostPayoutReplies,
      paid: String(payout.amount), fee: String(payout.fee), held: String(parent.held), unchangedLedgers: after.length - 1};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser?.close();
  }
}
