// Walk the full registry first. Access private activity only for the four
// selected pools, from the wallet that actually owns the positions.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {createPortfolio} from '../portfolio/reader.mjs';
import {client} from '../registry/test/wallet.mjs';
import {runHoldings} from './target/holdings14.mjs';
import {readAll,fence} from './test/wallet.mjs';
export {args} from './target/holdings14.mjs';

const principal = bytes => Principal.fromUint8Array(bytes);
export async function seed(ctx) {
  let finalFeed, stale, pool128, checkExit;
  const inspect = async ({settings,owner,other,targets},retired) => {
    const {rows,examined} = await createPortfolio(settings).scan(owner);
    assert.equal(examined,128);
    assert.deepEqual(rows.map(r=>[r.entry.creation,r.entry.id]),targets.map(t=>[t.creation,t.id]));
    if (retired) await stale();
    for (const [i,row] of rows.entries()) {
      const {id,creation,ledger0,ledger1} = row.entry;
      const pool=principal(id);
      const as = who => {
        const call=client(ctx.pic,pool,settings.poolWire,who);
        return {owner:who,pool,registry:principal(settings.registry),creation,
          ledgers:[principal(ledger0),principal(ledger1)],wire:settings.poolWire,
          query(name,...args) {
            assert.equal(name,'owner_activity');
            return call(name,...args);
          }};
      };
      const feed=as(principal(owner));
      const {items,first}=await readAll(feed,false,2);
      assert.deepEqual(items.map(item=>[item.id,item.op]),[[3n,1],[2n,0],[1n,0]]);
      assert.equal(first.policy.retired,retired && i===3);
      assert.equal(first.policy.retired,row.recovery);
      assert.equal(first.creation,creation);
      assert.equal(first.pool,pool.toText());
      assert.equal(items[0].position,row.first);
      assert.ok(items.every(item=>item.settled));
      assert.deepEqual((await readAll(as(principal(other)),false,2)).items,[]);
      if (i===3) {
        finalFeed=feed;
        if (retired) {
          assert.equal(pool.toText(),pool128);
          checkExit = await fence(feed);
        } else {
          pool128=pool.toText();
          stale=await fence(feed);
        }
      }
    }
  };
  const result=await runHoldings(ctx,{
    beforeRetirement:args=>inspect(args,false),afterRetirement:args=>inspect(args,true)
  });
  await checkExit();
  const after=await readAll(finalFeed,false,1);
  assert.equal(after.first.policy.retired,true);
  assert.equal(after.first.pool,result.recoveredPool);
  assert.equal(after.items.length,4);
  const close=after.items[0];
  assert.deepEqual([close.id,close.position,close.op],[4n,1n,4]);
  assert.deepEqual(close.legs.map(l=>Number(l.confirmedNet)),result.net);
  assert.equal((await readAll(finalFeed,true,1)).items.length,0);
  assert.equal(result.replayPaid,false);
  console.log('OWNER_PORTFOLIO',JSON.stringify({examined:128,found:4,other:0,
    retired:result.recoveredCreation,afterExit:after.items.length,net:result.net}));
}
