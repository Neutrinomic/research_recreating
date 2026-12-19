// D-06. Lose each decision after the installed exchange commits it, before
// the local gateway can store the reply. A cancelled parent alone cannot
// tell a customer whether funds were reserved for a new limit.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, identity, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174', principal = alice.toText();
const cash = 15_000_000n, other = 9_501_000n, locked = 501_000n;
const second = 1_000_000_000n, price = 1_000_000_000n;
const plain = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v));
const utc = ns => new Date(Number(ns / 1_000_000n)).toISOString().replace('T', ' ').replace('Z', ' UTC');
function expect(row, fields) {
  for (const [name, value] of Object.entries(fields)) assert.deepEqual(row[name], value, name);
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const exchange = canisterId.toText();
  const a = (...args) => ctx.callAs(alice, baseline, ...args);
  const b = (...args) => ctx.callAs(bo, baseline, ...args);
  const admin = (...args) => ctx.call(baseline, ...args);
  const writes = [], reads = [], requests = [], errors = [], recovered = [];
  const posted = type => requests.filter(r => r.item.type === type);
  let lostReplies = 0, invalidate = false, invalidReads = 0, browserRestarts = 0, changedTerms = 0;
  const hooks = {};
  // The desk normally advances IC time by elapsed host time. Under load,
  // two Chromium launches consumed the parent's entire 15-second window
  // before the replacement was reviewed. Give each desk clock request one
  // real PocketIC millisecond. Chromium still enforces its own review timer.
  const deskPic = Object.create(pic, {advanceTime: {value: () => pic.advanceTime(1)}});
  const desk = await connect({...ctx, pic: deskPic, async callAs(who, image, method, ...args) {
    const result = await ctx.callAs(who, image, method, ...args);
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push({who: who.toText(), method, args, result});
    if (method === 'replace_with_stage') {
      ++lostReplies;
      throw Error('D-06 simulated loss of a committed decision');
    }
    if (method === 'stage_replacement') reads.push({who: who.toText(), args, result});
    return result;
  }}, hooks);
  assert.equal(desk.stageReplacement, true);
  const [usd, btc] = desk.peers;
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  const publishers = Array.from({length: 9}, (_, i) => identity(40 + i));
  assert.equal(new Set([alice, bo, sender, canisterId, ...publishers].map(p => p.toText())).size, 13);
  assert.equal(await admin('configure_prices', 1n, publishers.map(p => p.toUint8Array())), 0);
  for (const [from, amount] of [[alice, cash], [bo, other]]) {
    const key = 801n, block = await usd.push(from, amount, key);
    await checkReceipt(usd, block, {from, to: canisterId, key, amount});
    assert.equal(await ctx.callAs(from, baseline, 'claim_push', 0, amount, key, block), 0);
  }
  async function bid(call, key, limit) {
    assert.equal(await call('order', 1, key, 0, btc.unit, limit, 0, 0n), 0);
  }
  // The customers share a numeric key. Alice's public book ID is distinct
  // from her private stage sequence. Bo also has a prepared withdrawal.
  await bid(b, 802n, 300_000_000n);
  await bid(a, 802n, 400_000_000n);
  const boOrder = (await b('order_status', [802n]))[0].some.order;
  const parent = (await a('order_status', [802n]))[0].some.order;
  expect(parent, {id: 2n, status: 1, held: 4_004_000n});
  assert.equal(await b('prepare_withdraw', 0, locked - usd.fee, 804n, await nowNs(pic) + 600n * second), 0);
  const lock = await b('transfer_status', 804n);
  assert.deepEqual([lock.status, lock.amount + lock.fee], [1, locked]);
  assert.equal(await a('stage_fok', 1, 803n, 0, btc.unit, 400_000_000n, 1n, await nowNs(pic) + 15n * second), 0);
  const waitingParent = await a('stage_status', 803n);
  expect(waitingParent, {code: 0, status: 1, sequence: 1n, order_id: 0n, reserved: 4_004_000n});
  const blocks = await histories(), start = (await admin('reserve_status', 0)).revision;
  assert.equal(blocks.length, 5);

  async function audit(revision, held, live) {
    const total = cash + other;
    expect(await admin('reserve_status', 0), {valid: true, exact: true, revision, actual: total,
      liabilities: total, floor: total, locked, fees: 0n, unresolved: 0});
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
  await audit(start, 8_008_000n, [802n]);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const slot = 'icrc-desk.replace.' + exchange + '.' + principal;
  let browser, page;
  const el = id => page.locator('#' + id);
  const click = id => el(id).click(), text = id => el(id).innerText();
  const saved = key => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const ready = () => page.waitForFunction(() =>
    !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
  const action = async id => { await click(id); await ready(); };
  const terms = id => page.locator('#' + id + ' dt').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.textContent, el.nextElementSibling.textContent])));
  async function select(name) {
    await el('user').selectOption(name);
    await ready();
  }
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
    }, storageState ? '9007199254741993' : '9007199254740993');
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
        if (invalidate && item.type === 'stageReplaceStatus' && data.receipt?.cancelled) {
          // Keep the correct key and market but pair the receipt with a
          // different parent phase. Recovery must stay pending.
          data.receipt.waiting = !data.receipt.waiting;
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
  async function pending(original) {
    const marker = await saved(slot);
    assert.deepEqual(marker?.item, original);
    assert.deepEqual(await saved(marker.slot), original);
    assert.ok(await el('recovery').isVisible());
    const phase = original.waiting ? 'Waiting sequence ' : 'Order #';
    assert.ok((await text('pending')).includes(phase + original.parentId + ' · Original key ' +
      original.oldKey + ' · New key ' + original.key));
    for (const id of ['reviewStageReplace', 'reviewReplace', 'reviewStage', 'reviewTransfer',
                      'reviewOrder', 'reviewSwap', 'arm', 'reviewBulk'])
      assert.ok(await el(id).isDisabled(), id);
  }
  async function lookup(key) {
    if (!await el('stageDetail').evaluate(n => n.open)) await page.locator('#stageDetail > summary').click();
    await el('stageKey').fill(String(key));
    await action('stageLookup');
    return terms('stageReceipt');
  }
  async function replace(waiting, code, revision) {
    const count = writes.length, extended = waiting;
    const old = waiting ? waitingParent.key : parent.key;
    const id = waiting ? waitingParent.sequence : parent.id;
    if (waiting) {
      expect(await lookup(old), {Status: 'Held', Sequence: String(id), 'Order ID': '—',
        Execution: 'Buy · Staged FOK', 'Still held': '4.004 ckUSDC'});
      await click('stageReplaceParent');
    } else {
      if (!await el('maker').evaluate(n => n.open)) await page.locator('#maker summary').click();
      await el('original').selectOption(String(old));
      await click('stageReplaceResting');
    }
    await el('stageReplace').waitFor({state: 'visible'});
    assert.match(await text('stageReplaceHelp'), /final even if.*back of the queue.*partially/i);
    assert.equal(await el('stageNewDuration').inputValue(), '');
    await el('stageNewQuantity').fill('1');
    const duration = extended ? 30n : 15n;
    await el('stageNewDuration').selectOption(String(duration));
    if (!waiting) {
      // The released hold counts only once. Even with it, 10.996 cannot
      // reserve 11.011. A local warning must leave the parent live.
      await el('stageNewPrice').fill('11');
      await click('reviewStageReplace');
      await page.waitForFunction(() => document.querySelector('#stageReplaceNotice').textContent.includes('10.996 ckUSDC'));
      assert.match(await text('stageReplaceNotice'), /estimated after cancellation.*11\.011 ckUSDC.*shortfall of 0\.015 ckUSDC/i);
      assert.ok(await el('review').isHidden());
      assert.equal(await saved(slot), null);
      assert.deepEqual((await a('order_status', [old]))[0].some.order, parent);
    } else {
      // Simulate an edit to the underlying draft while the review is
      // visible. The old approval must authorize neither set of terms.
      await el('stageNewPrice').fill('9');
      await click('reviewStageReplace');
      await el('review').waitFor({state: 'visible'});
      assert.equal((await terms('terms'))['Maximum price'], '9 ckUSDC');
      await el('stageNewPrice').evaluate(input => { input.value = '10'; });
      await click('confirm');
      await el('review').waitFor({state: 'hidden'});
      assert.match(await text('status'), /Review expired/);
      assert.equal(await saved(slot), null);
      assert.deepEqual(await a('stage_status', old), waitingParent);
    }
    await el('stageNewPrice').fill('10');
    await click('reviewStageReplace');
    await el('review').waitFor({state: 'visible'});
    const t = await terms('terms');
    const key = BigInt(t['New request key']);
    const deadline = BigInt(posted('prices').at(-1).data.mark.now_ns) + duration * second;
    assert.ok(key > BigInt(Number.MAX_SAFE_INTEGER));
    expect(t, {Market: 'ckBTC / ckUSDC', Original: waiting ? 'Waiting · Staged FOK · Sequence 1' : 'Resting · Order #2',
      'Original key': String(old), 'Open at review': 'Buy 1 ckBTC at 4 ckUSDC', 'Original hold': '4.004 ckUSDC',
      'Original expiry': waiting ? utc(waitingParent.deadline_ns) : 'Until cancelled',
      'Deadline from review': extended ? '30 seconds · Stall policy allowed' : '15 seconds · No stall policy',
      Execution: 'Buy · Staged limit', 'Full new quantity': '1 ckBTC', 'Base atoms': String(btc.unit),
      'Maximum price': '10 ckUSDC', 'Maximum fee': '0.01 ckUSDC', 'Partial fills': 'Allowed',
      'Maker fee': '0.05% of gross, rounded down per fill', 'Taker fee': '0.10% of gross, rounded down per fill',
      'Estimated after release': waiting ? '15 ckUSDC' : '10.996 ckUSDC', Reserved: '10.01 ckUSDC',
      'Estimated free after reservation': waiting ? '4.99 ckUSDC' : '0.986 ckUSDC',
      'Pricing epoch': '1', 'Deadline in IC nanoseconds': String(deadline), Expiry: utc(deadline),
      'Account · Alice': principal, Exchange: exchange, 'Request key': String(key)});
    assert.equal(await text('confirm'), extended ? 'Cancel and allow stall policy' : 'Cancel and stage limit');
    const warning = await text('explain');
    for (const rule of [/final even if/i, /loses priority/i, /partial/i, /3 seconds/i, /expiry/i])
      assert.match(warning, rule);
    if (extended) assert.match(t['At 15 seconds'], /customer orders only.*102%.*180 seconds.*refund/i);
    else assert.equal(t['At 15 seconds'], undefined);
    assert.ok(await page.evaluate(() => {
      const details = document.querySelector('#review .reviewDetails');
      const r = document.querySelector('#confirm').getBoundingClientRect();
      return details.scrollWidth <= details.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
        r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }));
    if (code) {
      // Another Alice session reserves funds between review and approval.
      // Even releasing the original hold can no longer fund the full bid.
      await bid(a, 805n, 300_000_000n);
      await audit(start + 1n, 11_011_000n, [802n, 805n]);
    }
    assert.equal(writes.length, count);
    await page.waitForFunction(() => document.activeElement?.id === 'back');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'confirm');
    await page.keyboard.press('Enter');
    await el('review').waitFor({state: 'hidden'});
    await ready();
    const args = [old, id, waiting, key, 1, 0, btc.unit, price, 1n, deadline, extended];
    const receipt = await a('stage_replacement', key);
    assert.ok(receipt.when_ns > 0n && receipt.when_ns < deadline);
    assert.deepEqual({...receipt}, {code, cancelled: true, parked: !code, key, rule: 1, old_key: old,
      parent_id: id, waiting, asset: 1, side: 0, amount: btc.unit, price, epoch: 1n, deadline_ns: deadline,
      extended, sequence: code ? 0n : 2n, revision, when_ns: receipt.when_ns});
    assert.deepEqual(writes.slice(count), [{who: principal, method: 'replace_with_stage', args, result: receipt}]);
    const original = posted('stageReplace')[count].item;
    assert.deepEqual(original, {type: 'stageReplace', user: 'Alice', principal, exchange, oldKey: String(old),
      parentId: String(id), waiting, key: String(key), asset: 1, side: 0, amount: String(btc.unit),
      price: String(price), epoch: '1', deadline: String(deadline), extended});
    await pending(original);
    assert.match(await text('status'), /Staged replacement unconfirmed.*Do not send it again/i);
    expect(await b('stage_replacement', key), {code: 0, key, cancelled: false, parked: false, old_key: 0n,
      parent_id: 0n, amount: 0n, sequence: 0n, revision: 0n});
    assert.deepEqual(await a('order_status', [key]), [null]);
    if (waiting) {
      const age = receipt.when_ns - waitingParent.created_ns;
      assert.ok(age > 3n * second && age < 15n * second && receipt.when_ns < waitingParent.deadline_ns);
      assert.deepEqual({...await a('stage_status', old)}, {...waitingParent, status: 4, final_ns: receipt.when_ns});
    } else {
      expect((await a('order_status', [old]))[0].some.order, {id, status: 3, held: 0n});
      assert.deepEqual(await a('stage_status', 803n), waitingParent);
    }
    const successor = await a('stage_status', key);
    if (code) assert.equal(successor.code, 8);
    else expect(successor, {code: 0, status: 49, key, sequence: receipt.sequence, order_id: 0n, amount: btc.unit,
      price, epoch: 1n, reserved: 10_010_000n, created_ns: receipt.when_ns, deadline_ns: deadline, final_ns: 0n});
    return {original, receipt, args, successor};
  }
  async function check({original, receipt}, bad = false) {
    const count = reads.length, before = writes.length;
    const marker = await saved(slot);
    invalidate = bad;
    await action('check');
    assert.equal(writes.length, before);
    assert.deepEqual(reads.slice(count), [{who: principal, args: [receipt.key], result: receipt}]);
    const {item, data} = posted('stageReplaceStatus').at(-1);
    assert.deepEqual(item, {...original, type: 'stageReplaceStatus'});
    if (bad) {
      assert.equal(invalidReads, 1);
      assert.match(await text('status'), /Staged replacement unconfirmed.*Do not send it again/i);
      await pending(original);
      return;
    }
    expect(data, {code: 0, user: 'Alice', principal, exchange, receipt: plain(receipt)});
    assert.match(await text('status'), receipt.parked ? /Parent cancelled.*Staged limit parked/i :
      /Parent cancelled.*No successor was parked.*Insufficient/i);
    assert.ok((await text('status')).includes('Original key ' + original.oldKey + ' · New key ' + original.key));
    assert.equal(await text('available'), receipt.parked ? '4.99 ckUSDC' : '10.996 ckUSDC');
    assert.equal(await saved(slot), null);
    assert.equal(await saved(marker.slot), null);
    assert.ok(await el('recovery').isHidden());
    recovered.push(receipt);
  }
  async function replay({args, receipt, successor}) {
    // Independent Wire controls. The browser only reads during recovery.
    const change = args.slice();
    change[7] = price + 1n;
    expect(await a('replace_with_stage', ...change), {code: 10, key: receipt.key, cancelled: false,
      parked: false, old_key: 0n, sequence: 0n, revision: 0n});
    ++changedTerms;
    assert.deepEqual(await a('replace_with_stage', ...args), receipt);
    assert.deepEqual(await a('stage_status', receipt.key), successor);
  }
  try {
    await open();
    const first = await replace(false, 6, start + 2n);
    await audit(start + 2n, 7_007_000n, [805n]);
    // A new submission could now be funded. Discard both the browser and
    // the gateway's volatile entry before checking the durable refusal.
    assert.equal(await a('cancel', 805n), 0);
    const state = await page.context().storageState();
    await browser.close();
    assert.equal(hooks.forgetStageReplacement('Alice', first.original.key), true);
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
    await audit(start + 3n, 4_004_000n, []);
    await check(first);
    await replay(first);
    await audit(start + 3n, 4_004_000n, []);
    await pic.advanceTime(4_000);
    await pic.tick();
    await action('refresh');
    const next = await replace(true, 0, start + 4n);
    assert.notEqual(first.original.key, next.original.key);
    await check(next);
    await replay(next);
    expect(await lookup(next.original.key), {Status: 'Held', 'Order ID': '—', Sequence: '2',
      Execution: 'Buy · Staged limit · Stall allowed', 'Still held': '10.01 ckUSDC',
      'Earliest cancellation': utc(next.receipt.when_ns + 3n * second), Expiry: utc(next.receipt.deadline_ns)});
    const final = await audit(start + 4n, 10_010_000n, []);
    // Control the other side of the clock boundary. Bo's short order
    // must expire and refund in the same replica while Alice stays held.
    const deadline = await nowNs(pic) + second;
    assert.equal(await b('stage_fok', 1, 806n, 0, btc.unit, 400_000_000n, 1n, deadline), 0);
    const short = await b('stage_status', 806n);
    expect(short, {code: 0, status: 1, reserved: 4_004_000n, deadline_ns: deadline});
    expect((await b('wallet')).assets[0], {free: 1_993_000n, held: 7_007_000n, locked});
    await pic.advanceTime(1_001);
    await pic.tick();
    assert.equal(await b('settle_stages'), 0);
    const expired = await b('stage_status', 806n);
    assert.ok(expired.final_ns >= deadline);
    assert.deepEqual({...expired}, {...short, status: 5, final_ns: expired.final_ns});
    assert.deepEqual(await a('stage_status', next.receipt.key), next.successor);
    await audit(start + 6n, 10_010_000n, []);
    for (const r of recovered) assert.deepEqual(await a('stage_replacement', r.key), r);
    for (const peer of desk.peers) {
      const fee = peer === usd ? peer.fee : 0n;
      assert.equal(await peer.balance(alice), peer.initial - (peer === usd ? cash : 0n) - fee);
      assert.equal(await peer.balance(bo), peer.initial - (peer === usd ? other : 0n) - fee);
      assert.equal(await peer.reserve(), peer === usd ? cash + other : 0n);
      assert.equal(await peer.actor.icrc1_total_supply(), 2n * (peer.initial - fee));
    }
    // The seeded FOK has no local submission entry. The desk checks its
    // origin once, in addition to the three explicit recovery reads.
    assert.deepEqual(reads.map(r => r.args[0]), [first.receipt.key, first.receipt.key,
      waitingParent.key, next.receipt.key]);
    assert.deepEqual([writes.length, posted('stageReplace').length, posted('stageReplaceStatus').length,
      recovered.length], [2, 2, 3, 2]);
    assert.deepEqual(errors, []);
    const summary = {journey: 'D-06', browserRestarts, replacements: writes.length, lostReplies,
      refused: first.receipt.code, invalidReads, recovered: recovered.length, parked: recovered.filter(r => r.parked).length,
      changedTerms, finalFree: String(final.free), finalHeld: String(final.held),
      otherLocked: String(lock.amount + lock.fee), unchangedLedgers: blocks.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    await browser?.close();
  }
}
