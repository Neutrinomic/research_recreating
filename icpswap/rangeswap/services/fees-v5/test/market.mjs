import assert from 'node:assert/strict';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {installPeer} from './registry.mjs';
import {openMarket} from './rehearse.mjs';
import {protocol} from './protocol.mjs';
export {args} from '../../../test/chunked.mjs';

// Start empty, then fund an LP through public deposit and mint operations.
// The sender of ordinary market calls is independent of pool governance.
export async function seed(ctx) {
  const {gov,registry,registryHash,pool,id,a,b,asPoolOwner,found}=await openMarket(ctx);
  const catalog=await installPeer(ctx,'catalog',process.env.RANGESWAP_CATALOG_DIR);
  const index=client(ctx.pic,catalog.id,catalog.wire,ctx.sender);
  const address=bytes(id);
  assert.equal(await index('register',address,bytes(registry)),true);
  const directory=await index('get_pool',found.ledger1,found.ledger0,found.tier);
  assert.equal(directory.some.creation,found.creation);
  assert.deepEqual([...directory.some.pool],[...address]);
  assert.equal(await index('refresh',address,8),true);
  assert.equal((await index('metadata',address)).some.positions,0n);
  console.log('Verified catalog image',catalog.hash);
  await protocol(ctx,{a,b,pool:id,asPoolOwner,gov,registry});
  // The catalog projects the same filled order and LP position without
  // gaining custody of any assets or acknowledging the receiver's payment.
  const pre=await pool('metadata');
  const wallet=await a.balance(ctx.canisterId);
  const receiverRecord=(await ctx.call(ctx.baseline,'logs',0n,1))[0];
  assert.equal(receiverRecord.paid,wallet);
  assert.equal((await index('metadata',address)).some.positions,0n);
  assert.equal(await index('refresh',address,8),true);
  const fresh=(await index('metadata',address)).some;
  assert.equal(fresh.positions,1n);
  assert.equal(fresh.dirty,false);
  const indexed=(await index('positions',address,bytes(ctx.sender),fresh.published.some,0n,32)).some;
  assert.deepEqual(indexed.map(p=>p.id),[1n]);
  assert.deepEqual(await index('get_user_pools',bytes(ctx.sender)),[address]);
  assert.deepEqual(await index('get_user_pools',bytes(ctx.canisterId)),[]);
  assert.equal(await index('ingest',address,8),true);
  assert.equal(await index('ingest',address,8),true);
  const totals=(await index('totals',address)).some;
  const [item]=await index('activity',address,0n,8);
  assert.deepEqual(item.fill,(await pool('activity_record',1n)).some);
  assert.equal(item.fill.effective,20000n);
  assert.equal(totals.count,1n);
  assert.deepEqual(totals.input0,[20000n,0n]);
  assert.deepEqual(totals.fees0,[item.fill.swap_fee,0n]);
  assert.ok(item.fill.swap_fee>=receiverRecord.amount);
  assert.deepEqual(await index('pending',address,null),[item]);
  assert.equal(await index('acknowledge',address,1n),true);
  assert.equal(await index('acknowledge',address,1n),true);
  assert.deepEqual(await index('pending',address,null),[]);
  assert.equal((await index('totals',address)).some.count,1n);
  assert.deepEqual(await pool('metadata'),pre);
  assert.equal(await a.balance(ctx.canisterId),wallet);
  assert.equal(await a.balance(catalog.id),0n);
  assert.equal(await b.balance(catalog.id),0n);
  assert.deepEqual((await ctx.call(ctx.baseline,'logs',0n,1))[0],receiverRecord);
  console.log('Registry-created empty pool, LP-funded market and timed receiver audit verified.',registryHash);
}
