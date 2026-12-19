// Upgrade twice with pending historical scans, one out-of-order settlement,
// and a replayed acknowledgement between the two transitions.
import {Assert} from 'node:assert';
import {bob,waitFor} from '../rehearse.mjs';
import {reader} from './populate.mjs';
import {shutdown} from './keep.mjs';
export {args,seed} from './keep.mjs';
const assert = new Assert({strict:true,skipPrototype:true});

export async function verify(ctx) {
  const f = ctx.state;
  const read = reader(ctx,ctx.current);
  const state = await read('get_swap_record_state');
  const checkpoint = await read('transaction_checkpoint');
  const pending = () => read('read_transactions',null,null);
  const ack = batch => read('delete_synced_data',state.pool,state.creation,batch);
  if (!ctx.previous.wire.transaction_checkpoint) {
    assert.equal(checkpoint.height,f.height);
    assert.deepEqual([...checkpoint.hash],[...f.tip.tip.some]);
    assert.deepEqual([state.legacy_end,state.legacy_total,state.scanned],[111,110,0]);
    const start = await read('prepare_transaction_index',5);
    const saved = (await pending()).rows;
    assert.equal(start.scanned,5);
    assert.equal(await ack([saved[2]]),true);
    assert.equal(await f.taker('resume',3n),true);
    const held = await waitFor(ctx.pic,f.taker,3);
    assert.equal(held.output.state,4);
    assert.equal(await f.left.balance(bob),50n-f.left.fee);
    const window = await pending();
    assert.deepEqual(window.rows.map(r=>r.sequence),[1,2,4,5]);
    assert.deepEqual([window.state.scanned,window.state.completed,window.state.pending],[5,111,110]);
    // The first KEEP retained exit-only mode. Only drain the dispatcher.
    await shutdown(f,true);
    f.interrupted = {checkpoint,window,saved,held};
    return 'Interrupted at slot five with a late settlement, a sparse ACK and 106 unscanned slots.';
  }
  const {checkpoint:cut,window,saved,held} = f.interrupted;
  assert.deepEqual(checkpoint,cut);
  assert.deepEqual(await pending(),window);
  assert.equal(await ack([saved[2]]),true);
  assert.deepEqual(await pending(),window);
  const gap = await read('prepare_transaction_index',1);
  assert.deepEqual([gap.scanned,gap.visible,gap.completed],[6,5,111]);
  assert.equal((await read('prepare_transaction_index',100)).scanned,106);
  const done = await read('prepare_transaction_index',100);
  assert.deepEqual([done.scanned,done.visible,done.completed,done.acknowledged],[111,111,111,1]);
  const all = [...(await read('transaction_archive',0,null)).rows,
    ...(await read('transaction_archive',100,null)).rows];
  assert.deepEqual(all.map(r=>r.transaction),[...Array.from({length:111},(_,i)=>i+1).filter(id=>id!==6),6]);
  assert.deepEqual(all.slice(0,5),saved);
  assert.deepEqual(all.at(-1).record.output.block,held.output.block);
  for (const n of [100,10]) {
    const {rows} = await pending();
    assert.equal(rows.length,n);
    assert.equal(await ack(rows),true);
  }
  assert.equal((await pending()).state.pending,0);
  assert.equal(await f.taker('resume',3n),false);
  assert.equal(await f.left.balance(bob),50n-f.left.fee);
  return 'Resumed a partially indexed archive. The original boundary, old ACK and one late settlement survived both upgrades.';
}
