// Extra assertions for the reviewed, locally provisioned official-ledger fixture.
// Displaying wallet activity may only query the authenticated pool.
import assert from 'node:assert/strict';
import {ownerActivity,ActivityChanged} from '../../owner-activity/client.mjs';

export async function inspectOwner({alice,bob,ctx,registry,a,b}) {
  const {baseline,callAs,canisterId:pool}=ctx;
  let queries=0;
  const open=(owner,member=owner)=>ownerActivity({
    owner,pool,registry,creation:9n,ledgers:[a,b],wire:baseline.wire,
    query:(name,...args)=>{
      assert.equal(name,'owner_activity');
      queries++;
      return callAs(member,baseline,name,...args);
    },
  });
  const reader=open(alice);
  const old=await reader.page({limit:1});
  assert.ok(old.next);
  assert.deepEqual((await open(bob).page()).rows,[]);
  await assert.rejects(open(alice,bob).page(),/Wallet, pool or ledger mismatch/);
  const before=await collect(reader,false);
  const openBefore=await collect(reader,true);
  assert.deepEqual(before.filter(r=>!r.settled),openBefore);
  assert.deepEqual(openBefore.map(r=>r.id),[8n,7n]);
  assert.deepEqual(openBefore.map(r=>r.transaction),[9,8]);
  const [funding,withdraw]=openBefore.map(r=>r.legs[0]);
  assert.deepEqual([funding.ledger,funding.index,funding.gross,funding.reserved],
    [b.toText(),0,103n,0n]);
  assert.deepEqual([withdraw.ledger,withdraw.index,withdraw.gross,withdraw.reserved],
    [a.toText(),1,198n,198n]);
  for(const leg of [funding,withdraw]) {
    assert.deepEqual([leg.state,leg.block,leg.chargedFee,leg.confirmedNet,leg.nextActor,leg.guidance.method],
      ['unknown',null,0n,0n,'owner','reconcile_at']);
    assert.match(leg.guidance.text,/Do not send again/);
  }
  assert.equal(old.pendingFunding,1);
  assert.deepEqual(old.assets.map(x=>[x.available,x.reserved]),[[0n,198n],[0n,0n]]);
  // Both attempts concern the same destination and amount. Block 6 belongs
  // only to request 3. It cannot settle the later request 7.
  const paid=before.find(r=>r.id===3n).legs[0];
  assert.deepEqual(paid.destination,withdraw.destination);
  assert.deepEqual([paid.gross,paid.confirmedNet,paid.block],[198n,196n,6n]);
  assert.deepEqual(withdraw.destination.subaccount,Array.from({length:32},(_,i)=>i+1));
  assert.deepEqual(before.find(r=>r.id===4n).legs.map(x=>x.confirmedNet),[4000n,2992n,983n]);
  let resolved;
  return async function verify(stage) {
    if(stage==='recovered') {
      await assert.rejects(reader.page({cursor:old.next}),ActivityChanged);
      reader.invalidate();
      await assert.rejects(reader.page(),/disconnected/);
    } else assert.equal(stage,'acknowledged');
    const fresh=open(alice);
    const all=await collect(fresh,false);
    assert.deepEqual(all.slice(1),before.slice(1));
    assert.deepEqual(await collect(fresh,true),[openBefore[1]]);
    const [leg]=all[0].legs;
    assert.deepEqual([leg.state,leg.block,leg.chargedFee,leg.confirmedNet,leg.guidance,all[0].decision],
      ['paid',5n,3n,100n,null,'deposited']);
    const page=await fresh.page();
    assert.equal(page.pendingFunding,0);
    assert.deepEqual(page.assets.map(x=>[x.available,x.reserved]),[[0n,198n],[100n,0n]]);
    if(stage==='recovered') resolved=all;
    else {
      assert.deepEqual(all,resolved);
      console.log('ICRC_OWNER',JSON.stringify({pool:baseline.wasmSha256,queries,requests:all.length,
        recovered:8,archivedBlock:5,credit:100,reserved:198,unresolved:7,privateAcks:8}));
    }
  };
}

async function collect(reader,pendingOnly) {
  let cursor=null;
  const rows=[];
  let examined=0;
  do {
    const page=await reader.page({cursor,limit:2,pendingOnly});
    rows.push(...page.rows);
    cursor=page.next;
    examined+=page.examined;
    assert.ok(examined<=7);
  } while(cursor);
  assert.equal(examined,7);
  if(!pendingOnly) assert.deepEqual(rows.map(row=>row.id),[8n,7n,6n,4n,3n,2n,1n]);
  return rows;
}
