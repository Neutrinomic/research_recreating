// Local installed assertion helper. No wallet action or peer call on the
// strength of a pending financial event. Re-read all pages after a change.
import {Assert} from 'node:assert';
const assert = new Assert({strict:true,skipPrototype:true});

export async function scan(call,count=null,limit=8) {
  const size = count===null ? null : {some:count};
  let cursor = null, header;
  const entries = [];
  do {
    const result = await call('manager_log',size,cursor,limit);
    assert.ok(result.ok,result.err?.tag);
    const {entries:page,next,...h} = result.ok;
    header ??= h;
    assert.deepEqual(h,header);
    assert.equal(h.window,Math.min(Number(h.revision),count??5000));
    assert.equal(page.length,Math.min(h.window-entries.length,limit));
    for (const e of page) {
      assert.equal(e.index,h.revision-BigInt(h.window)+BigInt(entries.length));
      assert.equal(e.hash.length,32);
      assert.equal(e.parent===null,e.index===0n);
      if (entries.length) assert.deepEqual(e.parent.some,entries.at(-1).hash);
      assert.ok(e.tag.length>0);
      if (e.ledger_block) {
        assert.equal(e.reply.some,true);
        assert.ok(['pull','stage','withdraw','treasury','exit'].includes(e.tag));
      }
      entries.push(e);
    }
    cursor = next;
    if (entries.length<h.window) {
      assert.deepEqual(cursor,{some:{registry:h.registry,revision:h.revision,tip:h.tip.some,
        window:h.window,offset:entries.length,previous:entries.at(-1).hash}});
    } else assert.equal(cursor,null);
  } while (cursor);
  if (entries.length) assert.deepEqual(entries.at(-1).hash,header.tip.some);
  return {...header,entries};
}
