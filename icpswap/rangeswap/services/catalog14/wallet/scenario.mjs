// Local PocketIC fixture only. Changes to follow preferences are driven by
// the fixture, independently of the reader's two-method query transport.
import assert from 'node:assert/strict';
import {alice,bob,named} from '../../../test/rehearse.mjs';
import {guest} from '../managed/fixture.mjs';
import {verify as verifyCatalog} from '../managed/keep.mjs';
import {createCatalogReader,compareCatalogKeys} from './reader.mjs';
export {args,seed} from '../managed/keep.mjs';

export async function verify(ctx) {
  await verifyCatalog(ctx);
  const {current,canisterId,pic,state:{f}}=ctx;
  const ids=f.entries.map(e=>e.id);
  const ordered=[...ids].sort(compareCatalogKeys);
  const target=canisterId.toUint8Array();
  const watcher=named('catalog-reader-empty'),follower=named('catalog-follow-all');
  let gate=null,account,quickListings=0;
  const calls=[];
  const observed=createCatalogReader({catalog:target,catalogWire:current.wire,
    currentOwner:()=>account,
    async query(id,method,arg) {
      assert.deepEqual(id,target);
      assert.ok(method==='owner_pools_page' || method==='get_user_pools');
      assert.equal(current.wire[method].mode,'query');
      calls.push(method);
      if(gate && method==='get_user_pools') {
        gate.waiting.resolve();
        await gate.release.promise;
      }
      return pic.queryCall({sender:guest,canisterId,method,arg});
    }});
  async function check(p,limit,expected) {
    account=p.toUint8Array();
    const start=calls.length;
    const quick=await observed.listing(account);
    assert.deepEqual(calls.slice(start),['get_user_pools']);
    assert.deepEqual(quick.owner,account);
    assert.deepEqual(quick.catalog,target);
    assert.equal(quick.authoritative,false);
    assert.equal('examined' in quick || 'pages' in quick,false);
    quickListings++;
    const before=calls.length;
    const listed=await observed.ownerPools(account,{limit});
    assert.deepEqual(listed.owner,account);
    assert.deepEqual(quick.pools,listed.pools);
    assert.deepEqual(listed.pools,expected.slice().sort(compareCatalogKeys));
    assert.deepEqual(listed.catalog,target);
    assert.equal(listed.authoritative,false);
    assert.equal(listed.examined,128);
    assert.equal(listed.pages,Math.ceil(128/limit));
    assert.equal(calls.length-before,listed.pages+1);
    assert.equal(calls.at(-1),'get_user_pools');
  }
  await check(follower,64,ids);
  await check(alice,17,[ids[0],ids[63]]); // The holder also hid #65.
  await check(bob,3,[ids[1],ids[2]]);
  await check(watcher,1,[]);
  // A real, concurrent preference change makes the final observation disagree.
  // Never publish the empty first pass. Do the operation outside the reader.
  gate={waiting:Promise.withResolvers(),release:Promise.withResolvers()};
  const pending=observed.ownerPools(account,{limit:64});
  const mismatch=assert.rejects(pending,{name:'CatalogReadError',code:'changed'});
  try {
    await Promise.race([gate.waiting.promise,pending.then(()=>assert.fail('premature result'))]);
    assert.equal(await ctx.callAs(watcher,current,'follow',ordered.at(-1),true),true);
  } finally { gate.release.resolve(); }
  await mismatch;
  gate=null;
  await check(watcher,1,[ordered.at(-1)]);
  assert.equal(await ctx.callAs(watcher,current,'follow',ordered.at(-1),false),true);
  await check(watcher,64,[]);
  console.log('CATALOG_READER',JSON.stringify({keys:128,onlyQueries:calls.length,
    quickListings,checkedQueries:calls.length-quickListings,physicalCountsOnQuick:false,
    staleDiscarded:true,hiddenPrefix:127,fullyListed:128,owners:4}));
  return 'Six single-query listings matched the checked reader, including all 128 follows and two LP accounts. Checked paging crossed 127 empty pages and discarded a concurrently changed list.';
}
