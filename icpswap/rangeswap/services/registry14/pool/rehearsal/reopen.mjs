// Reuse the complete C13 replay, replacing its same-image success label.
import assert from 'node:assert/strict';
import {alice, bob} from '../../../../test/rehearse.mjs';
import {reader} from '../../../../test/transactions/populate.mjs';
import {verify as replay} from '../../../../test/transactions/reopen.mjs';
export {args, seed} from '../../../../test/transactions/reopen.mjs';

export async function verify(ctx) {
  const {left,taker,position,pending} = ctx.state;
  assert.notEqual(ctx.baseline.wasmSha256,ctx.current.wasmSha256);
  assert.equal(ctx.baseline.wire.owner_activity,undefined);
  const order = await position();
  assert.equal(order.state,2);
  assert.deepEqual(await reader(ctx,ctx.current,alice)('position',1n),order);
  const read = reader(ctx,ctx.current,bob);
  const held = async () => (await read('owner_activity',[3n,0n,0n],3,true)).some.rows;
  const before = await held();
  assert.deepEqual(before.map(r=>r.transaction),[6]);
  assert.deepEqual(before[0].operation.status,pending);
  await replay(ctx);
  assert.deepEqual(await held(),[]);
  assert.deepEqual(await position(),order);
  assert.equal((await taker('operation',3n)).output.block.some,2n);
  assert.equal((await left.history()).log_length,3n);
  return 'C14 retained 101 ACKs and 9 pending. The C13 client paid and acknowledged the hold once.';
}
