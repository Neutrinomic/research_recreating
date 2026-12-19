// D-06. Review a released sell whose ticket contains both taker and maker
// proceeds. A later fill can reduce the base available at cancellation.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect, route} from '../exchange/test/desk.mjs';
import {alice, bo, checkReceipt, identity, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const origin = 'http://127.0.0.1:4174', old = 802n, cash = 12_000_000n;
const BTC = 1, BUY = 0, SELL = 1, S = 1_000_000_000n, price = 1_000_000_000n;
const plain = v => JSON.parse(JSON.stringify(v, (_, x) => typeof x === 'bigint' ? String(x) : x));
function expect(row, fields) {
  for (const [k, v] of Object.entries(fields)) assert.deepEqual(row[k], v, k);
}

export async function seed(ctx) {
  const {baseline, canisterId, sender, pic} = ctx;
  const scope = {user: 'Alice', principal: alice.toText(), exchange: canisterId.toText()};
  const call = (who, ...cmd) => ctx.callAs(who, baseline, ...cmd);
  const ok = async (who, ...cmd) => assert.equal(await call(who, ...cmd), 0, cmd.join(' '));
  const order = async who => (await call(who, 'order_status', [old]))[0].some.order;
  const writes = [], reads = [], requests = [], errors = [];
  // One PocketIC millisecond per desk clock advance keeps the short staged
  // deadline reproducible under host load. Chromium's own timer stays live.
  const deskPic = Object.create(pic, {advanceTime: {value: () => pic.advanceTime(1)}});
  const desk = await connect({...ctx, pic: deskPic, async callAs(who, image, method, ...args) {
    const result = await ctx.callAs(who, image, method, ...args);
    if (method === 'stage_detail') reads.push({who: who.toText(), args, result});
    if (image.wire[method].mode === 'update' &&
        !['configure', 'open_profile', 'save_preferences'].includes(method))
      writes.push({who: who.toText(), method, args, result});
    return result;
  }});
  assert.equal(desk.stageReplacement, true);
  const [usd, btc] = desk.peers, lot = btc.unit, quarter = lot / 4n;
  const reporters = Array.from({length: 9}, (_, i) => identity(40 + i));
  assert.equal(new Set([alice, bo, sender, canisterId, ...reporters].map(p => p.toText())).size, 13);
  await ok(sender, 'configure_prices', 1n, reporters.map(p => p.toUint8Array()));
  for (const [from, p, amount] of [[alice, btc, lot], [bo, usd, cash]]) {
    const key = 801n, block = await p.push(from, amount, key);
    await checkReceipt(p, block, {from, to: canisterId, amount, key, pull: false});
    await ok(from, 'claim_push', p.asset, amount, key, block);
  }
  const histories = () => Promise.all(desk.peers.map(p => p.blocks()));
  const blocks = await histories();
  assert.equal(blocks.length, 5);
  // Same owner-scoped key for the counterparty. One quarter crosses at
  // release. The second quarter executes against the newly resting ask.
  await ok(bo, 'order', BTC, old, BUY, quarter, price, 0, 0n);
  assert.equal((await ctx.call(baseline, 'set_dispatch_paused', true)).paused, true);
  const expiry = await nowNs(pic) + 15n * S;
  await ok(alice, 'stage_limit', BTC, old, SELL, lot, price, 1n, expiry);
  await pic.advanceTime(1_000);
  await ok(sender, 'begin_prices', BTC, 1n, 1n);
  for (let i = 0; i < 5; i++) await ok(reporters[i], 'report_price', BTC, 1n, 1n, i, price);
  await ok(bo, 'settle_stages');
  assert.equal((await ctx.call(baseline, 'set_dispatch_paused', false)).paused, false);
  await ok(bo, 'order', BTC, 803n, BUY, quarter, price, 1, 0n);
  const original = await call(alice, 'stage_detail', old);
  const {receipt: stage, order: {some: parent}} = original;
  expect(stage, {code: 0, status: 18, side: SELL, key: old, amount: lot, reserved: lot, sequence: 1n,
    order_id: 2n, gross: 2_500_000n, fee: 2_500n, deadline_ns: expiry});
  expect(parent, {id: 2n, key: old, status: 1, filled: lot / 2n, held: lot / 2n,
    remaining: lot / 2n, gross: 5_000_000n, fee: 3_750n});
  const buyer = await order(bo);
  expect(buyer, {id: 1n, key: old, status: 2, side: BUY, filled: quarter, fee: 1_250n});
  const start = (await call(alice, 'account_snapshot')).revision;
  async function audit(revision, sold, free) {
    const sellerFee = sold === lot / 2n ? 3_750n : 4_250n;
    const buyerFee = sold === lot / 2n ? 3_750n : 4_750n;
    const gross = sold * 10_000_000n / lot;
    const mine = await call(alice, 'account_snapshot'), theirs = await call(bo, 'account_snapshot');
    for (const [who, snap, quote, base, held] of [
      [alice, mine, gross - sellerFee, free, lot - sold - free],
      [bo, theirs, cash - gross - buyerFee, sold, 0n]
    ]) {
      assert.equal(snap.revision, revision);
      assert.deepEqual([...snap.owner], [...who.toUint8Array()]);
      assert.deepEqual(snap.wallet.wallet.assets.map(a => [a.free, a.held, a.locked]),
        [[quote, 0n, 0n], [base, held, 0n], ...Array(3).fill([0n, 0n, 0n])]);
    }
    const fills = [[1n, false, quarter, 2_500n], [2n, true, quarter, 1_250n]];
    if (sold > lot / 2n) fills.push([3n, true, lot / 10n, 500n]);
    assert.deepEqual(mine.markets[0].fills.map(f => [f.id, f.maker, f.amount, f.fee]), fills);
    assert.deepEqual(await order(bo), buyer);
    assert.equal((await call(bo, 'stage_status', old)).code, 8);
    assert.deepEqual(await call(alice, 'stage_status', old), stage);
    for (const p of desk.peers) {
      const total = p === usd ? cash : p === btc ? lot : 0n;
      const r = await ctx.call(baseline, 'reserve_status', p.asset);
      expect(r, {revision, valid: true, exact: true, actual: total, liabilities: total, floor: total,
        fees: p === usd ? sellerFee + buyerFee : 0n, locked: 0n, unresolved: 0});
      assert.equal(await p.reserve(), total);
      assert.equal(await p.balance(alice), p.initial - (p === btc ? lot + p.fee : 0n));
      assert.equal(await p.balance(bo), p.initial - (p === usd ? cash + p.fee : 0n));
      assert.equal(await p.actor.icrc1_total_supply(), 2n * p.initial - (total ? p.fee : 0n));
    }
    assert.deepEqual(await histories(), blocks);
    return {mine, theirs};
  }
  await audit(start, lot / 2n, 0n);

  const chromium = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core').chromium;
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-dev-shm-usage', '--disable-background-networking']});
  const hold = Promise.withResolvers();
  let parentReads = 0, blockedReviews = 0, feeMismatchAtoms = 0;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', e => errors.push(e.message));
    const el = id => page.locator('#' + id);
    const click = id => el(id).click();
    const ready = () => page.waitForFunction(() =>
      !document.querySelector('#refresh').disabled && !document.querySelector('#desk').hidden);
    const posted = type => requests.filter(r => r.item.type === type);
    const saved = () => page.evaluate(slot => localStorage.getItem(slot),
      'icrc-desk.replace.' + scope.exchange + '.' + scope.principal);
    await page.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url());
      if (url.origin !== origin) return r.abort();
      const item = req.postDataJSON();
      const reply = await route(desk, origin, {url: req.url(), method: req.method(),
        headers: req.headers(), body: req.postData()});
      if (reply.status !== 200 && url.pathname !== '/favicon.ico') errors.push([item?.type, reply.status]);
      if (item) {
        const data = JSON.parse(reply.body);
        if (item.type === 'stageReplaceParent') {
          ++parentReads;
          if (parentReads === 1) {
            // The aggregate fee still matches the selected book row.
            // Reducing the release fee by one atom implies a later maker
            // fee of 1,251 on 2,500,000, over the permitted 5 bps.
            const changed = String(BigInt(data.stage.fee) - 1n);
            feeMismatchAtoms = Number(BigInt(data.stage.fee) - BigInt(changed));
            reply.body = JSON.stringify({...data, stage: {...data.stage, fee: changed}});
          } else await hold.promise;
        }
        requests.push({item, data});
      }
      await r.fulfill(reply);
    });
    await page.goto(origin + '/#markets/ckBTC-ckUSDC');
    await page.waitForFunction(() => !document.querySelector('#public').hidden && !document.querySelector('#user').value);
    await el('user').selectOption('Alice');
    await ready();
    await page.evaluate(() => {
      window.reviewOpenings = 0;
      const observer = new MutationObserver(records => {
        for (const r of records) if (r.oldValue === null) window.reviewOpenings++;
      });
      observer.observe(document.querySelector('#review'), {attributeFilter: ['open'], attributeOldValue: true});
    });
    if (!await el('maker').evaluate(n => n.open)) await page.locator('#maker summary').click();
    await el('original').selectOption(String(old));
    await click('stageReplaceResting');
    await el('stageReplace').waitFor({state: 'visible'});
    assert.match(await el('stageOriginal').innerText(), /Resting · Order #2.*Sell 0\.5 ckBTC.*Held 0\.5 ckBTC/);
    await el('stageNewDuration').selectOption('15');
    await el('stageNewPrice').fill('12');
    await el('stageNewQuantity').fill('0.3');
    const before = reads.length;
    const linked = {who: scope.principal, args: [old], result: original};
    const expected = {item: {type: 'stageReplaceParent', user: 'Alice', key: String(old)},
      data: {...scope, key: String(old), stage: plain({...stage, order: parent})}};
    await click('reviewStageReplace');
    await page.waitForFunction(() => document.querySelector('#stageReplaceNotice').textContent.includes('mismatched staged order'));
    assert.equal(await page.evaluate(() => window.reviewOpenings), 0);
    assert.deepEqual(reads.slice(before), [linked]);
    assert.deepEqual(posted('stageReplaceParent'), [expected]);
    assert.equal(feeMismatchAtoms, 1);
    assert.deepEqual([writes.length, posted('stageReplace').length, await saved()], [0, 0, null]);
    assert.deepEqual(await call(alice, 'stage_detail', old), original);
    await audit(start, lot / 2n, 0n);
    ++blockedReviews;

    // Let the price reply arrive but withhold the valid linked sale. Until
    // both arrive there must never have been a confirmation, even briefly.
    const priced = page.waitForResponse(r => r.request().postDataJSON()?.type === 'prices');
    const linkedRequest = page.waitForRequest(r => r.postDataJSON()?.type === 'stageReplaceParent');
    await click('reviewStageReplace');
    await linkedRequest;
    await (await priced).finished();
    assert.equal(await page.evaluate(() => window.reviewOpenings), 0);
    assert.ok(await el('reviewStageReplace').isDisabled());
    assert.equal(await saved(), null);
    hold.resolve();
    await el('review').waitFor({state: 'visible'});
    assert.deepEqual(reads.slice(before), [linked, linked]);
    assert.deepEqual(posted('stageReplaceParent'), [expected, expected]);
    assert.equal(await page.evaluate(() => window.reviewOpenings), 1);
    const terms = await page.locator('#terms dt').evaluateAll(nodes =>
      Object.fromEntries(nodes.map(n => [n.textContent, n.nextElementSibling.textContent])));
    const key = BigInt(terms['New request key']);
    const deadline = BigInt(posted('prices').at(-1).data.mark.now_ns) + 15n * S;
    expect(terms, {Original: 'Resting · Order #2', 'Original key': String(old),
      'Open at review': 'Sell 0.5 ckBTC at 10 ckUSDC', 'Original hold': '0.5 ckBTC',
      Execution: 'Sell · Staged limit', 'Full new quantity': '0.3 ckBTC', 'Minimum price': '12 ckUSDC',
      'Maximum fee': '0.10% of sale proceeds', 'Estimated after release': '0.5 ckBTC',
      'Estimated free after reservation': '0.2 ckBTC', Reserved: '0.3 ckBTC',
      'Pricing epoch': '1', 'Deadline in IC nanoseconds': String(deadline),
      'Account · Alice': scope.principal, Exchange: scope.exchange});
    assert.match(await el('explain').innerText(), /Earlier fills stand.*only the open remainder/i);
    assert.deepEqual([writes.length, posted('stageReplace').length], [0, 0]);

    // The customer's estimate is already out of date by approval time.
    await ok(bo, 'order', BTC, 804n, BUY, lot / 10n, price, 1, 0n);
    const live = await order(alice);
    expect(live, {id: parent.id, held: 40_000_000n, remaining: 40_000_000n, filled: 60_000_000n,
      fee: 4_250n, gross: 6_000_000n, status: 1});
    const peer = await call(bo, 'account_snapshot');
    await click('confirm');
    await el('review').waitFor({state: 'hidden'});
    await ready();
    assert.match(await el('status').innerText(), /Parent cancelled.*Staged limit parked/i);
    assert.equal(await saved(), null);
    const args = [old, parent.id, false, key, BTC, SELL, 30_000_000n, 12n * lot, 1n, deadline, false];
    const decision = await call(alice, 'stage_replacement', key);
    assert.deepEqual({...decision}, {code: 0, rule: 1, cancelled: true, parked: true, key, old_key: old,
      parent_id: parent.id, waiting: false, asset: BTC, side: SELL, amount: 30_000_000n, price: 12n * lot,
      epoch: 1n, deadline_ns: deadline, extended: false, revision: start + 2n, sequence: 2n, when_ns: decision.when_ns});
    assert.deepEqual(writes, [{who: scope.principal, method: 'replace_with_stage', args, result: decision}]);
    assert.equal(posted('stageReplace').length, 1);
    assert.deepEqual({...await order(alice)}, {...live, status: 3, held: 0n});
    expect(await call(alice, 'stage_status', key), {status: 17, sequence: 2n, order_id: 0n,
      reserved: 30_000_000n, created_ns: decision.when_ns, deadline_ns: deadline});
    assert.deepEqual(await call(alice, 'order_status', [key]), [null]);
    expect(await call(bo, 'stage_replacement', key), {code: 0, cancelled: false, parked: false, parent_id: 0n});
    assert.equal((await call(bo, 'stage_status', key)).code, 8);
    const {mine, theirs} = await audit(start + 2n, live.filled, 10_000_000n);
    assert.deepEqual(theirs.markets, peer.markets);
    assert.deepEqual(theirs.wallet.wallet.assets, peer.wallet.wallet.assets);
    const [quote, base] = mine.wallet.wallet.assets;
    assert.equal(base.free + base.held, live.remaining);
    assert.deepEqual(errors, []);
    const summary = {journey: 'D-06', parentReads, feeMismatchAtoms, blockedReviews, replacements: writes.length,
      reviewedBase: String(parent.held), releasedBase: String(live.held), finalFree: String(base.free),
      finalHeld: String(base.held), sellerProceeds: String(quote.free), unchangedLedgers: blocks.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    hold.resolve();
    await browser.close();
  }
}
