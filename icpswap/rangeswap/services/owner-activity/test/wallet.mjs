import assert from 'node:assert/strict';
import {ownerActivity,ActivityChanged} from '../client.mjs';

export async function readAll(feed, pendingOnly, limit) {
  const view = ownerActivity(feed);
  const items = [];
  let cursor = null, first;
  for (let i=0;i<100;i++) {
    const page = await view.page({cursor,limit,pendingOnly});
    first ??= page;
    assert.equal(page.complete, !page.next);
    assert.deepEqual(page.assets,first.assets);
    assert.deepEqual(page.policy,first.policy);
    items.push(...page.rows);
    cursor = page.next;
    if (!cursor) {
      assert.equal(new Set(items.map(item=>item.transaction)).size,items.length);
      return {first,items};
    }
  }
  assert.fail('Continuation did not terminate');
}

export function fence(feed) {
  const reader = ownerActivity(feed);
  return reader.page({limit:1}).then(({next})=>{
    assert.ok(next);
    return () => assert.rejects(reader.page({cursor:next}),ActivityChanged);
  });
}
