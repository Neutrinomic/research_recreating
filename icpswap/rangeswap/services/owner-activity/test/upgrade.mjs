import assert from 'node:assert/strict';
import {verifyWith} from './collision.mjs';
import {readAll,fence} from './wallet.mjs';
export {args,seed} from './collision.mjs';

export async function verify(ctx) {
  let stale;
  const phases = [];
  const evidence = await verifyWith(ctx,async(feed,phase)=>{
    const {items,first} = await readAll(feed,false,1);
    const open = await readAll(feed,true,3);
    phases.push(phase);
    if (phase === 'held') {
      assert.equal(items.length,2);
      assert.equal(open.items[0].legs[0].guidance.alternative,'return_refused');
      assert.equal(first.assets[0].reserved,700n);
      return;
    }
    const ids = items.filter(r => r.id === 1n);
    assert.deepEqual(ids.map(r => [r.transaction,r.lane,r.route]),
      [[32786,2,7],[32785,1,7],[1,0,4]]);
    assert.equal(first.high,(1n<<64n)-1n);
    assert.equal(items[2].id,first.high);
    assert.equal(items[2].legs[0].releasedCredit,4000n);
    for (const [i,row] of ids.slice(0,2).entries()) {
      assert.equal(row.request.kind,'renewal');
      assert.equal(row.request.ledger,feed.ledgers[1-i].toText());
      assert.equal(row.request.zeroForOne,i===1);
      assert.equal(row.legs[0].ledger,row.request.ledger);
    }
    assert.equal(ids[2].request.kind,'ordinary');
    const leg = ids[0].legs[0];
    if (phase === 'unknown') {
      assert.deepEqual(open.items,[ids[0]]);
      assert.equal(leg.guidance.method,'reconcile_renewal_at');
      assert.equal(first.assets[1].reserved,4000n);
      assert.equal(leg.confirmedNet,0n);
      stale = await fence(feed);
    } else {
      await stale();
      assert.deepEqual(open.items,[]);
      assert.equal(leg.chargedFee + leg.confirmedNet,4000n);
      assert.equal(leg.guidance,null);
    }
  });
  assert.deepEqual(phases,['held','unknown','settled']);
  console.log('OWNER_WALLET_UPGRADE',phases.join(' '));
  return evidence;
}
