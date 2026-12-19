// Local integration only. No pool.configure, fabricated fills or injected state.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,install,intent,waitFor} from '../../../test/rehearse.mjs';
import {active,loadPool} from '../../registry/test/rehearse.mjs';
import {bytes,client,digest} from '../../registry/test/wallet.mjs';
import {image,liquidity} from '../../index/test/rehearse.mjs';
import {adapter} from '../../index/test/consent.mjs';
export {args} from '../../../test/chunked.mjs';

const owner=bytes(alice), recipient=bytes(bob);
const address=raw=>Principal.fromUint8Array(raw).toText();
const some=value=>({some:value});
const row=obj=>Object.assign(Object.create(null),obj);
async function until(pic,read,predicate,label) {
  for (let i=0;i<80;i++) {
    const value=await read();
    if (predicate(value)) return value;
    await pic.tick(2);
  }
  assert.fail(label);
}

async function trade(ctx,peer,build,catalog) {
  const {pic}=ctx;
  const {id,gov,wire,bank,token,found}=peer;
  const pool=bytes(id);
  const admin=client(pic,id,wire,gov), desk=client(pic,id,wire,alice);
  const wallet=adapter({...ctx,baseline:build,canisterId:id});
  assert.equal(await admin('set_mode',0),true);
  const {fee0,fee1}=await desk('metadata');
  const expires=await deadline(pic);
  const order=address(found.ledger0)===bank.id.toText()?[bank,token]:[token,bank];
  assert.deepEqual(order.map(t=>bytes(t.id)),[found.ledger0,found.ledger1]);
  assert.deepEqual(order.map(t=>t.fee),[fee0,fee1]);
  for (const [i,t] of order.entries()) {
    await t.mint(alice,16000n+2n*t.fee);
    const approved=await t.as(alice).icrc2_approve({spender:{owner:id,subaccount:[]},
      amount:16000n+t.fee,expected_allowance:[0n],expires_at:[],from_subaccount:[],
      fee:[t.fee],memo:[],created_at_time:[]});
    assert.ok('Ok' in approved);
    const req=intent(i+1,4,16000n,{zero_for_one:i===0,fee0,fee1,expires});
    const message=await wallet.text(alice,['submit',req]);
    for (const expected of [alice.toText(),id.toText(),t.id.toText(),'ICRC-2 spender','16000 atoms of token '+i])
      assert.ok(message.includes(expected),expected);
    assert.equal(await desk('submit',req),0);
    assert.equal((await waitFor(pic,desk,req.id)).decision,5);
    assert.equal(await t.balance(alice),0n);
    assert.equal(await t.balance(id),16000n);
  }
  const lp=(n,op,data)=>liquidity({pic,desk,expires},n,op,{fee0,fee1,...data});
  for (const n of [3n,4n]) await lp(n,1,{lower:-60,upper:60,desired0:1500n,desired1:1500n});
  assert.equal(await catalog('refresh',pool,8),true);
  const meta=async()=> (await catalog('metadata',pool)).some;
  const positions=async (who,rev)=>(await catalog('positions',pool,who,rev,0n,8)).some.map(r=>r.id);
  const old=(await meta()).published.some;
  assert.deepEqual(await positions(owner,old),[1n,2n]);
  assert.equal(await catalog('refresh',pool,1),true);
  assert.equal((await meta()).cursor,1n);
  await lp(5n,6,{position:1n,other:recipient});
  assert.deepEqual((await desk('position',1n)).owner,recipient);
  assert.equal(await catalog('refresh',pool,1),true);
  const restarted=await meta();
  assert.ok(restarted.dirty && restarted.cursor===1n && restarted.records>old);
  assert.deepEqual(await positions(owner,old),[1n,2n]);
  assert.deepEqual(await catalog('get_user_pools',recipient),[]);
  assert.equal(await catalog('refresh',pool,8),true);
  const revision=(await meta()).published.some;
  assert.equal(revision,restarted.records);
  assert.equal(await catalog('positions',pool,owner,old,0n,8),null);
  assert.deepEqual(await positions(owner,revision),[2n]);
  assert.deepEqual(await positions(recipient,revision),[1n]);
  assert.deepEqual(await catalog('get_user_pools',recipient),[pool]);
  assert.equal(await ctx.callAs(bob,ctx.baseline,'remove_if_empty',pool),false);

  const items=[];
  async function swap(amount,zero_for_one,partial=false) {
    const sequence=BigInt(items.length+1), n=sequence+5n;
    const q=await desk('quote',zero_for_one,amount);
    assert.ok(q.gross>0n && q.fee>0n && q.used>0n);
    assert.equal(q.used<amount,partial);
    const tx=['submit',intent(n,0,amount,{fee0,fee1,expires,zero_for_one,minimum:q.gross,partial})];
    const before=[await desk('balances'),await desk('metadata'),await desk('activity_status')];
    const message=await wallet.text(alice,tx);
    for (const expected of [alice.toText(),id.toText(),'Swap available',amount+' atoms of token '+(zero_for_one?0:1),
      q.gross+' atoms of token '+(zero_for_one?1:0),'3000 ppm']) assert.ok(message.includes(expected),expected);
    if (partial) assert.ok(message.includes('Partial fill allowed'));
    assert.deepEqual([await desk('balances'),await desk('metadata'),await desk('activity_status')],before);
    assert.equal(await desk(...tx),0);
    const op=await waitFor(pic,desk,n);
    assert.deepEqual([op.decision,op.used,op.gross,op.fee],[2,q.used,q.gross,q.fee]);
    const fill=row({zero_for_one,requested:amount,effective:q.used,minimum:q.gross,
      swap_fee:q.fee,residual:amount-q.used,gross:q.gross});
    assert.deepEqual((await desk('activity_record',sequence)).some,fill);
    items.push(row({sequence,fill}));
  }
  await swap(100n,true);
  await swap(50n,false);
  await swap(12000n,true,true);
  return {desk,admin,items,swap,revision};
}

async function snapshot(peer,desk) {
  const {id,bank,token}=peer;
  return [await desk('metadata'),await desk('balances'),await desk('position',1n),
    await desk('position',2n),await bank.balance(id),await token.balance(id),
    await bank.balance(alice),await token.balance(alice)];
}

async function transactions(peer,admin,desk,items) {
  const {id,creation}=peer;
  const pool=bytes(id);
  const page=await admin('read_transactions',null,null);
  assert.deepEqual(await admin('get_pending_sync_data',null),page);
  assert.deepEqual(await admin('transaction_archive',0,null),page);
  const {state,rows}=page;
  assert.deepEqual([state.pool,state.creation,state.pending,state.completed,state.acknowledged,rows.length],
    [pool,creation,9,9,0,9]);
  for (const [i,{sequence,transaction,record}] of rows.entries()) {
    assert.deepEqual([sequence,transaction,record.id,record.owner],[i+1,i+1,BigInt(i+1),owner]);
    if (i<2) assert.equal(record.decision,5);
    else if (i<5) {
      const lp=record.liquidity.some;
      assert.equal(lp.op,i===4?6:1);
      assert.deepEqual(lp.commit.some.owner,owner);
      if (i===4) assert.deepEqual(lp.other,recipient);
    } else {
      const f=items[i-5].fill;
      assert.equal(record.market.some.tier,3000);
      assert.deepEqual([record.route,record.decision,record.zero_for_one,record.requested,record.used,
        record.minimum,record.gross,record.fee,record.residual,record.partial],
        [0,2,f.zero_for_one,f.requested,f.effective,f.minimum,f.gross,f.swap_fee,f.residual,f.residual>0n]);
    }
  }
  for (const args of [['get_pending_sync_data',null],['read_transactions',null,null],
    ['transaction_archive',0,null],['delete_synced_data',pool,creation,rows]])
    await assert.rejects(desk(...args),/controller required/);
  const ack=(data,origin=creation)=>admin('delete_synced_data',pool,origin,data);
  assert.equal(await ack(rows,creation+1n),false);
  const last=rows.at(-1);
  assert.equal(await ack([...rows.slice(0,-1),{...last,record:{...last.record,id:0n}}]),false);
  assert.deepEqual(await admin('get_pending_sync_data',null),page);
  // Retain a copy throughout this disposable test, including across catalog KEEP.
  assert.equal(await ack(rows),true);
  assert.equal(await ack(rows),true);
  assert.deepEqual((await admin('read_transactions',null,null)).rows,[]);
  assert.deepEqual((await admin('read_transactions',some(0),null)).rows,rows);
  return rows;
}

export async function seed(ctx) {
  const {pic,baseline,sender}=ctx;
  assert.ok(process.env.RANGESWAP_REGISTRY_DIR && process.env.RANGESWAP_POOL_DIR);
  const registry=await image('registry',process.env.RANGESWAP_REGISTRY_DIR);
  const registryId=await install(ctx,registry.wasm,registry.constructor.encode([null]));
  const build=await loadPool();
  const peer=await active({...ctx,baseline:registry,canisterId:registryId},build);
  const pool=bytes(peer.id);
  const catalog=(...args)=>ctx.call(baseline,...args);
  assert.equal(await catalog('register',pool,bytes(registryId)),true);
  assert.equal((await catalog('metadata',pool)).some.creation,peer.creation);
  const {admin,desk,items,swap,revision}=await trade(ctx,peer,build,catalog);

  // The consumer is a dedicated instance of the same prepared pool Wasm.
  // It receives authenticated Reactor batches. The catalog separately pulls fills.
  const sinkId=await install(ctx,build.wasm,build.arg);
  const sink=client(pic,sinkId,build.wire,sender);
  await assert.rejects(desk('configure_activity',bytes(sinkId),false),/controller required/);
  assert.equal(await sink('configure_activity',pool,true),true);
  assert.equal(await admin('configure_activity',bytes(sinkId),false),true);
  await sink('set_dispatch_paused',true);
  await assert.rejects(desk('flush_activity_batch',3),/controller required/);
  assert.equal(await admin('flush_activity_batch',3),3);
  const pending=async()=>until(pic,()=>desk('activity_status'),s=>s.pending && s.outgoing===0n,'transport did not settle');
  assert.equal((await pending()).confirmed,0n);
  const inbox=await sink('activity_status');
  assert.deepEqual([inbox.count,inbox.incoming],[0n,1n]);
  // New activity may commit while the first batch is awaiting its application receipt.
  await swap(100n,false);
  assert.equal(await admin('flush_activity_batch',4),0);
  assert.equal(await desk('flush_activity'),false);
  const before=await snapshot(peer,desk);
  for (const [method,arg] of [['ingest',4],['acknowledge',1n]])
    await assert.rejects(ctx.callAs(alice,baseline,method,pool,arg),/controller required/);
  assert.equal(await catalog('ingest',pool,2),true);
  const cap=async()=> (await catalog('fill_capacity',pool)).some;
  const half=await cap();
  assert.deepEqual([half.count,half.observed_count,half.observed_backlog,half.catalog_count],[2n,4n,2n,2n]);
  assert.deepEqual(await catalog('pending',pool,null),items.slice(0,2));
  assert.equal(await catalog('acknowledge',pool,2n),false);
  assert.equal(await catalog('ingest',pool,8),true);
  assert.equal(await catalog('ingest',pool,8),true);
  assert.deepEqual(await catalog('activity',pool,0n,8),items);
  const full=await cap();
  assert.deepEqual([full.observed_backlog,full.catalog_count],[0n,4n]);
  const totals=(await catalog('totals',pool)).some;
  const sum=(side,key)=>[items.filter(({fill:f})=>f.zero_for_one===side).reduce((a,{fill:f})=>a+f[key],0n),0n];
  assert.deepEqual([totals.input0,totals.input1,totals.output0,totals.output1,totals.fees0,totals.fees1],
    [sum(true,'effective'),sum(false,'effective'),sum(false,'gross'),sum(true,'gross'),sum(true,'swap_fee'),sum(false,'swap_fee')]);
  assert.equal(await catalog('acknowledge',pool,1n),true);
  const rows=await transactions(peer,admin,desk,items);
  assert.deepEqual(await catalog('pending',pool,null),items.slice(1));
  assert.equal((await pending()).confirmed,0n);
  assert.equal((await sink('activity_status')).count,0n);
  assert.equal(await catalog('refresh',pool,1),true);
  const checkpoint=(await catalog('metadata',pool)).some;
  assert.deepEqual([checkpoint.published.some,checkpoint.cursor,checkpoint.dirty],[revision,1n,true]);
  assert.deepEqual(await snapshot(peer,desk),before);
  console.log('CATALOG13_POOL_SHA256',digest(build.wasm));
  return {pool,checkpoint,items,peer,desk,admin,sink,rows,before,totals:(await catalog('totals',pool)).some};
}

export async function verify({state,current,call,pic}) {
  const {pool,checkpoint,items,peer,desk,admin,sink,rows,before,totals}=state;
  const catalog=(...args)=>call(current,...args);
  assert.deepEqual((await catalog('metadata',pool)).some,checkpoint);
  assert.deepEqual((await catalog('totals',pool)).some,totals);
  assert.deepEqual(await catalog('pending',pool,null),items.slice(1));
  assert.equal(await catalog('acknowledge',pool,1n),true);
  assert.equal(await catalog('acknowledge',pool,4n),false);
  for (const n of [2n,3n,4n]) assert.equal(await catalog('acknowledge',pool,n),true);
  assert.equal(await catalog('ingest',pool,8),true);
  assert.deepEqual(await catalog('pending',pool,null),[]);
  assert.equal((await desk('activity_status')).confirmed,0n);
  assert.equal((await sink('activity_status')).count,0n);
  await sink('set_dispatch_paused',false);
  const confirmed=async n=>until(pic,()=>desk('activity_status'),s=>s.confirmed===n && !s.pending,'missing Reactor receipt '+n);
  assert.equal((await confirmed(3n)).count,4n);
  assert.equal((await sink('activity_status')).count,3n);
  assert.equal(await sink('activity_record',4n),null);
  assert.equal(await desk('flush_activity'),true);
  assert.equal((await confirmed(4n)).count,4n);
  assert.equal(await admin('flush_activity_batch',4),0);
  assert.equal(await desk('flush_activity'),false);
  assert.equal((await sink('activity_status')).count,4n);
  for (const {sequence,fill} of items) {
    assert.deepEqual((await sink('activity_record',sequence)).some,fill);
    assert.deepEqual((await desk('activity_record',sequence)).some,fill);
  }
  assert.deepEqual(await catalog('activity',pool,0n,8),items);
  assert.equal(await catalog('refresh',pool,8),true);
  const meta=(await catalog('metadata',pool)).some;
  assert.deepEqual([meta.dirty,meta.published.some,meta.positions],[false,checkpoint.records,2n]);
  for (const [who,n] of [[owner,2n],[recipient,1n]]) {
    assert.deepEqual((await catalog('positions',pool,who,meta.records,0n,8)).some.map(r=>r.id),[n]);
    assert.deepEqual(await catalog('get_user_pools',who),[pool]);
  }
  const archive=await admin('transaction_archive',0,null);
  assert.deepEqual(archive.rows,rows);
  assert.deepEqual([archive.state.pending,archive.state.acknowledged],[0,9]);
  assert.deepEqual(await snapshot(peer,desk),before);
  const result={transactions:rows.length,positions:Number(meta.positions),fills:items.length,
    partialResidual:Number(items[2].fill.residual),catalogSaved:Number((await catalog('totals',pool)).some.saved),
    reactorConfirmed:Number((await desk('activity_status')).confirmed)};
  assert.equal(result.catalogSaved,4);
  console.log('CATALOG13_RESULT',JSON.stringify(result));
  return 'Catalog KEEP preserved a staged ownership scan and unacknowledged fills while Reactor was paused.';
}
