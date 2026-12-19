// J-14. Empty pool lookups grant no authority to retry a funding request.
// Hold back dispatch, let the customer explicitly close the key and lose
// the reply. In a separate race let the withheld funding arrive first.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174';
const principal = alice.toText(), name = 'Markets', market = 4;
const wallet = 250_000_000n, held = 4_004_000n, otherLocked = 501_000n;
const priorCash = 50_000_000n, amount = 25_000_000n, otherFree = 9_000_000n;
const grant = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const exchange = canisterId.toText();
  assert.equal(new Set([principal, bo.toText(), sender.toText(), exchange]).size, 4);
  const a = (...args) => ctx.callAs(alice, baseline, ...args);
  const b = (...args) => ctx.callAs(bo, baseline, ...args);
  const withheld = [], writes = [], requests = [], errors = [];
  const sent = method => writes.filter(e => e.method === method);
  const posted = type => requests.filter(e => e.item.type === type);
  let lost = 0, winner;
  const desk = await connect({...ctx, async callAs(who, image, method, ...args) {
    if (method === 'fund_pool') {
      withheld.push({who: who.toText(), args});
      throw Error('J-14 simulated non-delivery of pool funding');
    }
    if (method === 'close_unused_pool_key' && lost) {
      // The exact second instruction is delivered independently of the
      // browser after the fresh absence read, just ahead of closure.
      winner = await a('fund_pool', ...withheld[1].args);
    }
    const result = await ctx.callAs(who, image, method, ...args);
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push({who: who.toText(), method, args, result});
    if (method === 'close_unused_pool_key' && !lost) {
      ++lost;
      throw Error('J-14 simulated reply loss after pool key closure');
    }
    return result;
  }});
  const [usd, btc] = desk.peers;
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  for (const [from, gross] of [[alice, wallet + held], [bo, otherFree + otherLocked]]) {
    const key = 801n, block = await usd.push(from, gross, key);
    await checkReceipt(usd, block, {from, to: canisterId, key, amount: gross});
    assert.equal(await ctx.callAs(from, baseline, 'claim_push', 0, gross, key, block), 0);
  }
  assert.equal(await a('order', 1, 802n, 0, btc.unit, 400_000_000n, 0, 0n), 0);
  const bid = (await a('order_status', [802n]))[0].some.order;
  assert.deepEqual([bid.status, bid.held, bid.filled], [1, held, 0n]);
  assert.equal(await b('prepare_withdraw', 0, otherLocked - usd.fee, 803n, await nowNs(pic) + 600_000_000_000n), 0);
  const lock = await b('transfer_status', 803n);
  assert.deepEqual([lock.status, lock.amount + lock.fee], [1, otherLocked]);
  const pool = await a('create_pool', 804n, name, false);
  assert.deepEqual([pool.code, pool.pool_id], [0, 1n]);
  const earlier = await a('fund_pool', 805n, 1n, priorCash);
  assert.deepEqual([earlier.code, earlier.cash_after, earlier.wallet_after], [0, priorCash, wallet - priorCash]);
  const start = earlier.revision, blocks = await histories();
  assert.equal(blocks.length, 5);

  async function audit(cash, revision, poolRevision = revision) {
    const total = wallet + held + otherFree + otherLocked;
    const reserve = await ctx.call(baseline, 'reserve_status', 0);
    assert.deepEqual([reserve.valid, reserve.exact, reserve.revision, reserve.actual, reserve.liabilities,
      reserve.floor, reserve.locked, reserve.fees, reserve.unresolved],
      [true, true, revision, total, total, total, otherLocked, 0n, 0]);
    assert.equal(await usd.reserve(), total);
    const mine = await a('pool_account');
    assert.deepEqual([mine.code, mine.revision, mine.free, mine.cash, mine.held, mine.locked],
      [0, revision, wallet - cash, cash, held, 0n]);
    assert.deepEqual(mine.pools.map(r => [r.pool_id, r.name, r.isolated, r.cash, r.revision]),
      [[1n, name, false, cash, poolRevision]]);
    assert.deepEqual(await a('pool_receipt', earlier.key), earlier);
    assert.deepEqual((await a('order_status', [802n]))[0].some.order, bid);
    assert.deepEqual((await a('stage_list', 0n, 32)).rows, []);
    assert.deepEqual(await b('transfer_status', 803n), lock);
    assert.deepEqual(await histories(), blocks);
    return mine;
  }
  await audit(priorCash, start);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const slot = 'icrc-desk.' + desk.session + '.Alice';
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
      const dropped = item?.type === 'fundPool' ||
        item?.type === 'closeUnusedPoolKey' && !posted('closeUnusedPoolKey').length;
      if (reply.status !== (dropped ? 503 : 200) && url.pathname !== '/favicon.ico')
        errors.push([url.pathname, item?.type, reply.status]);
      if (item) requests.push({item, data: JSON.parse(reply.body)});
      await r.fulfill(reply);
    });
    await page.goto(origin + '/#markets/ckSOL-ckUSDC');
    await page.waitForFunction(() => !document.querySelector('#public').hidden && !document.querySelector('#user').value);
    await el('user').selectOption('Alice');
    await ready();
  }
  async function confirm() {
    await page.waitForFunction(() => document.activeElement?.id === 'back');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'confirm');
    await page.keyboard.press('Enter');
    await el('review').waitFor({state: 'hidden'});
    await ready();
  }
  async function pending(saved) {
    assert.deepEqual(await marker(), saved);
    assert.ok(await el('recovery').isVisible());
    assert.ok((await text('pending')).includes(saved.key));
    for (const id of ['reviewOrder', 'reviewTransfer', 'fundPool', 'returnPoolCash'])
      assert.ok(await el(id).isDisabled(), id);
  }
  async function move(id, value) {
    if (!await el('poolDetail').evaluate(n => n.open))
      await page.locator('#poolDetail > summary').click();
    await el('poolSummary').waitFor({state: 'visible'});
    await el('poolSelect').selectOption('1');
    await el('poolAmount').fill(value);
    await click(id);
    await el('review').waitFor({state: 'visible'});
    const t = await terms();
    const funding = id === 'fundPool', route = ['Free exchange wallet', 'Pool #1'];
    assert.equal(await text('confirm'), funding ? 'Fund pool' : 'Return to wallet');
    assert.deepEqual([t.From, t.To], funding ? route : route.reverse());
    if (!funding) assert.deepEqual([t['Estimated free after'], t['Estimated pool after']],
      ['250 ckUSDC', '0 ckUSDC']);
    assert.deepEqual([t.Pool, t.Mode, t.Amount, t['Ledger fee'], t['Account · Alice'], t.Exchange],
      ['#1 · "Markets"', 'Cross', value + ' ckUSDC', 'None', principal, exchange]);
    await confirm();
    return t['Request key'];
  }
  async function miss(index) {
    const key = await move('fundPool', '25'), original = posted('fundPool')[index].item;
    assert.ok(BigInt(key) > BigInt(Number.MAX_SAFE_INTEGER));
    assert.deepEqual([original.key, original.pool_id, original.amount, original.token, original.user, original.confirm],
      [key, '1', String(amount), market, 'Alice', true]);
    assert.deepEqual(withheld[index], {who: principal, args: [BigInt(key), 1n, amount]});
    await pending(original);
    assert.ok(await el('reviewClosePool').isHidden());
    const missing = await a('pool_receipt', BigInt(key));
    assert.deepEqual([missing.code, missing.op], [0, 0]);
    return original;
  }
  async function review(original) {
    const count = writes.length, checks = posted('poolReceipt').length;
    await action('check');
    await pending(original);
    assert.equal(posted('poolReceipt').length, checks + 1);
    const empty = posted('poolReceipt').at(-1).data.receipt;
    assert.deepEqual([empty.code, empty.op, empty.key], [0, 0, original.key]);
    await click('reviewClosePool');
    await el('review').waitFor({state: 'visible'});
    assert.equal(await text('heading'), 'Close unused pool key?');
    assert.equal(await text('confirm'), 'Close unused pool key');
    assert.match(await text('explain'), /wallet payment memo/i);
    assert.match(await text('explain'), /permanently/i);
    const t = await terms();
    assert.deepEqual([t['Original request'], t.Pool, t.Amount, t['Market at review'], t['Ledger fee'],
      t['Account · Alice'], t.Exchange, t['Request key']],
      ['Fund pool', '#1 · "Markets" · Cross', '25 ckUSDC', 'ckSOL / ckUSDC', 'None', principal, exchange, original.key]);
    const {item, data} = posted('reviewPoolClosure').at(-1);
    assert.deepEqual(item, {type: 'reviewPoolClosure', user: 'Alice', principal, exchange, original});
    assert.deepEqual([data.receipt.code, data.receipt.op, data.attempt], [0, 0, original]);
    assert.match(data.closureGeneration, grant);
    assert.equal(writes.length, count);
    assert.deepEqual(await marker(), original);
    return data.closureGeneration;
  }
  async function close(original, index) {
    const closureGeneration = await review(original);
    await confirm();
    assert.deepEqual(posted('closeUnusedPoolKey')[index].item,
      {type: 'closeUnusedPoolKey', user: 'Alice', principal, exchange, original, closureGeneration, confirm: true});
    const {who, args, result} = sent('close_unused_pool_key')[index];
    assert.deepEqual([who, args], [principal, [BigInt(original.key)]]);
    return {result, closureGeneration};
  }
  async function fullReturn(index, n) {
    const key = await move('returnPoolCash', String(n / usd.unit));
    const {who, args, result} = sent('return_pool_cash')[index];
    assert.deepEqual([who, args], [principal, [BigInt(key), 1n, n]]);
    assert.deepEqual([result.code, result.op, result.cash_after, result.wallet_after], [0, 3, 0n, wallet]);
    assert.equal(await marker(), null);
    assert.equal(await text('available'), '250 ckUSDC');
  }
  try {
    await open();
    const first = await miss(0);
    const declined = await review(first);
    await click('back');
    await el('review').waitFor({state: 'hidden'});
    await pending(first);
    assert.equal(sent('close_unused_pool_key').length, 0);
    await audit(priorCash, start);

    const closed = await close(first, 0);
    assert.notEqual(closed.closureGeneration, declined);
    const r = closed.result;
    assert.ok(r.when_ns > 0n);
    assert.deepEqual({...r}, {key: BigInt(first.key), code: 0, op: 4, pool_id: 0n, name: '', isolated: false,
      amount: 0n, cash_after: 0n, wallet_after: 0n, revision: start + 1n, when_ns: r.when_ns});
    assert.match(await text('status'), /Pool key closure unconfirmed/i);
    const saved = {...first, closureGeneration: closed.closureGeneration};
    await pending(saved);
    await audit(priorCash, start + 1n, start);

    const storageState = await page.context().storageState();
    await browser.close();
    await open(storageState);
    await pending(saved);
    await action('check');
    const recovered = posted('poolReceipt').at(-1);
    assert.deepEqual(recovered.item, {type: 'poolReceipt', user: 'Alice', principal, exchange, key: first.key});
    assert.deepEqual([recovered.data.receipt.op, recovered.data.receipt.revision], [4, String(r.revision)]);
    assert.match(await text('status'), /Unused pool key closed/i);
    assert.ok((await text('status')).includes(first.key));
    assert.ok((await text('poolReceipt')).includes(first.key));
    assert.equal(await el('poolSelect').inputValue(), '');
    assert.equal(await marker(), null);
    assert.equal(sent('close_unused_pool_key').length, 1);
    assert.equal(withheld.length, 1);
    assert.deepEqual(await a('pool_receipt', r.key), r);
    assert.equal((await b('pool_receipt', r.key)).op, 0);
    const late = await a('fund_pool', ...withheld[0].args);
    assert.deepEqual([late.code, late.op], [10, 0]);
    assert.deepEqual(await a('close_unused_pool_key', r.key), r);
    await audit(priorCash, start + 1n, start);
    await fullReturn(0, priorCash);
    await audit(0n, start + 2n);

    // In this ordering delivery wins. Closure returns the original funding
    // receipt. Only a separate owner review can move the 25 back out.
    const second = await miss(1);
    assert.notEqual(second.key, first.key);
    await audit(0n, start + 2n);
    const existing = await close(second, 1);
    assert.deepEqual(existing.result, winner);
    assert.deepEqual([winner.code, winner.op, winner.amount, winner.cash_after, winner.wallet_after],
      [0, 2, amount, amount, wallet - amount]);
    assert.equal(await marker(), null);
    assert.equal(await text('available'), '225 ckUSDC');
    assert.equal(await el('poolSelect').inputValue(), '1');
    assert.ok((await text('poolReceipt')).includes(second.key));
    await audit(amount, start + 3n);
    await fullReturn(1, amount);
    const final = await audit(0n, start + 4n);
    assert.deepEqual(await a('pool_receipt', r.key), r);
    assert.deepEqual(await a('pool_receipt', winner.key), winner);
    assert.deepEqual(writes.map(r => r.method), ['close_unused_pool_key', 'return_pool_cash',
      'close_unused_pool_key', 'return_pool_cash']);
    assert.equal(posted('fundPool').length, 2);
    assert.equal(posted('closeUnusedPoolKey').length, 2);
    assert.equal(posted('returnPoolCash').length, 2);
    assert.deepEqual(errors, []);
    const summary = {journey: 'J-14', absentFunding: withheld.length, closeRequests: posted('closeUnusedPoolKey').length,
      lostClosure: lost, browserRestarts: 1, closed: sent('close_unused_pool_key').filter(e => e.result.op === 4).length,
      existing: sent('close_unused_pool_key').filter(e => e.result.op === 2).length, lateCode: late.code,
      priorCash: String(earlier.cash_after), winnerCash: String(winner.cash_after),
      returnWrites: sent('return_pool_cash').length, restored: String(final.free), held: String(final.held),
      otherLocked: String(lock.amount + lock.fee), unchangedLedgers: blocks.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser?.close();
  }
}
