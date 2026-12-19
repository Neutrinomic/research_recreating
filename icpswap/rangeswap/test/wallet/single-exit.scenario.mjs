import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {bob, waitFor} from '../rehearse.mjs';
import {market} from '../automation.mjs';
import {singleAssetExit} from './single-exit.mjs';
export {args} from '../chunked.mjs';

export async function seed(ctx) {
  const {pic, pool, taker, factory, left, right, expires} = await market(ctx, false);
  assert.equal(await factory('retire_pool', 1n), true);
  const registry = Principal.fromUint8Array((await taker('pool_terms')).registry);
  const offline = {sender:ctx.sender, canisterId:right.id};
  const fee = left.fee + 1n, updates = [];
  let lose = false;
  const options = {owner:bob, pool, registry, input:left.id, creation:1n,
    now:async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n,
    ledger(id) {
      assert.equal(id.toText(),left.id.toText());
      const actor = pic.createActor(idlFactory,id);
      actor.setPrincipal(bob);
      return actor;
    },
    async call(method,...args) {
      const result = await taker(method,...args);
      if (ctx.baseline.wire[method].mode === 'update') {
        updates.push(method);
        if (lose) throw new Error('lost reply');
      }
      return result;
    },
  };
  const flow = singleAssetExit(options), req = {id:3n,gross:100n,expires};
  const before = await taker('balances');
  await pic.stopCanister(offline);
  try {
    await assert.rejects(singleAssetExit({...options,creation:2n}).review(req), /Original pool/);
    const stale = await flow.review(req);
    await left.changeFee(fee);
    await assert.rejects(flow.confirm(stale), /details changed/);
    const update = await flow.review(req);
    assert.deepEqual([update.action,update.fee,update.cached,update.net],['refreshAssetFee',fee,left.fee,null]);
    await assert.rejects(flow.confirm({...update}),/Stale/);
    assert.equal((await flow.confirm(update)).accepted, true);
    await assert.rejects(flow.confirm(update),/Stale/);
    assert.deepEqual(await taker('balances'),before);
    assert.deepEqual(updates,['request_asset_fee_refresh']);
    const withdrawal = await flow.review(req);
    assert.deepEqual([withdrawal.action,withdrawal.net,withdrawal.destination],['withdraw',100n-fee,bob.toText()]);
    lose = true;
    await assert.rejects(flow.confirm(withdrawal),/lost reply/);
    await assert.rejects(flow.confirm(withdrawal),/Stale/);
    await waitFor(pic,taker,3n);
    const {entry} = await flow.lookup(3n);
    assert.equal(entry.legs[0].confirmedNet,100n-fee);
    assert.equal(await left.balance(bob),100n-fee);
    assert.equal((await taker('balances')).available0,before.available0-100n);
    await assert.rejects(flow.review(req),/Request number/);
    assert.deepEqual(updates,['request_asset_fee_refresh','submit_detailed']);
  } finally { await pic.startCanister(offline); }
}
