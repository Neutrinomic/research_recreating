import assert from 'node:assert/strict';
import {prepare,finish} from './business.mjs';
import {capture} from './capture.mjs';
export {args} from '../../test/transactions/matrix-flow.mjs';

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,process.env.AUDIT_OLD_WASM);
  return prepare(ctx);
}

export async function verify(ctx) {
  const {current,state} = ctx;
  assert.equal(ctx.step,1);
  assert.equal(current.wasmSha256,process.env.AUDIT_KEEP_WASM);
  const admin = (...args)=>ctx.call(current,...args);
  const checkpoint = await admin('transaction_checkpoint');
  assert.equal(checkpoint.height,BigInt(state.before.revision));
  assert.equal(Buffer.from(checkpoint.hash).toString('hex'),state.before.tip);
  const initial = await admin('get_swap_record_state');
  assert.deepEqual([initial.legacy_end,initial.legacy_total,initial.scanned,initial.completed,initial.visible],
    [30,29,0,29,0]);
  const partial = await admin('prepare_transaction_index',2);
  assert.deepEqual([partial.scanned,partial.visible],[2,2]);
  const retained = await finish(ctx);
  const late = await admin('get_swap_record_state');
  assert.deepEqual([late.scanned,late.visible,late.completed,late.pending],[2,2,31,31]);
  for(let scanned=2;scanned<30;) {
    const progress = await admin('prepare_transaction_index',5);
    scanned = Math.min(30,scanned+5);
    assert.equal(progress.scanned,scanned);
    assert.equal(progress.visible,scanned===30?31:scanned);
  }
  return capture(ctx,current,retained);
}
