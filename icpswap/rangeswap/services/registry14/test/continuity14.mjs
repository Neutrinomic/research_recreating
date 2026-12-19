// Read the actual business rows and the exact records selected by the
// registry's batch observations. Every role here is a local PocketIC actor.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client} from '../../registry/test/wallet.mjs';

export const lp=state=>Principal.fromUint8Array(state.first.owner);

async function observations(admin,govern,state,n) {
  const blocks=[];
  let previous=0n;
  for(let id=1n;id<=BigInt(n);id++) {
    const event=(await govern('batch_observation',id,0)).some;
    if(id===1n) assert.deepEqual(event,state.permission);
    if(id===2n) assert.deepEqual(event,state.freeze);
    const index=event.observed.some;
    assert.ok(index===event.floor && index>previous);
    previous=index;
    assert.deepEqual([...(await govern('batch_status',id)).some.states],[3]);
    const page=(await admin('history_page',index,1)).ok;
    assert.deepEqual([page.chain,page.blocks.length,page.blocks[0].id],[0,1,index]);
    const {block}=page.blocks[0];
    const c=block.header.context;
    assert.deepEqual([c.index,c.chain,block.disclosure.tag],[index,0,'Original']);
    assert.deepEqual([...c.source],[...bytes(state.f.id)]);
    assert.ok(block.disclosure.value.payload.length>0);
    blocks.push(block);
  }
  return blocks;
}

async function ordinary(user,total,owner) {
  const rows=[];
  while(rows.length<total) {
    const p=await user('operation_page',BigInt(rows.length),32);
    assert.deepEqual(p.owner,owner);
    assert.equal(p.high,BigInt(total));
    assert.equal(p.rows.length,Math.min(32,total-rows.length));
    for(const row of p.rows) {
      rows.push(row);
      assert.equal(row.status.id,BigInt(rows.length));
      assert.equal(row.status.settled,true);
    }
    assert.deepEqual(p.next,rows.length<total?{some:BigInt(rows.length)}:null);
  }
  return rows;
}

export async function capture(ctx,state,image) {
  const {f,first,count}=state;
  const admin=client(ctx.pic,f.id,image.wire,f.gov);
  const user=client(ctx.pic,f.id,image.wire,lp(state));
  const rows=await ordinary(user,count+2,first.owner);
  const meta=await user('metadata');
  assert.equal(meta.mode,2);
  const tx=await admin('get_swap_record_state');
  assert.deepEqual([tx.creation,tx.pool,tx.completed,tx.acknowledged],[f.creation,bytes(f.id),count+2,0]);
  return {meta,rows,tx,balances:await user('balances'),cut:await admin('transaction_checkpoint'),
    blocks:await observations(admin,f.govern,state,2)};
}

export async function continuity(ctx,state,govern,retired) {
  const {f,first,count,next,previous,saved,ledgers}=state;
  const admin=client(ctx.pic,f.id,next.wire,f.gov);
  const user=client(ctx.pic,f.id,next.wire,lp(state));
  const old=client(ctx.pic,f.id,previous.wire,lp(state));
  const terms=await user('pool_terms');
  const meta=await user('metadata');
  const balances=await user('balances');
  const total=count+(retired?4:2);
  assert.deepEqual([terms.registry,terms.creation,terms.creator,terms.retired,terms.can_exit,meta.mode],
    [bytes(ctx.canisterId),f.creation,f.found.creator,retired,retired,retired?1:2]);
  const rows=await ordinary(old,total,first.owner);
  assert.deepEqual(rows.slice(0,count+2),saved.rows);
  const blocks=await observations(admin,govern,state,retired?5:2);
  assert.deepEqual(blocks.slice(0,2),saved.blocks);
  assert.deepEqual(await admin('transaction_checkpoint'),saved.cut);
  const tx=await admin('get_swap_record_state');
  if(retired) {
    assert.deepEqual(rows.slice(-2).map(row=>row.op),[1,4]);
    assert.deepEqual([tx.completed,tx.pending,tx.acknowledged],[total,total,0]);
  } else {
    assert.deepEqual(tx,saved.tx);
    assert.deepEqual(meta,saved.meta);
    assert.deepEqual(balances,saved.balances);
  }

  // This fixture admits only this LP's ordinary lane. No later request can
  // be inserted ahead of the saved prefix by a retry or the registry KEEP.
  let through=[];
  for(let end=total;end>0;end-=32) {
    const batch=rows.slice(Math.max(0,end-32),end).reverse();
    const page=(await user('owner_activity',through,32,false)).some;
    assert.deepEqual([page.owner,page.pool,page.registry,page.creation,page.ledger0,page.ledger1],
      [first.owner,bytes(f.id),bytes(ctx.canisterId),f.creation,...ledgers.map(l=>bytes(l.id))]);
    assert.deepEqual([page.records,page.balances,page.mode,page.retired,page.can_exit,page.paused,page.pending_funding],
      [meta.records,balances,meta.mode,retired,retired,false,0]);
    assert.equal(page.examined,batch.length);
    assert.deepEqual(page.rows.map(r=>r.transaction),batch.map(r=>Number(r.status.id)));
    assert.deepEqual(page.rows.map(r=>r.operation),batch);
    assert.deepEqual(page.next,end>32?[BigInt(end-32),0n,0n]:[]);
    const filtered=(await user('owner_activity',through,32,true)).some;
    assert.deepEqual({...filtered},{...page,rows:[]});
    through=page.next;
  }
  const creator=client(ctx.pic,f.id,next.wire,Principal.fromUint8Array(f.found.creator));
  assert.deepEqual((await creator('owner_activity',[],32,false)).some.rows,[]);
  assert.equal(await client(ctx.pic,f.id,next.wire,Principal.anonymous())('owner_activity',[],32,false),null);
  await assert.rejects(user('history_page',0n,1),/controller required/);
  assert.deepEqual(await user('metadata'),meta);
  assert.deepEqual(await user('balances'),balances);
}
