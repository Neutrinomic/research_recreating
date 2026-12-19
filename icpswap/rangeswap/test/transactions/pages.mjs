// Private transactions stay separate from the public fill stream and from
// financial state. Use only disposable local PocketIC canisters.
import {Assert} from 'node:assert';
// RSX decodes records into maps with null prototypes. Keep strict field types.
const assert = new Assert({strict:true,skipPrototype:true});
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, named} from '../rehearse.mjs';
import {bytes, populate, reader, some} from './populate.mjs';
import {retained} from './keep.mjs';
export {args} from './populate.mjs';

export async function collect(read) {
  const page = await read('transaction_archive',0,some(101));
  assert.equal(page.rows.length,100);
  const rest = await read('transaction_archive',100,null);
  assert.deepEqual(rest.state,page.state);
  assert.deepEqual(await read('read_transactions',some(0),null),page);
  return {state:page.state,rows:[...page.rows,...rest.rows]};
}

export async function seed(ctx) {
  const read = reader(ctx,ctx.baseline);
  const base = await read('get_swap_record_state');
  assert.equal(base.completed,0);
  assert.equal(base.creation,0n);
  assert.deepEqual((await read('transaction_archive',0xffffffff,null)).rows,[]);
  const f = await populate(ctx);
  const {left,right,admin,taker} = f;
  const {state,rows} = await collect(read);
  const {pool,creation} = state;
  const ack = batch => read('delete_synced_data',pool,creation,batch);
  const pending = () => read('get_pending_sync_data',null);
  const check = await read('transaction_checkpoint');
  assert.equal(check.height,0n);
  assert.deepEqual([...check.hash],Array(32).fill(0));
  assert.deepEqual(state,{
    pool:bytes(ctx.canisterId),creation:1n,ledger0:bytes(left.id),ledger1:bytes(right.id),
    legacy_end:0,legacy_total:0,scanned:0,visible:110,completed:110,pending:110,acknowledged:0,paused:false,
  });
  assert.deepEqual(rows.map(r=>r.sequence),Array.from({length:110},(_,i)=>i+1));
  assert.deepEqual(rows.map(r=>r.transaction),rows.map(r=>r.sequence+(r.sequence>5?1:0)));
  assert.ok(rows.every(r=>r.record.market?.some));
  const first = {state,rows:rows.slice(0,100)};
  assert.deepEqual(await pending(),first);
  assert.deepEqual(await read('read_transactions',null,some(200)),first);
  assert.deepEqual((await read('get_pending_sync_data',some(0))).rows,[]);
  assert.deepEqual((await read('transaction_archive',0,some(0))).rows,[]);
  assert.deepEqual((await read('transaction_archive',0xffffffff,null)).rows,[]);
  assert.deepEqual((await read('transaction_archive',109,some(1))).rows,[rows.at(-1)]);
  const staff = named('transaction-operator'), observer = named('temporary-exporter');
  assert.equal(await admin('set_access',bytes(staff),3),true);
  const denied = async who => {
    const call = reader(ctx,ctx.baseline,who);
    for (const args of [
      ['get_swap_record_state'],['get_pending_sync_data',null],['transaction_checkpoint'],
      ['transaction_archive',0,null],['read_transactions',null,some(100)],
      ['prepare_transaction_index',100],['delete_synced_data',pool,creation,[rows[0]]],
    ]) await assert.rejects(call(...args),/controller required/);
  };
  for (const who of [Principal.anonymous(),alice,bob,staff,named('order-registry'),observer]) await denied(who);
  const controllers = list => ctx.pic.updateCanisterSettings({
    canisterId:ctx.canisterId,sender:ctx.sender,controllers:list,
  });
  await controllers([ctx.sender,observer]);
  try {
    assert.deepEqual(await reader(ctx,ctx.baseline,observer)('read_transactions',null,null),first);
  } finally {
    await controllers([ctx.sender]);
  }
  await denied(observer);
  const before = await retained(taker);
  assert.equal((await admin('set_dispatch_paused',true)).paused,true);
  const paused = {...state,paused:true};
  assert.deepEqual(await read('prepare_transaction_index',100),paused);
  assert.deepEqual(await read('read_transactions',null,null),{...first,state:paused});
  assert.equal(await ack(first.rows),false);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  assert.equal(await read('delete_synced_data',bytes(alice),creation,first.rows),false);
  assert.equal(await read('delete_synced_data',pool,creation+1n,first.rows),false);
  assert.equal(await ack(rows.slice(0,101)),false);
  for (const mutate of [
    r=>{r.transaction++;},r=>{r.sequence=0;},r=>{r.sequence=111;},
    r=>{r.record.owner=bytes(alice);},r=>{r.record.market.some.tick++;},
    r=>{r.record.liquidity.some.commit=null;},r=>{r.record.output.gross++;},
  ]) {
    const batch = structuredClone(first.rows);
    mutate(batch.at(-1));
    assert.equal(await ack(batch),false);
  }
  assert.equal(await ack([]),true);
  assert.deepEqual(await pending(),first);
  const sparse = [rows.at(-1),rows[0],rows[0]];
  assert.equal(await ack(sparse),true);
  assert.equal(await ack(sparse),true);
  const gap = {...state,pending:108,acknowledged:2};
  assert.deepEqual(await pending(),{state:gap,rows:rows.slice(1,101)});
  assert.equal(await ack(first.rows),true);
  assert.equal(await ack(first.rows),true);
  const remainder = {state:{...state,pending:9,acknowledged:101},rows:rows.slice(100,109)};
  assert.deepEqual(await pending(),remainder);
  assert.deepEqual(await collect(read),{state:remainder.state,rows});
  assert.deepEqual(await retained(taker),before);
  assert.equal(await left.balance(bob),0n);
  assert.equal(await right.balance(alice),0n);
  return {...f,check,rows,remainder};
}
