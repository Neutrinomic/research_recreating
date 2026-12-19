import assert from 'node:assert/strict';
import test from 'node:test';
import {topics, guideTopic, searchGuide} from './guide.mjs';

// D-02. Keep public slugs and pager order aligned with the pinned docs registry.
const legacy = [
  'launch', 'welcome', 'platform', 'swap', 'markets', 'matching', 'liquidity',
  'oracle', 'arbitrage', 'fees', 'levels', 'badges', 'margin', 'earn',
  'custody', 'ledger', 'data', 'market-making', 'prizes', 'changelog',
];

test('all twenty original topics and contextual links resolve in reading order', () => {
  assert.deepEqual(topics.map(t => t.slug), legacy);
  for (const topic of topics) {
    assert.equal(guideTopic('#docs/' + topic.slug), topic);
    assert.ok(topic.body.length && topic.related.length);
    for (const slug of topic.related) {
      assert.ok(legacy.includes(slug) && slug !== topic.slug);
    }
  }
});

test('unknown help routes start at launch and unrelated desk anchors stay outside help', () => {
  for (const hash of ['#docs', '#docs/', '#docs/unknown', '#docs/toString']) {
    assert.equal(guideTopic(hash).slug, 'launch');
  }
  for (const hash of ['', '#main', '#funds', '#docs-extra', '#history']) {
    assert.equal(guideTopic(hash), null);
  }
});

test('local full text search covers recovery, maker controls and legacy differences', () => {
  assert.deepEqual(searchGuide('  '), topics);
  assert.deepEqual(searchGuide('unlisted.topic'), []);
  for (const [query, slug] of [
    ['  lost   REPLY ', 'ledger'], ['Check status', 'ledger'], ['0.10%', 'fees'],
    ['rolling timer', 'markets'], ['86,400', 'market-making'], ['insurance', 'earn'],
    ['ckETH 18', 'custody'], ['expiration-never', null],
  ]) {
    const hits = searchGuide(query);
    if (slug) assert.ok(hits.some(t => t.slug === slug), query);
    else assert.deepEqual(hits, []);
  }
});
