// J-05, J-14. Interrupt after funding and before entry. The browser may
// recover only the original transfer. There is no financed order in this path.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174';
const BTC = 1, SOL = 4;
const wallet = 250_000_000n, amount = 50_000_000n, held = 4_004_000n;
const otherFree = 9_000_000n, otherLocked = 501_000n;
const name = 'Markets <α>';
const principal = alice.toText();

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const exchange = canisterId.toText();
  assert.equal(new Set([principal, bo.toText(), sender.toText(), exchange]).size, 4);
  const as = who => (...args) => ctx.callAs(who, baseline, ...args);
  const a = as(alice), b = as(bo);
  const writes = [], requests = [], errors = [];
  let lost = 0, altered = 0, missing = 0, substitute = false, omitTarget = false;
  const desk = await connect({...ctx, async callAs(who, image, method, ...args) {
    const result = await ctx.callAs(who, image, method, ...args);
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push({who: who.toText(), method, args, result});
    // Lose the real reply upstream of the gateway. A later receipt must
    // come from the installed exchange, even when the gateway has no result.
    if (method === 'fund_pool' && !lost) {
      ++lost;
      throw Error('J-14 simulated reply loss after funding');
    }
    return result;
  }});
  const sent = method => writes.filter(w => w.method === method);
  const posted = type => requests.filter(c => c.item.type === type);
  const [usd, btc] = desk.peers;
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  assert.equal(usd.fee, 1_000n);
  assert.equal(desk.peers.length, 5);
  for (const [from, gross] of [[alice, wallet + held], [bo, otherFree + otherLocked]]) {
    const key = 801n, block = await usd.push(from, gross, key);
    await checkReceipt(usd, block, {from, to: canisterId, amount: gross, key});
    assert.equal(await as(from)('claim_push', 0, gross, key, block), 0);
  }
  // Alice has 250 spendable plus a live bid. Bo has a prepared payment
  // and a private pool. Neither balance may change during Alice's reviews.
  assert.equal(await a('order', BTC, 802n, 0, btc.unit, 400_000_000n, 0, 0n), 0);
  const bid = (await a('order_status', [802n]))[0].some.order;
  assert.deepEqual([bid.status, bid.held, bid.filled], [1, held, 0n]);
  assert.equal(await b('prepare_withdraw', 0, otherLocked - usd.fee, 803n, await nowNs(pic) + 600_000_000_000n), 0);
  const lock = await b('transfer_status', 803n);
  assert.deepEqual([lock.status, lock.amount + lock.fee], [1, otherLocked]);
  const privateName = 'Bo private';
  const first = await b('create_pool', 804n, privateName, true);
  assert.deepEqual([first.code, first.pool_id], [0, 1n]);
  const blocks = await histories();

  // Read owner projections and the ledger independently at each boundary.
  async function audit(rows, cash, paid = 0n) {
    const free = wallet - cash - paid, total = wallet + held + otherFree + otherLocked - paid;
    const reserve = await ctx.call(baseline, 'reserve_status', 0);
    assert.deepEqual([reserve.valid, reserve.exact, reserve.frozen, reserve.actual, reserve.liabilities,
      reserve.floor, reserve.locked, reserve.fees, reserve.unresolved],
    [true, true, false, total, total, total, otherLocked, 0n, 0]);
    assert.equal(await usd.reserve(), total);
    const mine = await a('pool_account'), other = await b('pool_account');
    assert.deepEqual([mine.code, mine.revision, mine.free, mine.cash, mine.held, mine.locked],
      [0, reserve.revision, free, cash, held, 0n]);
    assert.deepEqual(mine.pools.map(r => [r.pool_id, r.name, r.isolated, r.cash, r.revision]), rows);
    assert.deepEqual([other.code, other.free, other.cash, other.held, other.locked],
      [0, otherFree, 0n, 0n, otherLocked]);
    assert.deepEqual(other.pools.map(r => [r.pool_id, r.name, r.cash, r.revision]),
      [[1n, privateName, 0n, first.revision]]);
    for (const [who, expected] of [[a, [free, held, 0n]], [b, [otherFree, 0n, otherLocked]]]) {
      const {assets} = await who('wallet');
      assert.deepEqual(assets.map(r => [r.free, r.held, r.locked]),
        [expected, ...desk.peers.slice(1).map(() => [0n, 0n, 0n])]);
    }
    assert.deepEqual(await b('transfer_status', 803n), lock);
    const stages = await a('stage_list', 0n, 32);
    assert.deepEqual([stages.code, stages.rows, stages.next], [0, [], 0n]);
    for (const asset of [1, 2, 3, 4]) {
      const book = await a('book', asset);
      assert.deepEqual([book.orders, book.fills, book.asks], [asset === BTC ? [bid] : [], [], []]);
    }
    return mine;
  }
  const start = await audit([], 0n);
  assert.equal(start.revision, first.revision);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const slot = 'icrc-desk.' + desk.session + '.Alice';
  let browser, page;
  const el = id => page.locator('#' + id);
  const click = id => el(id).click();
  const text = id => el(id).innerText();
  const marker = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), slot);
  const ready = () => page.waitForFunction(() =>
    !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
  const action = async id => { await click(id); await ready(); };
  const select = async (id, value) => { await el(id).selectOption(value); await ready(); };
  const terms = (id = 'terms') => page.locator('#' + id + ' dt').evaluateAll(nodes =>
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
      const dropping = item?.type === 'fundPool' && !posted('fundPool').length;
      if (reply.status !== (dropping ? 503 : 200) && url.pathname !== '/favicon.ico')
        errors.push([url.pathname, item?.type, reply.status]);
      if (item) {
        const data = JSON.parse(reply.body);
        requests.push({item, data});
        if (dropping) {
          // A route change races the lost response while the desk is busy.
          await page.evaluate(() => { location.hash = '#markets/ckBTC-ckUSDC'; });
          await page.waitForFunction(() => document.querySelector('#market').value === '1');
        }
        if (substitute && item.type === 'poolReceipt') {
          // A stale local adapter points at the older identically named
          // pool. The real canister result is retained for comparison.
          const wrong = structuredClone(data);
          wrong.receipt.pool_id = '2';
          reply.body = JSON.stringify(wrong);
          substitute = false;
          ++altered;
        }
        if (omitTarget && item.type === 'poolAccount') {
          // A cached list can have a plausible total for the rows it
          // contains while the original pool is completely missing.
          const stale = structuredClone(data);
          stale.account.pools = stale.account.pools.filter(r => r.pool_id !== '3');
          stale.account.cash = '0';
          reply.body = JSON.stringify(stale);
          omitTarget = false;
          ++missing;
        }
      }
      await r.fulfill(reply);
    });
    await page.goto(origin + '/#markets/' + (storageState ? 'ckBTC' : 'ckSOL') + '-ckUSDC');
    await page.waitForFunction(() => !document.querySelector('#public').hidden && !document.querySelector('#user').value);
  }
  async function showPools() {
    if (!await el('poolDetail').evaluate(n => n.open))
      await page.locator('#poolDetail > summary').click();
    await el('poolSummary').waitFor({state: 'visible'});
  }
  async function review(id, label) {
    await click(id);
    await el('review').waitFor({state: 'visible'});
    assert.equal(await text('confirm'), label);
    const rows = await terms();
    const key = rows['Request key'];
    assert.ok(BigInt(key) > BigInt(Number.MAX_SAFE_INTEGER));
    assert.deepEqual([rows['Account · Alice'], rows.Exchange], [principal, exchange]);
    assert.equal(rows['Market at review'], 'ckSOL / ckUSDC');
    assert.equal(rows['Ledger fee'], 'None');
    if (id === 'createPool') {
      assert.equal(rows.Pool, JSON.stringify(name));
      assert.equal(rows.Mode, await el('poolMode').inputValue() === 'cross' ? 'Cross' : 'Isolated');
    } else {
      const funding = id === 'fundPool', route = ['Free exchange wallet', 'Pool #3'];
      assert.equal(rows.Pool, '#3 · ' + JSON.stringify(name));
      assert.equal(rows.Mode, 'Cross');
      assert.deepEqual([rows.From, rows.To], funding ? route : route.reverse());
      assert.deepEqual([rows.Amount, rows['Estimated free after'], rows['Estimated pool after']],
        ['50 ckUSDC', funding ? '200 ckUSDC' : '250 ckUSDC', funding ? '50 ckUSDC' : '0 ckUSDC']);
      assert.match(await text('explain'), /No loan, order or external payment/);
    }
    return key;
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
    for (const id of ['reviewOrder', 'reviewSwap', 'reviewTransfer', 'createPool', 'fundPool', 'returnPoolCash'])
      assert.ok(await el(id).isDisabled(), id);
  }
  async function receipt(type, method, index, key, op, id, isolated, free, cash) {
    const {item} = posted(type)[index];
    assert.deepEqual([item.type, item.user, item.principal, item.exchange, item.key, item.token, item.name,
      item.pool_id, item.amount, item.isolated, item.confirm],
    [type, 'Alice', principal, exchange, key, SOL, name, op === 1 ? '0' : String(id),
      op === 1 ? '0' : String(amount), isolated, true]);
    assert.match(item.generation, /^[a-f0-9-]{36}$/);
    const event = sent(method)[index];
    assert.deepEqual([event.who, event.args],
      [principal, op === 1 ? [BigInt(key), name, isolated] : [BigInt(key), id, amount]]);
    const r = event.result;
    assert.deepEqual([r.code, r.op, r.key, r.pool_id, r.name, r.isolated, r.amount, r.wallet_after, r.cash_after],
      [0, op, BigInt(key), id, name, isolated, op === 1 ? 0n : amount, free, cash]);
    assert.ok(r.when_ns > 0n);
    assert.deepEqual(await a('pool_receipt', r.key), r);
    const foreign = await b('pool_receipt', r.key);
    assert.deepEqual([foreign.code, foreign.op, foreign.name, foreign.amount], [0, 0, '', 0n]);
    return r;
  }
  async function create(isolated, id) {
    await showPools();
    await el('poolName').fill(name);
    await el('poolMode').selectOption(isolated ? 'isolated' : 'cross');
    const key = await review('createPool', 'Create pool');
    await confirm();
    const r = await receipt('createPool', 'create_pool', Number(id - 2n), key, 1, id, isolated, wallet, 0n);
    assert.equal(await marker(), null);
    assert.equal(await el('poolSelect').inputValue(), String(id));
    return [id, name, isolated, 0n, r.revision];
  }
  async function changeMarket(asset) {
    await select('market', String(asset));
    assert.equal(await el('market').inputValue(), String(asset));
  }
  async function selectTarget() {
    await showPools();
    await el('poolSelect').selectOption('3');
    await el('poolAmount').fill('50');
  }
  try {
    await open();
    await select('user', 'Alice');
    assert.equal(await el('market').inputValue(), String(SOL));
    assert.equal(await text('available'), '250 ckUSDC');
    const older = await create(true, 2n), target = await create(false, 3n);
    assert.deepEqual([older[4], target[4]], [start.revision + 1n, start.revision + 2n]);
    await audit([older, target], 0n);
    assert.ok(!(await text('poolRows')).includes(privateName));

    // Browser navigation while the review is open revokes this consent.
    // Switching back must not restore either the review or its selection.
    await selectTarget();
    const staleKey = await review('fundPool', 'Fund pool');
    await page.evaluate(() => { location.hash = '#markets/ckBTC-ckUSDC'; });
    await el('review').waitFor({state: 'hidden'});
    await ready();
    assert.equal(await el('market').inputValue(), String(BTC));
    await changeMarket(SOL);
    await showPools();
    assert.equal(await el('poolSelect').inputValue(), '');
    assert.equal(await marker(), null);
    assert.equal(posted('fundPool').length, 0);
    assert.equal(sent('fund_pool').length, 0);
    assert.equal((await a('pool_receipt', BigInt(staleKey))).op, 0);

    await selectTarget();
    const fundingKey = await review('fundPool', 'Fund pool');
    assert.notEqual(fundingKey, staleKey);
    await confirm();
    assert.equal(lost, 1);
    const funded = await receipt('fundPool', 'fund_pool', 0, fundingKey, 2, 3n, false, wallet - amount, amount);
    assert.equal(funded.revision, target[4] + 1n);
    const saved = await marker();
    assert.deepEqual(saved, posted('fundPool')[0].item);
    assert.equal(await el('market').inputValue(), String(BTC));
    await pending(saved);
    const fundedRow = [3n, name, false, amount, funded.revision];
    const afterFunding = await audit([older, fundedRow], amount);
    assert.equal(afterFunding.revision, funded.revision);
    assert.deepEqual(await histories(), blocks);
    assert.equal(posted('poolReceipt').length, 0);

    // Keep only persistent browser state. The original owner and exact
    // market must be restored before this key can be reconciled.
    const storageState = await page.context().storageState();
    await browser.close();
    await open(storageState);
    await select('user', 'Bo');
    await showPools();
    await page.waitForFunction(() => document.getElementById('poolRows').textContent.includes('Bo private'));
    assert.ok(!(await text('poolRows')).includes(name));
    assert.ok(!(await page.locator('body').innerText()).includes(fundingKey));
    assert.deepEqual(await marker(), saved);
    await select('user', 'Alice');
    await pending(saved);
    await action('check');
    await pending(saved);
    assert.match(await text('status'), /ckSOL/);
    assert.equal(posted('poolReceipt').length, 0);
    await changeMarket(SOL);
    await pending(saved);
    assert.equal(sent('fund_pool').length, 1);

    // A reply pointing at pool 2 cannot consume the authorisation for 3.
    substitute = true;
    await action('check');
    assert.equal(altered, 1);
    await pending(saved);
    assert.match(await text('status'), /does not match/);
    omitTarget = true;
    await action('check');
    assert.equal(missing, 1);
    await pending(saved);
    assert.equal(await el('poolSelect').inputValue(), '');
    assert.equal(sent('fund_pool').length, 1);
    await action('check');
    assert.equal(await marker(), null);
    assert.ok(await el('recovery').isHidden());
    assert.equal(await el('poolSelect').inputValue(), '3');
    const summaryRows = await terms('poolSummary');
    assert.deepEqual([summaryRows['Free in wallet'], summaryRows['Across all pools'], summaryRows['Order holds'],
      summaryRows['Available to return'], summaryRows['Selected pool']],
      ['200 ckUSDC', '50 ckUSDC', '4.004 ckUSDC', '50 ckUSDC', '#3 · ' + JSON.stringify(name) + ' · Cross']);
    assert.equal(await text('available'), '200 ckUSDC');
    const displayed = await terms('poolReceipt');
    assert.deepEqual([displayed.Key, displayed.Pool, displayed.Amount, displayed['Wallet after'], displayed['Pool after']],
      [fundingKey, summaryRows['Selected pool'], '50 ckUSDC', '200 ckUSDC', '50 ckUSDC']);
    assert.equal(posted('poolReceipt').length, 3);
    for (const read of posted('poolReceipt')) {
      assert.deepEqual(read.item, {type: 'poolReceipt', user: 'Alice', principal, exchange, key: fundingKey});
      assert.deepEqual([read.data.receipt.op, read.data.receipt.pool_id, read.data.receipt.amount],
        [2, '3', String(amount)]);
    }
    assert.deepEqual(await audit([older, fundedRow], amount), afterFunding);
    assert.deepEqual(writes.map(r => r.method), ['create_pool', 'create_pool', 'fund_pool']);

    // A trading pause still permits a separate decision to return cash
    // and an independent ledger withdrawal with fee.
    assert.equal(await ctx.call(baseline, 'pause', true), 0);
    await action('refresh');
    await selectTarget();
    for (const id of ['createPool', 'fundPool', 'reviewOrder']) assert.ok(await el(id).isDisabled(), id);
    assert.ok(await el('returnPoolCash').isEnabled());
    const paused = (await a('wallet')).paused;
    assert.equal(paused, true);
    const returnKey = await review('returnPoolCash', 'Return to wallet');
    await confirm();
    const returned = await receipt('returnPoolCash', 'return_pool_cash', 0, returnKey, 3, 3n, false, wallet, 0n);
    assert.equal(returned.revision, funded.revision + 2n);
    assert.equal(await marker(), null);
    assert.equal(await text('available'), '250 ckUSDC');
    const restoredRow = [3n, name, false, 0n, returned.revision];
    const restored = await audit([older, restoredRow], 0n);
    assert.equal(restored.revision, returned.revision);
    assert.deepEqual(await histories(), blocks);
    assert.deepEqual(await a('pool_receipt', funded.key), funded);
    const grants = ['createPool', 'fundPool', 'returnPoolCash'].flatMap(type => posted(type));
    assert.equal(grants.length, 4);
    for (const field of ['key', 'generation']) assert.equal(new Set(grants.map(c => c.item[field])).size, 4);
    await click('withdraw');
    await el('amount').fill('49.999');
    await click('reviewTransfer');
    const withdrawal = await terms();
    assert.deepEqual([withdrawal.Receive, withdrawal['Total debit'], withdrawal['Transfer fee']],
      ['49.999 ckUSDC', '50 ckUSDC', '0.001 ckUSDC']);
    await confirm();
    assert.match(await text('status'), /Withdrawal confirmed/);
    assert.equal(posted('withdraw').length, 1);
    const payout = await a('transfer_status', BigInt(posted('withdraw')[0].item.key));
    assert.deepEqual([payout.kind, payout.status, payout.asset, payout.amount, payout.fee, payout.attempts],
      [2, 4, 0, amount - usd.fee, usd.fee, 1]);
    await checkReceipt(usd, payout.block, {from: canisterId, to: alice, key: payout.key,
      amount: payout.amount, created: payout.created, pull: false});
    assert.equal(await usd.balance(alice), usd.initial - wallet - held - usd.fee + payout.amount);
    assert.equal(await usd.balance(bo), usd.initial - otherFree - otherLocked - usd.fee);
    const after = await histories();
    assert.deepEqual(after.slice(1), blocks.slice(1));
    assert.deepEqual(after[0].slice(0, -1), blocks[0]);
    assert.equal(after[0].length, blocks[0].length + 1);
    await audit([older, restoredRow], 0n, amount);
    assert.deepEqual(writes.map(r => r.method),
      ['create_pool', 'create_pool', 'fund_pool', 'return_pool_cash', 'prepare_withdraw', 'execute_transfer']);
    assert.ok(writes.every(row => row.who === principal));
    assert.deepEqual(errors, []);
    const summary = {journey: 'J-14', created: sent('create_pool').length, poolId: String(funded.pool_id),
      lostFundingReplies: lost, browserRestarts: 1, alteredReceipts: altered, staleReviews: 1,
      missingPoolReads: missing, pausedReturn: paused,
      fundingWrites: sent('fund_pool').length, returnWrites: sent('return_pool_cash').length,
      openingOrders: sent('order').length, freeAfter: String(afterFunding.free), funded: String(afterFunding.cash),
      restored: String(restored.free), held: String(restored.held), otherLocked: String(lock.amount + lock.fee),
      netPayout: String(payout.amount), unchangedLedgers: after.length - 1};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser?.close();
  }
}
