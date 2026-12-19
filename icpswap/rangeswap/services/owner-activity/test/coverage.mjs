// Compare the private owner view with independently recorded admissions,
// ledger evidence and the controller's completion-ordered archive.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {named} from '../../../test/rehearse.mjs';
import {matrix} from '../../../test/transactions/matrix.mjs';
import {readAll} from './wallet.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const f = await matrix(ctx);
  const owners = new Map(f.admitted.map(r => {
    const owner=Principal.fromUint8Array(r.owner);
    return [owner.toText(),owner];
  }));
  const stamps = new Set(), ops = new Set(), routes = new Set();
  for (const owner of owners.values()) {
    const call=f.as(owner);
    const feed={owner,pool:f.pool,registry:named('matrix-registry'),creation:f.creation,
      ledgers:f.ledgers.map(l=>l.id),wire:ctx.baseline.wire,query(method,...args){
        assert.equal(method,'owner_activity');
        return call(method,...args);
      }};
    const {items} = await readAll(feed,false,3);
    const open = await readAll(feed,true,2);
    assert.deepEqual(open.items,[]);
    const ours = f.admitted.filter(r=>Buffer.from(r.owner).equals(Buffer.from(owner.toUint8Array()))).reverse();
    assert.deepEqual(items.map(item=>item.transaction),ours.map(r=>r.transaction));
    for (const item of items) {
      const match=f.records.find(e=>e.transaction===item.transaction).record;
      assert.deepEqual(match.owner,owner.toUint8Array());
      assert.equal(item.owner,owner.toText());
      assert.deepEqual([item.id,item.route,item.requested,item.used,item.swapFeeIncluded,item.gross],
        [match.id,match.route,match.requested,match.used,match.fee,match.gross]);
      if (item.route===6) {
        const lp=match.liquidity.some;
        assert.deepEqual([item.op,item.position,item.order,item.automatic],
          [lp.op,lp.position,lp.order,lp.automatic]);
        ops.add(item.op);
      } else routes.add(item.route);
      const legs=[match.funding,match.output,match.refund];
      assert.equal(item.legs.length,legs.filter(l=>l.state).length);
      for (const leg of item.legs) {
        const saved=legs[leg.index];
        const destination=leg.index===0 ? f.pool : owner;
        assert.equal(leg.destination.owner,destination.toText());
        assert.deepEqual(leg.destination.subaccount,leg.index===0?[]:[...match.subaccount]);
        assert.equal(leg.ledger,f.ledgers[saved.asset].id.toText());
        assert.deepEqual([leg.gross,leg.confirmedNet,leg.chargedFee,leg.block,leg.reserved],
          [saved.gross,saved.state===4?saved.net:0n,saved.state===4?saved.fee:0n,saved.block?.some??null,0n]);
        assert.equal(leg.guidance,null);
      }
      stamps.add(item.transaction);
    }
  }
  assert.equal(stamps.size,f.records.length);
  assert.deepEqual([...ops].sort(),[1,2,3,4,5,6,7,8,9]);
  assert.deepEqual([...routes].sort(),[0,1,2,3,4,5]);
  console.log('OWNER_WALLET_COVERAGE',JSON.stringify({owners:owners.size,transactions:stamps.size,
    routes:routes.size,commands:ops.size}));
}
