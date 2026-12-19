// D-02. Run on the signed-out public book. Guide navigation uses only fragments.
import assert from 'node:assert/strict';
import {topics} from './guide.mjs';

export async function verifyGuide({page, click, fill, read, calls}) {
  const desktop = page.viewportSize();
  const initial = new URL(page.url()).hash;
  assert.equal(initial, '#markets/ckBTC-ckUSDC');
  assert.ok(await page.locator('#public').isVisible());
  assert.equal(await page.locator('dialog[open]').count(), 0);
  const guide = page.getByRole('dialog', {name: 'Desk guide'});
  const menu = guide.getByRole('combobox', {name: 'Choose a topic'});
  const index = guide.locator('#guideIndex');
  const count = calls.length;
  const requests = [];
  const record = request => requests.push(request.method() + ' ' + new URL(request.url()).pathname);

  async function topic(slug, hash = '#docs/' + slug) {
    const {title} = topics.find(t => t.slug === slug);
    await page.waitForFunction(({title, hash}) => {
      const heading = document.getElementById('guideTopic');
      return location.hash === hash && heading?.textContent === title && document.activeElement === heading;
    }, {title, hash});
    assert.equal(await read('guideTopic'), title);
    assert.equal(await index.locator('[aria-current="page"]').getAttribute('href'), '#docs/' + slug);
    assert.ok(await guide.evaluate(el => [document.documentElement, el, el.querySelector('.guide-body')]
      .every(node => node.scrollWidth <= node.clientWidth)), 'Horizontal overflow on ' + slug);
  }
  async function closed(opener) {
    await page.waitForFunction(({initial, opener}) => location.hash === initial &&
      !document.querySelector('dialog[open]') && document.activeElement?.id === opener, {initial, opener});
    assert.ok(await page.locator('#public').isVisible());
    assert.ok(await page.locator('#desk').isHidden());
    assert.equal(await page.locator('#market').inputValue(), '1');
  }

  page.on('request', record);
  try {
    await click('guide');
    await topic('launch', '#docs');
    assert.ok(await menu.isHidden());
    const group = index.locator('summary').filter({hasText: 'Money and data'});
    const custody = index.locator('a[href="#docs/custody"]');
    assert.ok(await custody.isHidden());
    await group.press('Enter');
    assert.ok(await custody.isVisible());
    await group.press('Enter');
    assert.ok(await custody.isHidden());

    await fill('guideSearch', 'no-such-topic');
    assert.match(await guide.getByRole('status').innerText(), /No topics found/);
    assert.equal(await index.getByRole('link').count(), 0);
    await fill('guideSearch', '  LOST   reply ');
    await index.locator('a[href="#docs/ledger"]').click();
    await topic('ledger');
    assert.equal(await page.locator('#guideSearch').inputValue(), '');
    assert.match(await guide.getByRole('article').innerText(), /Verify ledger block/);

    await guide.getByRole('navigation', {name: 'Related topics'}).locator('a[href="#docs/custody"]').click();
    await topic('custody');
    const pager = guide.getByRole('navigation', {name: 'Guide pages'});
    await pager.getByRole('link', {name: /^Next/}).click();
    await topic('ledger');
    await pager.getByRole('link', {name: /^Previous/}).click();
    await topic('custody');
    await page.evaluate(() => { location.hash = '#docs/no-such-page'; });
    await topic('launch', '#docs/no-such-page');
    assert.equal(await pager.getByRole('link', {name: /^Previous/}).count(), 0);
    await page.keyboard.press('Escape');
    await closed('guide');

    await page.setViewportSize({width: 320, height: 568});
    await click('fundingGuide');
    await topic('custody');
    assert.match(await guide.getByRole('article').innerText(), /ICRC-2/);
    assert.ok(await index.isHidden());
    await fill('guideSearch', '86,400');
    await index.locator('a[href="#docs/market-making"]').click();
    await topic('market-making');
    assert.ok(await index.isHidden());
    assert.equal(await menu.locator('option').count(), 20);
    assert.deepEqual(await menu.locator('option').evaluateAll(nodes => nodes.map(n => n.value)),
      topics.map(t => t.slug));
    for (const {slug} of topics) {
      await menu.selectOption(slug);
      await topic(slug);
    }
    assert.equal(await pager.getByRole('link', {name: /^Next/}).count(), 0);
    await guide.getByRole('button', {name: 'Close guide'}).click();
    await closed('fundingGuide');
    assert.equal(calls.length, count, 'Reading the guide must not call the desk API');
    assert.deepEqual(requests, [], 'Reading the guide must stay offline');
  } finally {
    page.off('request', record);
    if (await guide.isVisible()) await page.keyboard.press('Escape');
    await page.setViewportSize(desktop);
  }
}
