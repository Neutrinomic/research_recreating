// Simultaneous J19/J20. Catalog and private export can each advance
// while an independent Reactor consumer has only accepted a frame.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {client, bytes, digest, install} from '../registry/test/wallet.mjs';
import {loadPool} from '../registry/test/rehearse.mjs';
import {openMarket} from '../fees-v5/test/rehearse.mjs';
import {installPeer} from '../fees-v5/test/registry.mjs';
import {protocol} from '../fees-v5/test/protocol.mjs';
import {createClaimReader} from '../protocol-claims/client.mjs';
export {args} from '../../test/chunked.mjs';

const assert = new Assert({strict:true,skipPrototype:true});

async function delivery(pic, producer, consumer, done) {
  for (let i=0;i<64;i++) {
    await pic.tick(3);
    const a=await producer('activity_status'), b=await consumer('activity_status');
    if (a.outgoing===0n && (done ? a.confirmed===1n && !a.pending : a.pending && b.incoming===1n)) {
      assert.deepEqual([a.count,a.confirmed,b.incoming,b.count],
        done ? [1n,1n,0n,1n] : [1n,0n,1n,0n]);
      return [a.confirmed,b.incoming,b.count].map(Number);
    }
  }
  assert.fail('No expected Reactor receipt in 192 ticks');
}

export async function seed(ctx) {
  const {pic,sender,canisterId:receiver}=ctx;
  const {gov,registry,pool,id,wire,a,b,asPoolOwner,found}=await openMarket(ctx);
  const admin=client(pic,id,wire,gov), guest=client(pic,id,wire,Principal.anonymous());
  const catalog=await installPeer(ctx,'catalog',process.env.RANGESWAP_CATALOG_DIR);
  const index=client(pic,catalog.id,catalog.wire,sender);
  const image=await loadPool();
  assert.equal(digest(image.wasm),Buffer.from(found.hash).toString('hex'));
  const mirror=await install(ctx,image.wasm,image.arg);
  const peer=client(pic,mirror,image.wire,sender);
  const roles=[gov,registry,sender,id,a.id,b.id,receiver,catalog.id,mirror];
  assert.equal(new Set(roles.map(p=>p.toText())).size,roles.length);
  const address=bytes(id), creation=found.creation;
  assert.equal(await index('register',address,bytes(registry)),true);
  assert.equal(await peer('configure_activity',address,true),true);
  assert.equal(await admin('configure_activity',bytes(mirror),false),true);
  await peer('set_dispatch_paused',true);
  const reader=createClaimReader({pool:address,creation,ledger0:bytes(a.id),ledger1:bytes(b.id),wire,query:guest});
  assert.equal((await reader.state()).high,0);
  await protocol(ctx,{gov,registry,pool:id,a,b,asPoolOwner});
  const claim=await reader.page();
  assert.deepEqual([claim.complete,claim.totals,claim.receiver],[true,[11n,0n],bytes(receiver)]);
  assert.equal(await a.balance(receiver),9n);
  const fill=(await guest('activity_record',1n)).some;
  assert.equal(fill.effective,20000n);
  const pending=()=>admin('get_pending_sync_data',null);
  const before=await pending();
  assert.deepEqual([before.state.completed,before.state.pending,before.state.acknowledged],[6,6,0]);
  await assert.rejects(guest('transaction_archive',0,null),/controller required/);
  const money=async()=>Promise.all([id,receiver,mirror,catalog.id,sender].flatMap(owner=>
    [a.balance(owner),b.balance(owner)]));
  const balance=await money();
  assert.deepEqual(balance.slice(4,8),[0n,0n,0n,0n]);

  assert.equal(await pool('flush_activity'),true);
  const paused=await delivery(pic,pool,peer,false);
  assert.equal(await pool('flush_activity'),false);
  assert.equal(await peer('activity_record',1n),null);
  for (let n=0;n<2;n++) {
    assert.equal(await index('ingest',address,8),true);
    assert.deepEqual((await index('activity',address,0n,8)).map(r=>r.fill),[fill]);
    assert.equal(await index('acknowledge',address,1n),true);
    assert.deepEqual(await index('pending',address,null),[]);
  }
  assert.deepEqual(await pending(),before);
  const acknowledge=(c)=>admin('delete_synced_data',address,c,before.rows);
  assert.equal(await acknowledge(creation+1n),false);
  assert.deepEqual(await pending(),before);
  assert.equal(await acknowledge(creation),true);
  assert.equal(await acknowledge(creation),true);
  const after=await pending();
  assert.deepEqual([after.rows,after.state.pending,after.state.acknowledged],[[],0,6]);
  assert.deepEqual((await admin('transaction_archive',0,null)).rows,before.rows);
  assert.deepEqual(await delivery(pic,pool,peer,false),paused);
  assert.deepEqual(await money(),balance);

  await peer('set_dispatch_paused',false);
  const confirmed=await delivery(pic,pool,peer,true);
  assert.equal(await pool('flush_activity'),false);
  assert.deepEqual((await peer('activity_record',1n)).some,fill);
  assert.equal(await peer('activity_record',2n),null);
  const totals=(await index('totals',address)).some;
  assert.deepEqual([totals.count,totals.saved],[1n,1n]);
  assert.deepEqual(await reader.page(),claim);
  assert.deepEqual(await pending(),after);
  assert.deepEqual(await money(),balance);
  console.log('DELIVERY15',JSON.stringify({catalog:catalog.hash,mirror:digest(image.wasm),
    paused,confirmed,gross:Number(claim.totals[0]),net:Number(await a.balance(receiver)),
    effective:Number(fill.effective),catalogSaved:Number(totals.saved),acknowledged:after.state.acknowledged}));
}
