import assert from 'node:assert/strict';
import {runMixed} from './mixed.mjs';
import {readAll,fence} from './wallet.mjs';
export {args} from './mixed.mjs';

export async function seed(ctx) {
  assert.equal(await ctx.callAs(ctx.sender,ctx.baseline,'owner_activity',[],32,false),null);
  let stale;
  const stages = [];
  await runMixed(ctx, async feed=>{
    const {stage,pending} = feed;
    stages.push(stage);
    const all = await readAll(feed,false,17);
    const open = await readAll(feed,true,32);
    const byId = id => all.items.find(row => row.id === id);
    assert.deepEqual(open.items.map(row => row.id),pending);
    assert.deepEqual(open.items,all.items.filter(row => !row.settled));
    if (stage === 'funding') {
      assert.equal(open.first.pendingFunding,1);
      assert.equal(open.items[0].legs[0].state,'unknown');
      assert.deepEqual(open.first.assets.map(a=>a.reserved),[0n,0n]);
    } else {
      assert.equal(open.first.pendingFunding,0);
      assert.equal(byId(10n).legs[0].state,'dust');
      assert.equal(byId(10n).legs[0].reserved,0n);
      assert.equal(byId(10n).legs[0].releasedCredit,byId(10n).legs[0].gross);
      assert.equal(byId(17n).limit,120);
      assert.equal(byId(23n).label,'Cancel order and withdraw');
      assert.equal(byId(31n).availableCredit,byId(31n).gross);
    }
    const leg = id => byId(id).legs[0];
    if (stage === 'unknown') {
      assert.deepEqual(leg(44n).destination.subaccount,Array(32).fill(37));
      assert.equal(leg(44n).guidance.method,'reconcile_at');
      assert.equal(leg(44n).nextActor,'owner');
      assert.equal(byId(44n).output,feed.ledgers[1].toText());
      assert.deepEqual([leg(44n).reserved,leg(44n).confirmedNet],[1000n,0n]);
    }
    if (stage === 'feeHold') {
      assert.equal(leg(55n).guidance.alternative,'return_refused');
      assert.equal(leg(55n).reserved,500n);
    }
    if (stage === 'sparse') {
      assert.deepEqual(open.first.rows,[]);
      assert.equal(open.first.complete,false);
      assert.deepEqual(open.first.assets.map(a=>a.reserved),[500n,1000n]);
      stale = await fence(feed);
    }
    if (stage === 'reconnect') {
      await stale();
      stale = await fence(feed);
    }
    if (stage === 'paused' || stage === 'frozen') {
      await stale();
      stale = await fence(feed);
      assert.equal(leg(55n).guidance.method,undefined);
      assert.equal(leg(55n).guidance.alternative,undefined);
      assert.equal(leg(55n).nextActor,'operator');
      assert.equal(leg(55n).choices,undefined);
    }
    if (stage === 'released') {
      await stale();
      assert.equal(leg(55n).releasedCredit,500n);
      assert.equal(leg(44n).reserved,1000n);
    }
    if (stage === 'recovered') {
      for (const id of [44n,211n]) {
        assert.equal(leg(id).state,'paid');
        assert.equal(leg(id).chargedFee + leg(id).confirmedNet,leg(id).gross);
      }
    }
    if (stage === 'retired' || stage === 'closed') {
      assert.ok(all.first.policy.retired && all.first.policy.canExit);
    }
    if (stage === 'closed') {
      assert.equal(all.items.length,46);
      assert.deepEqual(byId(229n).legs.map(leg=>leg.state),['paid','paid']);
    }
  });
  assert.equal(stages.length,13);
  console.log('OWNER_WALLET_MIXED',stages.join(' '));
}
