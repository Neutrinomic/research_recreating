// Four real C12 lineages. Test live settlements on both sides of the
// bounded index cursor, a delayed order and the original client over KEEP.
import {Assert} from 'node:assert';
// RSX decodes records into maps with null prototypes. Keep strict field types.
const assert = new Assert({strict:true,skipPrototype:true});
import {alice, bob, waitFor} from '../rehearse.mjs';
import {pulse} from '../automation.mjs';
import {bytes, populate, reader, some} from './populate.mjs';
export {args} from './populate.mjs';

export async function shutdown(f, rollback) {
  if (!rollback) assert.equal(await f.admin('set_mode',1),true);
  await f.pic.tick(6);
  for (let n=0;n<20;n++) {
    const s = await f.admin('set_dispatch_paused',true);
    assert.equal(s.paused,true);
    if (!s.pending_call_callbacks && !s.pending_timer_callbacks) return;
    await f.pic.tick(2);
  }
  assert.fail('SDK did not drain');
}

export async function retained(desk) {
  return Promise.all([desk('balances'),desk('metadata'),desk('operation',3n),desk('operation',108n),
    desk('position',1n),desk('position',106n),desk('limit_order_queue'),desk('activity_status')]);
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wire.get_pending_sync_data,undefined);
  const f = await populate(ctx);
  await shutdown(f,ctx.expectedRejection);
  const before = await retained(f.taker);
  const height = before[1].records;
  const last = await f.admin('history_page',height-1n,1);
  assert.equal(last.ok.blocks.length,1);
  const tip = (await f.admin('debug_log',some(1),null,1)).ok;
  return {...f,before,height,tip};
}

export async function rollback(ctx) {
  const {before, taker, admin, left} = ctx.state;
  assert.deepEqual(await retained(taker),before);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  assert.equal(await taker('resume',3n),true);
  const payment = await waitFor(ctx.pic,taker,3);
  assert.equal(payment.output.state,4);
  assert.equal(await left.balance(bob),50n-left.fee);
  assert.equal(await taker('resume',3n),false);
  return 'Rejected unfenced export migration. Original client paid the prior reservation once.';
}

export async function verify(ctx) {
  const f = ctx.state;
  const {taker,admin,desk,before,pending,height,left,right,tip} = f;
  const read = reader(ctx,ctx.current), newer = reader(ctx,ctx.current,bob);
  for (const owner of [taker,newer]) assert.deepEqual(await retained(owner),before);
  const check = await read('transaction_checkpoint');
  assert.equal(check.height,height);
  assert.equal(check.hash.length,32);
  assert.deepEqual([...check.hash],[...tip.tip.some]);
  const pendingPage = () => read('get_pending_sync_data',null);
  const archive = after => read('transaction_archive',after,null);
  const state = await read('get_swap_record_state');
  const ack = rows => read('delete_synced_data',state.pool,state.creation,rows);
  assert.deepEqual(state,{
    pool:bytes(ctx.canisterId),creation:1n,ledger0:bytes(left.id),ledger1:bytes(right.id),
    legacy_end:111,legacy_total:110,scanned:0,visible:0,completed:110,pending:110,acknowledged:0,paused:false,
  });
  assert.deepEqual(await pendingPage(),{state,rows:[]});
  assert.deepEqual(await read('prepare_transaction_index',0),state);
  const first = await read('prepare_transaction_index',4);
  assert.deepEqual(first,{...state,scanned:4,visible:4});
  const saved = (await pendingPage()).rows;
  assert.deepEqual(saved.map(r=>r.transaction),[1,2,3,4]);
  assert.ok(saved.every(r=>r.record.market===null));
  assert.equal(saved[1].record.liquidity.some.commit,null);
  assert.equal(await ack([saved[2],saved[0]]),true);
  assert.equal(await ack([saved[0]]),true);
  assert.deepEqual((await pendingPage()).rows.map(r=>r.sequence),[2,4]);

  // C12 physical slot 5 (transaction 6) is still unscanned. Commit new
  // business first, then resolve the held fee through the original client.
  assert.equal(await admin('set_mode',0),true);
  assert.equal(await newer('liquidity',f.mint(109)),0);
  assert.deepEqual(await taker('operation',3n),pending);
  assert.equal(await taker('resume',3n),true);
  const paid = await waitFor(ctx.pic,taker,3);
  assert.equal(paid.output.state,4);
  assert.equal(await left.balance(bob),50n-left.fee);
  assert.equal(await newer('resume',3n),false);
  assert.deepEqual((await archive(4)).rows,[]);
  assert.deepEqual((await pendingPage()).rows.map(r=>r.sequence),[2,4]);
  const middle = await read('prepare_transaction_index',0xffffffff);
  assert.deepEqual([middle.scanned,middle.visible,middle.completed,middle.pending],[104,103,112,110]);
  assert.equal((await archive(103)).rows.length,0);
  assert.equal((await read('get_pending_sync_data',some(0))).rows.length,0);
  const end = await read('prepare_transaction_index',100);
  assert.deepEqual([end.scanned,end.visible,end.completed,end.pending],[111,112,112,110]);
  const rows = [...(await archive(0)).rows,...(await archive(100)).rows];
  assert.deepEqual(rows.slice(0,4),saved);
  assert.deepEqual(rows.map(r=>r.sequence),Array.from({length:112},(_,i)=>i+1));
  assert.deepEqual(rows.map(r=>r.transaction),
    [...Array.from({length:111},(_,i)=>i+1).filter(id=>id!==6),112,6]);
  assert.ok(rows.slice(0,110).every(r=>!r.record.market));
  assert.ok(rows[110].record.market.some && rows[110].record.liquidity.some.commit.some);
  assert.equal(rows[111].record.market,null);
  assert.deepEqual(rows[111].record.output.block,paid.output.block);
  assert.equal(rows[111].record.output.fee_refusals,1);
  assert.equal(await ack(rows.slice(100)),true);
  assert.equal(await ack(rows.slice(0,100)),true);
  assert.equal((await pendingPage()).state.pending,0);

  await pulse(ctx.pic);
  await pulse(ctx.pic);
  const closed = await waitFor(ctx.pic,desk,4);
  assert.equal(closed.refund.state,4);
  assert.equal(await right.balance(alice),3044n-right.fee);
  const [last] = (await pendingPage()).rows;
  assert.deepEqual([last.sequence,last.transaction,last.record.liquidity.some.automatic],[113,113,true]);
  assert.deepEqual(last.record.refund.block,closed.refund.block);
  assert.deepEqual(await read('transaction_checkpoint'),check);
  assert.equal(await ack([last,last]),true);
  await pulse(ctx.pic,90_000);
  assert.equal((await pendingPage()).state.acknowledged,113);
  assert.equal((await pendingPage()).state.pending,0);
  assert.deepEqual((await archive(112)).rows,[last]);
  assert.equal(await right.balance(alice),3044n-right.fee);
  return 'C12 retained 110 settled and one fee hold. Indexed 111 slots, committed fresh LP, paid the hold and one automatic close. 113 distinct acknowledgements.';
}
