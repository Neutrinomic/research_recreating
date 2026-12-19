// A fresh V3 pool has sparse ACKs when another KEEP upgrade starts.
// The old reader must still see the same archive after resuming.
import {Assert} from 'node:assert';
import {bob,waitFor} from '../rehearse.mjs';
import {reader,some} from './populate.mjs';
import {seed as pages,collect} from './pages.mjs';
import {retained,shutdown} from './keep.mjs';
export {args} from './populate.mjs';
const assert = new Assert({strict:true,skipPrototype:true});

export async function seed(ctx) {
  const f = await pages(ctx);
  await shutdown(f,false);
  const old = reader(ctx,ctx.baseline);
  const paused = await old('get_pending_sync_data',null);
  assert.deepEqual(paused,{...f.remainder,state:{...f.remainder.state,paused:true}});
  return {...f,old,before:await retained(f.taker)};
}

export async function verify(ctx) {
  const {taker,old,left,before,check,rows,remainder} = ctx.state;
  const read = reader(ctx,ctx.current);
  const {pool,creation} = remainder.state;
  assert.deepEqual(await retained(taker),before);
  for (const call of [old,read]) {
    assert.deepEqual(await call('transaction_checkpoint'),check);
    assert.deepEqual(await call('get_pending_sync_data',null),remainder);
    assert.deepEqual(await collect(call),{state:remainder.state,rows});
  }
  assert.equal(await taker('resume',3n),true);
  const paid = await waitFor(ctx.pic,taker,3);
  assert.equal(paid.output.state,4);
  assert.equal(await taker('resume',3n),false);
  assert.equal(await left.balance(bob),50n-left.fee);
  assert.equal(await old('delete_synced_data',pool,creation,remainder.rows),true);
  assert.equal(await read('delete_synced_data',pool,creation,remainder.rows),true);
  const last = await read('read_transactions',null,some(1));
  assert.deepEqual([last.state.completed,last.state.pending,last.state.acknowledged],[111,1,110]);
  assert.deepEqual([last.rows[0].sequence,last.rows[0].transaction],[111,6]);
  assert.deepEqual(last.rows[0].record.output.block,paid.output.block);
  assert.equal(last.rows[0].record.output.fee_refusals,1);
  assert.equal(await read('delete_synced_data',pool,creation,last.rows),true);
  assert.deepEqual((await old('get_pending_sync_data',null)).rows,[]);
  assert.deepEqual((await collect(read)).rows,[...rows,...last.rows]);
  assert.deepEqual(await read('transaction_checkpoint'),check);
  return 'Same-image KEEP retained 101 acknowledged and 9 pending. The old client paid and acknowledged the one held withdrawal once.';
}
