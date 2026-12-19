// C13 already has a settled transaction archive. Interrupt a sparse delivery
// across two KEEP handoffs, or deliberately leave the original market open.
import {Assert} from 'node:assert';
import {alice, bob, waitFor} from '../../../../test/rehearse.mjs';
import {pulse} from '../../../../test/automation.mjs';
import {bytes, populate, reader} from '../../../../test/transactions/populate.mjs';
import {collect} from '../../../../test/transactions/pages.mjs';
import {retained, rollback as recover, shutdown} from '../../../../test/transactions/keep.mjs';
export {args} from '../../../../test/chunked.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const ack = (call, {pool,creation}, rows) => call('delete_synced_data',pool,creation,rows);
const pending = call => call('get_pending_sync_data',null);

async function snapshot(f) {
  const {taker,desk,old} = f;
  const position = await desk('position',1n);
  assert.equal(position.state,2);
  return {
    before:await retained(taker), position,
    checkpoint:await old('transaction_checkpoint'), window:await pending(old),
    archive:await collect(old),
  };
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wire.owner_activity,undefined);
  const f = await populate(ctx);
  f.old = reader(ctx,ctx.baseline);
  const {rows,state} = await collect(f.old);
  assert.deepEqual([state.legacy_end,state.scanned,state.completed,state.pending],[0,0,110,110]);
  assert.deepEqual(rows.map(r=>r.transaction),Array.from({length:110},(_,i)=>i<5 ? i+1 : i+2));
  assert.ok(rows.every(r=>r.record.market?.some));
  f.sparse = [rows[2],rows[109]];
  assert.equal(await ack(f.old,state,f.sparse),true);
  const unsafe = Boolean(ctx.expectedRejection);
  await shutdown(f,unsafe);
  const snap = await snapshot(f);
  assert.equal(snap.before[1].mode,unsafe ? 0 : 1);
  assert.deepEqual(snap.window.state,{...state,acknowledged:2,pending:108,paused:true});
  assert.deepEqual(snap.window.rows,rows.filter(r=>r.sequence!==3).slice(0,100));
  assert.deepEqual(snap.archive,{state:snap.window.state,rows});
  assert.equal((await f.left.history()).log_length,2n);
  assert.equal((await f.right.history()).log_length,2n);
  return {...f,...snap};
}

async function paidOnce(f) {
  assert.equal(await f.taker('resume',3n),false);
  assert.equal(await f.left.balance(bob),50n-f.left.fee);
  assert.equal((await f.left.history()).log_length,3n);
  const paid = await f.taker('operation',3n);
  assert.deepEqual([paid.settled,paid.output.state,paid.output.block.some],[true,4,2n]);
  return paid;
}

export async function rollback(ctx) {
  const f = ctx.state;
  assert.deepEqual(await snapshot(f),{
    before:f.before,position:f.position,checkpoint:f.checkpoint,window:f.window,archive:f.archive,
  });
  await recover(ctx);
  const paid = await paidOnce(f);
  const {state,rows} = await collect(f.old);
  assert.deepEqual(rows.slice(0,110),f.archive.rows);
  assert.deepEqual([state.completed,state.pending,state.acknowledged],[111,109,2]);
  assert.deepEqual([rows[110].sequence,rows[110].transaction,rows[110].record.output.block],
    [111,6,paid.output.block]);
  assert.deepEqual(await f.desk('position',1n),f.position);
  return 'Rejected open market. C13 retained both ACKs, its selected order and one withdrawal paid once.';
}

// Reconcile the new owner-only view with the original operation page and
// physical admission slots. Receipt sequence differs for the late payment.
async function owner(ctx, paid) {
  const f = ctx.state, read = reader(ctx,ctx.current,bob);
  const page = async filter => (await read('owner_activity',[3n,0n,0n],3,filter)).some;
  const all = await page(false);
  assert.deepEqual([all.owner,all.pool,all.ledger0,all.ledger1],
    [bob,ctx.canisterId,f.left.id,f.right.id].map(bytes));
  assert.deepEqual([all.examined,all.next,all.balances],[3,[],await f.taker('balances')]);
  assert.deepEqual(all.rows.map(r=>r.transaction),[6,5,4]);
  assert.deepEqual(all.rows.map(r=>r.operation),(await f.taker('operation_page',0n,3)).rows.reverse());
  assert.deepEqual(all.rows[0].operation.status,paid ?? f.pending);
  assert.deepEqual((await page(true)).rows,paid ? [] : all.rows.slice(0,1));
  await assert.rejects(read('transaction_archive',0,null),/controller required/);
  await assert.rejects(ack(read,f.archive.state,f.sparse),/controller required/);
}

async function restored(ctx, snap) {
  const f = ctx.state, read = reader(ctx,ctx.current);
  assert.equal(ctx.current.wire.owner_activity.mode,'query');
  for (const call of [f.taker,reader(ctx,ctx.current,bob)]) {
    assert.deepEqual(await retained(call),snap.before);
  }
  assert.deepEqual(await f.desk('position',1n),snap.position);
  for (const call of [f.old,read]) {
    assert.deepEqual(await call('transaction_checkpoint'),snap.checkpoint);
    const state = {...snap.window.state,paused:false};
    assert.deepEqual(await pending(call),{state,rows:snap.window.rows});
    assert.deepEqual(await collect(call),{state,rows:snap.archive.rows});
    assert.equal(await ack(call,state,f.sparse),true);
    assert.deepEqual(await pending(call),{state,rows:snap.window.rows});
  }
  return read;
}

export async function verify(ctx) {
  const f = ctx.state;
  if (!ctx.previous.wire.owner_activity) {
    const read = await restored(ctx,f);
    await owner(ctx);
    assert.equal(await f.admin('set_mode',0),true);
    const newer = reader(ctx,ctx.current,bob);
    assert.equal(await newer('liquidity',f.mint(109)),0);
    assert.equal(await f.taker('resume',3n),true);
    f.paid = await waitFor(ctx.pic,f.taker,3);
    assert.deepEqual(await paidOnce(f),f.paid);
    await owner(ctx,f.paid);
    const {state,rows} = await collect(read);
    assert.deepEqual(rows.slice(0,110),f.archive.rows);
    assert.deepEqual([state.completed,state.pending,state.acknowledged],[112,110,2]);
    assert.deepEqual(rows.slice(110).map(r=>[r.sequence,r.transaction]),[[111,112],[112,6]]);
    assert.ok(rows[110].record.liquidity.some.commit.some);
    assert.deepEqual(rows[111].record.output.block,f.paid.output.block);
    assert.equal(rows[111].record.output.fee_refusals,1);
    f.sparse.push(rows[110]);
    assert.equal(await ack(read,state,f.sparse),true);
    await shutdown(f,false);
    f.cut = await snapshot(f);
    assert.deepEqual(f.cut.window.state,{...state,pending:109,acknowledged:3,paused:true});
    return 'C14 appended the mint, then the held withdrawal. A second KEEP starts with 109 pending exports.';
  }

  const read = await restored(ctx,f.cut);
  await owner(ctx,f.paid);
  assert.deepEqual(await paidOnce(f),f.paid);
  const remaining = f.cut.archive.rows.filter(r=>![3,110,111].includes(r.sequence));
  for (const call of [read,f.old]) {
    const {state,rows} = await pending(call);
    assert.deepEqual(rows,remaining.splice(0,100));
    assert.equal(await ack(call,state,rows),true);
  }
  assert.deepEqual(remaining,[]);
  assert.equal((await pending(read)).state.pending,0);
  assert.equal(await f.admin('set_mode',0),true);
  await pulse(ctx.pic);
  await pulse(ctx.pic);
  const closed = await waitFor(ctx.pic,f.desk,4);
  assert.deepEqual([closed.refund.state,closed.refund.gross,closed.refund.block.some],[4,3044n,2n]);
  const {rows:[last],state} = await pending(f.old);
  assert.deepEqual([state.pending,last.sequence,last.transaction,last.record.liquidity.some.automatic],
    [1,113,113,true]);
  assert.deepEqual(last.record.refund.block,closed.refund.block);
  assert.equal(await ack(read,state,[last,last]),true);
  await pulse(ctx.pic,90_000);
  const final = await collect(f.old);
  assert.deepEqual(final.rows,[...f.cut.archive.rows,last]);
  assert.deepEqual([final.state.completed,final.state.acknowledged,final.state.pending],[113,113,0]);
  assert.deepEqual(await collect(read),final);
  assert.deepEqual(await read('transaction_checkpoint'),f.checkpoint);
  const auto = (await reader(ctx,ctx.current,alice)('owner_activity',[],1,false)).some.rows[0];
  assert.deepEqual([auto.transaction,auto.operation.automatic,auto.operation.status],[113,true,closed]);
  assert.equal((await f.desk('position',1n)).id,0n);
  assert.equal(await f.right.balance(alice),3044n-f.right.fee);
  assert.equal((await f.right.history()).log_length,3n);
  assert.deepEqual(await paidOnce(f),f.paid);
  return 'Both clients retained 113 distinct ACKs. The selected order closed automatically and paid once.';
}
