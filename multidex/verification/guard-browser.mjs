// D-06. A fresh ask can turn a legal passive bid into a crossing limit.
// The customer must see and approve the new price test before cancellation.
// Exercise the same desk and actor through the two different committed
// outcomes. Lose both replies and compare every ledger before and after.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, identity} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174';
const BTC = 1, BUY = 0, SELL = 1, S = 1_000_000_000n;
const mark = 1_000_000_000n, edge = 1_050_000_000n, cash = 30_000_000n;
const plain = v => JSON.parse(JSON.stringify(v, (_, x) => typeof x === 'bigint' ? String(x) : x));
function expect(row, fields) {
  for (const [k, v] of Object.entries(fields)) assert.deepEqual(row[k], v, k);
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const scope = {user: 'Alice', principal: alice.toText(), exchange: canisterId.toText()};
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const a = (...cmd) => call(alice, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0, cmd.join(' '));
  const order = async (who, key) => (await call(who, 'order_status', [key]))[0].some.order;
  const writes = [], reads = [], requests = [], errors = [], recovered = [];
  const posted = type => requests.filter(r => r.item.type === type);
  let lostReplies = 0, browserRestarts = 0, invalidReads = 0, invalidate = false;
  const hooks = {};
  // A desk clock request advances PocketIC one millisecond regardless of
  // host load. Chromium still enforces the real approval deadline.
  const deskPic = Object.create(pic, {advanceTime: {value: () => pic.advanceTime(1)}});
  const desk = await connect({...ctx, pic: deskPic, async callAs(who, image, method, ...args) {
    const result = await ctx.callAs(who, image, method, ...args);
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push({who: who.toText(), method, args, result});
    if (method === 'replace_with_stage_guarded' && result.cancelled) {
      ++lostReplies;
      throw Error('Simulated reply loss after a committed guarded replacement');
    }
    if (method === 'guard_evidence') reads.push({who: who.toText(), args, result});
    return result;
  }}, hooks);
  assert.equal(desk.priceGuard, true);
  const [usd, btc] = desk.peers, lot = btc.unit;
  const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));
  assert.equal(new Set([alice, bo, sender, canisterId, ...publishers].map(p => p.toText())).size, 13);
  await ok(sender, 'configure_prices', 1n, publishers.map(p => p.toUint8Array()));
  async function publish(asset, round, level = mark) {
    await ok(sender, 'begin_prices', asset, 1n, round);
    for (let i = 0; i < 5; i++)
      await ok(publishers[i], 'report_price', asset, 1n, round, i, level);
    const m = await a('market_mark', asset);
    expect(m, {epoch: 1n, published: round, price: level, source: 1});
    return m;
  }
  const first = await publish(BTC, 1n);
  for (let asset = 2; asset <= 4; asset++) await publish(asset, 1n, BigInt(asset) * mark);
  await ok(sender, 'enable_test_price_guard', 1n);
  for (const [from, p, amount] of [[alice, usd, cash], [bo, btc, lot]]) {
    const key = 801n, block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    await ok(from, 'claim_push', p.asset, amount, key, block);
  }
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  const blocks = await histories();
  assert.equal(blocks.length, 5);
  await ok(alice, 'order', BTC, 802n, BUY, lot, 400_000_000n, 0, 0n);
  await ok(alice, 'order', BTC, 803n, BUY, lot, 500_000_000n, 0, 0n);
  const parent = await order(alice, 802n), next = await order(alice, 803n);
  expect(parent, {id: 1n, status: 1, held: 4_004_000n});
  expect(next, {id: 2n, status: 1, held: 5_005_000n});
  const start = (await a('account_snapshot')).revision;
  async function audit(revision, held, ask, filled = false) {
    const mine = await a('account_snapshot'), theirs = await call(bo, 'account_snapshot');
    const buyer = filled ? cash - 10_010_000n : cash, seller = filled ? 9_995_000n : 0n;
    for (const [who, snap, quote, base] of [
      [alice, mine, [buyer - held, held], [filled ? lot : 0n, 0n]],
      [bo, theirs, [seller, 0n], [ask || filled ? 0n : lot, ask ? lot : 0n]]
    ]) {
      assert.equal(snap.revision, revision);
      assert.deepEqual([...snap.owner], [...who.toUint8Array()]);
      assert.deepEqual(snap.wallet.wallet.assets.map(r => [r.free, r.held, r.locked]),
        [[...quote, 0n], [...base, 0n], ...Array(3).fill([0n, 0n, 0n])]);
      const maker = who === bo;
      assert.deepEqual(snap.markets.flatMap(m => m.fills.map(f => [f.maker, f.amount, f.price, f.fee])),
        filled ? [[maker, lot, mark, maker ? 5_000n : 10_000n]] : []);
    }
    for (const p of desk.peers) {
      const total = p === usd ? cash : p === btc ? lot : 0n;
      const r = await ctx.call(baseline, 'reserve_status', p.asset);
      expect(r, {revision, valid: true, exact: true, actual: total, liabilities: total, floor: total,
        fees: p === usd ? cash - buyer - seller : 0n, locked: 0n, unresolved: 0});
      assert.equal(await p.reserve(), total);
      assert.equal(await p.balance(alice), p.initial - (p === usd ? cash + p.fee : 0n));
      assert.equal(await p.balance(bo), p.initial - (p === btc ? lot + p.fee : 0n));
      assert.equal(await p.actor.icrc1_total_supply(), 2n * p.initial - (total ? p.fee : 0n));
    }
    assert.deepEqual(await histories(), blocks);
    return mine.wallet.wallet.assets;
  }
  await audit(start, 9_009_000n, false);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const slot = 'icrc-desk.replace.' + scope.exchange + '.' + scope.principal;
  let browser, page;
  const el = id => page.locator('#' + id);
  const click = id => el(id).click(), text = id => el(id).innerText();
  const saved = key => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const ready = () => page.waitForFunction(() =>
    !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
  const action = async id => { await click(id); await ready(); };
  const terms = id => page.locator('#' + id + ' dt').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.textContent, el.nextElementSibling.textContent])));
  async function open(storageState) {
    browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
      args: ['--disable-dev-shm-usage', '--disable-background-networking']});
    page = await browser.newPage({storageState, viewport: storageState ?
      {width: 1280, height: 800} : {width: 320, height: 568}});
    page.setDefaultTimeout(15_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(start => {
      const random = crypto.getRandomValues.bind(crypto);
      let next = BigInt(start);
      crypto.getRandomValues = b => b instanceof BigUint64Array && b.length === 1 ? b.fill(next++) : random(b);
      window.reviews = 0;
      const show = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function () {
        if (this.id === 'review') ++window.reviews;
        return show.call(this);
      };
    }, storageState ? '9007199254741993' : '9007199254740993');
    await page.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url());
      if (url.origin !== origin) {
        errors.push('Unexpected request outside the local desk');
        return r.abort();
      }
      const item = req.postDataJSON();
      const reply = await route(desk, origin, {url: req.url(), method: req.method(),
        headers: req.headers(), body: req.postData()});
      const lost = item?.type === 'stageReplace' && writes.at(-1)?.result.cancelled;
      if (reply.status !== (lost ? 503 : 200) && url.pathname !== '/favicon.ico')
        errors.push([url.pathname, item?.type, reply.status]);
      if (item) {
        const data = JSON.parse(reply.body);
        if (invalidate && item.type === 'stageReplaceStatus' && data.evidence) {
          // The recorded cancellation and key match. A single tick of
          // mismatch in the old best ask must still keep the request open.
          data.evidence.touch = String(BigInt(data.evidence.touch) + 1n);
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
    await el('user').selectOption(scope.user);
    await ready();
    assert.ok(await el('priceGuard').isVisible());
    assert.match(await text('priceGuard'), storageState ?
      /Price guard on.*Fresh price unavailable.*Direct cancellation remains available/i :
      /Price guard on.*Local test only.*1 USD = 1 ckUSDC.*10 ckUSDC.*5% when crossing/i);
    if (storageState) ++browserRestarts;
  }

  const guard = price => posted('priceGuard').findLast(r => r.item.price === String(price));
  async function draft(old, price) {
    if (!await el('maker').evaluate(n => n.open)) await page.locator('#maker summary').click();
    await el('original').selectOption(String(old.key));
    await click('stageReplaceResting');
    await el('stageReplace').waitFor({state: 'visible'});
    await el('stageNewQuantity').fill('1');
    await el('stageNewDuration').selectOption('15');
    await el('stageNewPrice').fill(price === edge ? '10.5' : '10.50000001');
    await click('reviewStageReplace');
  }
  async function review(old, price, publication, touch, code) {
    const count = writes.length, before = posted('priceGuard').length;
    await draft(old, price);
    await el('review').waitFor({state: 'visible'});
    const {item, data: q} = guard(price);
    assert.ok(posted('priceGuard').length > before);
    assert.deepEqual(item, {type: 'priceGuard', user: 'Alice', asset: BTC, side: BUY, price: String(price)});
    const round = publication.published, now = BigInt(q.now_ns), age = now - publication.observed_ns;
    assert.ok(age >= 0n && age <= 180n * S);
    const quote = {code, rule: 2, asset: BTC, side: BUY, price, epoch: 1n, round, mark, touch,
      observed_ns: publication.observed_ns, applied_ns: publication.applied_ns,
      source: 1, now_ns: now, conversion: 1};
    assert.deepEqual(q, plain(quote));
    const t = await terms('terms'), key = BigInt(t['New request key']);
    const deadline = BigInt(t['Deadline in IC nanoseconds']);
    const ageText = (age / S) + '.' + String(age % S).padStart(9, '0');
    assert.equal(deadline, BigInt(posted('prices').at(-1).data.mark.now_ns) + 15n * S);
    assert.ok(key > BigInt(Number.MAX_SAFE_INTEGER));
    expect(t, {Market: 'ckBTC / ckUSDC', Original: 'Resting · Order #' + old.id,
      'Original key': String(old.key), 'Full new quantity': '1 ckBTC', 'Base atoms': String(lot),
      'Maximum price': price === edge ? '10.5 ckUSDC' : '10.50000001 ckUSDC',
      'Account · Alice': scope.principal, Exchange: scope.exchange, 'Request key': String(key),
      'Price guard': 'Rule 2 · Local test only · 1 USD = 1 ckUSDC',
      Publication: 'Primary · Epoch 1 · Round ' + round + ' · ' + ageText.replace(/\.?0+$/, '') + ' s old at review',
      'Reference mark': '10 ckUSDC',
      'Best opposite': touch ? 'Ask 10 ckUSDC · Crosses' : 'None · Does not cross',
      'Allowed range': touch ? '9.5 ckUSDC to 10.5 ckUSDC inclusive · Within 5% of mark' :
        '0.1 ckUSDC to 1000 ckUSDC inclusive · 1% to 100 times mark',
      'Guard result': code ? 'Crossing limit outside 5% of the mark. Review a new limit.' :
        'Limit accepted at review. Execution prices can differ from the mark.'});
    assert.match(t['If terms change'], /stops replacement before cancellation/i);
    if (code) {
      assert.equal(t.Reserved, undefined);
      assert.equal(t['Estimated free after reservation'], undefined);
    } else assert.equal(t.Reserved, price === edge ? '10.5105 ckUSDC' : '10.510502 ckUSDC');
    assert.equal(await text('heading'), code ? 'Cancel without a new order?' : 'Cancel and stage a new limit?');
    assert.equal(await text('confirm'), code ? 'Submit replacement' : 'Cancel and stage limit');
    assert.ok(await page.evaluate(() => {
      const details = document.querySelector('#review .reviewDetails');
      const r = document.querySelector('#confirm').getBoundingClientRect();
      return details.scrollWidth <= details.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
        r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }));
    assert.equal(writes.length, count);
    assert.equal(await saved(slot), null);
    assert.deepEqual(await order(alice, old.key), old);
    const request = {type: 'stageReplace', ...scope, oldKey: String(old.key), parentId: String(old.id),
      waiting: false, key: String(key), asset: BTC, side: BUY, amount: String(lot), price: String(price),
      epoch: '1', deadline: String(deadline), extended: false, rule: 2, conversion: 1,
      round: String(round), mark: String(mark), touch: String(touch)};
    return {request, quote, key, deadline, old};
  }
  async function confirm({request, quote, key, deadline, old}) {
    const count = writes.length;
    await page.waitForFunction(() => document.activeElement?.id === 'back');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'confirm');
    await page.keyboard.press('Enter');
    await el('review').waitFor({state: 'hidden'});
    await ready();
    const args = [old.key, old.id, false, key, BTC, BUY, lot, quote.price, 1n, deadline, false,
      quote.round, mark, quote.touch];
    assert.deepEqual(posted('stageReplace').at(-1).item, request);
    assert.equal(writes.length, count + 1);
    expect(writes[count], {who: scope.principal, method: 'replace_with_stage_guarded', args});
    return writes[count].result;
  }
  async function pending(request) {
    const marker = await saved(slot);
    assert.deepEqual(marker?.item, request);
    assert.deepEqual(await saved(marker.slot), request);
    assert.ok(await el('recovery').isVisible());
    assert.ok((await text('pending')).includes('Original key ' + request.oldKey + ' · New key ' + request.key));
    for (const id of ['reviewStageReplace', 'reviewReplace', 'reviewStage', 'reviewOrder', 'reviewSwap'])
      assert.ok(await el(id).isDisabled(), id);
    return marker;
  }
  async function commit(reviewed, revision) {
    const {quote, key, old, deadline, request} = reviewed;
    const {code, price} = quote, receipt = await confirm(reviewed);
    assert.ok(receipt.when_ns >= quote.now_ns && receipt.when_ns < deadline);
    assert.deepEqual({...receipt}, {code, cancelled: true, parked: !code, key, rule: 2, old_key: old.key,
      parent_id: old.id, waiting: false, asset: BTC, side: BUY, amount: lot, price, epoch: 1n,
      deadline_ns: deadline, extended: false, sequence: code ? 0n : 1n, revision, when_ns: receipt.when_ns});
    assert.deepEqual(await a('stage_replacement', key), receipt);
    assert.deepEqual({...await order(alice, old.key)}, {...old, status: 3, held: 0n});
    const evidence = await a('guard_evidence', key);
    assert.deepEqual({...evidence}, {...quote, now_ns: receipt.when_ns});
    expect(await call(bo, 'guard_evidence', key), {rule: 0, mark: 0n, round: 0n, touch: 0n});
    expect(await call(bo, 'stage_replacement', key), {cancelled: false, parked: false, revision: 0n});
    assert.deepEqual(await a('order_status', [key]), [null]);
    const staged = await a('stage_status', key);
    if (code) assert.equal(staged.code, 8);
    else expect(staged, {code: 0, status: 17, sequence: 1n, order_id: 0n, price, amount: lot,
      reserved: 10_510_500n, created_ns: receipt.when_ns, deadline_ns: deadline});
    assert.match(await text('status'), /Staged replacement unconfirmed.*Do not send it again/i);
    await pending(request);
    return {request, receipt, evidence};
  }
  async function recover({request, receipt, evidence}, bad = false) {
    const count = writes.length, before = reads.length;
    const marker = await pending(request);
    invalidate = bad;
    await action('check');
    assert.equal(writes.length, count);
    assert.deepEqual(reads.slice(before), [{who: scope.principal, args: [receipt.key], result: evidence}]);
    const {item, data} = posted('stageReplaceStatus').at(-1);
    assert.deepEqual(item, {...request, type: 'stageReplaceStatus'});
    expect(data, {code: 0, ...scope, receipt: plain(receipt)});
    if (bad) {
      assert.equal(invalidReads, 1);
      assert.match(await text('status'), /Staged replacement unconfirmed.*Do not send it again/i);
      await pending(request);
      return;
    }
    assert.deepEqual(data.evidence, plain(evidence));
    assert.match(await text('status'), receipt.parked ?
      /Parent cancelled.*Staged limit parked.*current status is filled/i :
      /Parent cancelled.*No successor was parked.*Crossing limit outside 5%/i);
    assert.ok((await text('status')).includes('Original key ' + request.oldKey + ' · New key ' + request.key));
    assert.equal(await text('available'), receipt.parked ? '19.99 ckUSDC' : '24.995 ckUSDC');
    assert.equal(await saved(slot), null);
    assert.equal(await saved(marker.slot), null);
    assert.ok(await el('recovery').isHidden());
    recovered.push(receipt);
  }

  try {
    await open();
    // In a passive book the wide rule permits 10.50000001. A new ask
    // turns this into a crossing bid before the customer presses Enter.
    const passive = await review(parent, edge + 1n, first, 0n, 0);
    await ok(bo, 'order', BTC, parent.key, SELL, lot, mark, 0, 0n);
    const ask = await order(bo, parent.key);
    expect(ask, {id: 3n, held: lot, status: 1, price: mark});
    const rejected = await confirm(passive);
    expect(rejected, {code: 23, key: passive.key, cancelled: false, parked: false, revision: 0n});
    assert.match(await text('status'), /refused before cancellation.*Price review changed/i);
    assert.deepEqual(await order(alice, parent.key), parent);
    expect(await a('stage_replacement', passive.key), {code: 0, cancelled: false, revision: 0n});
    expect(await a('guard_evidence', passive.key), {rule: 0, mark: 0n});
    assert.equal(await saved(slot), null);
    await audit(start + 1n, 9_009_000n, true);

    // Re-review shows the narrower range. An explicit approval at one
    // tick above that range must return only the parent's reservation.
    const crossed = await review(parent, edge + 1n, first, mark, 26);
    assert.notEqual(crossed.key, passive.key);
    assert.match(await text('explain'), /no successor will be parked/i);
    const refused = await commit(crossed, start + 2n);
    assert.deepEqual(await order(bo, parent.key), ask);
    await audit(start + 2n, 5_005_000n, true);

    // Neither volatile reply state nor a new publication is needed to
    // recover a decision. A stale live mark must not erase the old one.
    assert.equal(await page.evaluate(() => window.reviews), 2);
    const state = await page.context().storageState();
    await browser.close();
    assert.equal(hooks.forgetStageReplacement('Alice', refused.request.key), true);
    desk.session = randomUUID();
    await pic.advanceTime(181_000);
    await pic.tick();
    await open(state);
    await recover(refused, true);
    await recover(refused);
    assert.deepEqual(await order(alice, next.key), next);
    await audit(start + 2n, 5_005_000n, true);

    await draft(next, edge);
    await page.waitForFunction(() => document.querySelector('#stageReplaceNotice').textContent.includes('Fresh price unavailable'));
    assert.match(await text('stageReplaceNotice'), /Direct cancellation remains available/i);
    const stale = guard(edge).data;
    expect(stale, {code: 22, rule: 2, conversion: 1});
    assert.equal(await page.evaluate(() => window.reviews), 0);
    assert.equal(await saved(slot), null);
    assert.equal(writes.length, 2);
    assert.deepEqual(await order(alice, next.key), next);
    await audit(start + 2n, 5_005_000n, true);

    // Refresh the BTC mark. At exactly 5% the full reservation succeeds.
    // Wait for the next accepted round before reading the lost outcome.
    const second = await publish(BTC, 2n);
    await action('refresh');
    const accepted = await review(next, edge, second, mark, 0);
    assert.equal(await page.evaluate(() => window.reviews), 1);
    const parked = await commit(accepted, start + 3n);
    await audit(start + 3n, 10_510_500n, true);
    await pic.advanceTime(1_100);
    const releaseMark = 1_010_000_000n;
    await publish(BTC, 3n, releaseMark);
    await ok(bo, 'settle_stages');
    const released = await a('stage_status', accepted.key);
    expect(released, {status: 18, source: 1, order_id: 4n, round: 3n, mark: releaseMark,
      amount: lot, price: edge, reserved: 10_510_500n, gross: 10_000_000n, fee: 10_000n});
    assert.ok(released.dispatch_ns > parked.receipt.when_ns && released.final_ns < released.deadline_ns);
    expect(await order(alice, accepted.key), {id: 4n, status: 2, filled: lot, held: 0n, fee: 10_000n});
    expect(await order(bo, parent.key), {id: 3n, status: 2, filled: lot, held: 0n, fee: 5_000n});
    await recover(parked);
    expect(await terms('stageReceipt'), {Status: 'Filled', Round: '#3', Source: 'Primary', 'Order ID': '#4',
      'Test indication': '10.1 USD', 'Maximum price': '10.5 ckUSDC', Filled: '1 ckBTC',
      Reserved: '10.5105 ckUSDC', 'Still held': '0 ckUSDC', 'Released reserve': '0.5005 ckUSDC',
      Spent: '10.01 ckUSDC', Received: '1 ckBTC', 'Total fee': '0.01 ckUSDC'});
    for (const {receipt, evidence} of [refused, parked]) {
      assert.deepEqual(await a('stage_replacement', receipt.key), receipt);
      assert.deepEqual(await a('guard_evidence', receipt.key), evidence);
    }
    const [quote, base] = await audit(start + 4n, 0n, false, true);
    assert.deepEqual([writes.length, posted('stageReplace').length, posted('stageReplaceStatus').length,
      lostReplies, recovered.length], [3, 3, 3, 2, 2]);
    assert.deepEqual(errors, []);
    const summary = {journey: 'D-06', rule: parked.receipt.rule, conversion: parked.evidence.conversion,
      reviews: writes.length, changedTouch: rejected.code, refused: refused.receipt.code, stale: stale.code,
      parked: recovered.filter(r => r.parked).length, lostReplies, browserRestarts, invalidReads,
      recovered: recovered.length, finalFree: String(quote.free), filled: String(base.free),
      fees: String(released.fee + (await order(bo, parent.key)).fee), unchangedLedgers: blocks.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser?.close();
  }
}
