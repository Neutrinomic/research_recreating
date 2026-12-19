import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {ActivityChanged,ownerActivity} from './client.mjs';

const [owner,pool,registry,a,b] = [1,2,3,4,5].map(x => Principal.fromUint8Array(Uint8Array.of(x,1)));
const bytes = p => p.toUint8Array();
const method = {methodName:'owner_activity',mode:'query'};
const params = {owner,pool,registry,creation:19n,ledgers:[a,b],wire:{owner_activity:method}};
const none = () => ({state:0,gross:0n,fee:0n,block:null,execution:null});
function row(n=3,state=4) {
  const output = {state,gross:40n,fee:2n,block:state===4 ? {some:0n} : null,
    execution:[2,3,4,8].includes(state) ? {some:0n} : null};
  const status = {id:BigInt(n),route:5,zero_for_one:true,decision:6,minimum:0n,partial:false,
    subaccount:[],expires:10n,requested:40n,fee:0n,gross:0n,used:0n,tick:0,
    settled:[4,5,6].includes(state),funding:none(),output,refund:none()};
  return {transaction:n,operation:{status,created:1n,op:0,position:0n,order:0n,order_state:0,
    automatic:false,other:null,limit:null}};
}
function page(rows=[row()],options={}) {
  return {some:{owner:bytes(owner),pool:bytes(pool),registry:bytes(registry),creation:19n,
    ledger0:bytes(a),ledger1:bytes(b),records:41n,mode:0,can_exit:true,paused:false,retired:false,
    balances:{available0:12n,available1:9n,reserved0:0n,reserved1:0n,high:3n},
    pending_funding:0,examined:rows.length,next:[],rows,...options}};
}
const client = (...answers) => ownerActivity({...params,query:async (name,...args)=>{
  assert.equal(name,method.methodName);
  return answers.shift();
}});
test('block and execution zero survive, no fee on a refused withdrawal',async()=>{
  const {rows,assets,complete} = await client(page([row(),row(1,5)])).page();
  const [paid,released] = rows.map(r => r.legs[0]);
  assert.deepEqual([paid.confirmedNet,paid.chargedFee,paid.block,paid.execution],[38n,2n,0n,0n]);
  assert.deepEqual([released.releasedCredit,released.chargedFee],[40n,0n]);
  assert.equal(assets[0].available,12n);
  assert.ok(complete);
});
test('a later page must account for pending amounts even after an empty page',async()=>{
  const first=page([],{examined:2,next:[1n,0n,0n]}), last=page([row(1,3)]);
  first.some.balances.reserved0 = last.some.balances.reserved0 = 40n;
  const calls = [];
  const view=ownerActivity({...params,query:async (...args)=>{
    calls.push(args);
    return calls.length === 1 ? first : last;
  }});
  const p=await view.page({limit:2,pendingOnly:true});
  assert.equal(p.complete,false);
  assert.deepEqual(Object.keys(p.next),[]);
  assert.equal(p.assets[0].reserved,40n);
  first.some.next[0]=0n;
  const q=await view.page({cursor:p.next,pendingOnly:true});
  assert.equal(q.rows[0].legs[0].guidance.method,'reconcile_at');
  assert.equal(q.rows[0].legs[0].chargedFee,0n);
  assert.equal(q.complete,true);
  assert.deepEqual(calls,[['owner_activity',[],2,true],['owner_activity',[1n,0n,0n],16,true]]);
});
test('reader binds pool, owner, creation, token order and exact query',async()=>{
  for (const field of ['registry','owner','pool','ledger0','ledger1','creation']) {
    await assert.rejects(client(page(undefined,{[field]:field==='creation'?3n:bytes(pool===params[field]?a:pool)})).page());
  }
  for(const override of [{wire:{}},{wire:{owner_activity:{...method,mode:'update'}}},
      {wire:{owner_activity:{...method,methodName:'other'}}},{owner:Principal.anonymous()},
      {owner:Principal.managementCanister()},{ledgers:[a,a]},{creation:0n}]) {
    assert.throws(()=>ownerActivity({...params,query:async()=>null,...override}));
  }
  await assert.rejects(client(null).page(),/unavailable/);
});
test('invalid input, changed filters and foreign cursors fail before any further query',async()=>{
  const view=client(page([row()],{next:[1n,0n,0n]}));
  for (const p of [{limit:0},{limit:33},{limit:1.5},{pendingOnly:1}]) {
    await assert.rejects(view.page(p),/Invalid page/);
  }
  const {next:cursor}=await view.page({limit:1});
  await assert.rejects(view.page({cursor,pendingOnly:true}),/cursor/);
  await assert.rejects(client().page({cursor}),/cursor/);
  await assert.rejects(view.page({cursor:{}}),/cursor/);
});
test('balances, records, permission or pause changes discard mixed snapshots',async()=>{
  for (const patch of [{records:42n},{paused:true},{can_exit:false},{mode:1},{retired:true},
    {pending_funding:1},{balances:{...page().some.balances,available1:0n}}]) {
    const view=client(page([row()],{next:[1n,0n,0n]}),page([row(1)],patch));
    const {next:cursor}=await view.page({limit:1});
    await assert.rejects(view.page({cursor}),ActivityChanged);
  }
});
test('disconnect while awaiting a response makes the reader unusable',async()=>{
  let done;
  const view=ownerActivity({...params,query:()=>new Promise(resolve=>{done=resolve;})});
  const reading=view.page();
  view.invalidate();
  done(page());
  await assert.rejects(reading,/disconnected/);
  await assert.rejects(view.page(),/disconnected/);
});
test('decline inconsistent settlement, ordering, destinations and continuations',async()=>{
  const bad = [
    p=>{p.rows[0].operation.status.output.block=null;},
    p=>{p.rows[0].operation.status.output.gross=39n;},
    p=>{p.rows[0].operation.status.subaccount=[1];},
    p=>{p.rows[0].operation.automatic=true;},
    p=>{p.rows[0].operation.status.route=7;},
    p=>{p.rows[0].operation.status.settled=false;},
    p=>{p.rows[0].operation.status.id=0n;},
    p=>{p.balances.reserved0=1n;},
    p=>{p.balances.high=8n;},
    p=>{p.next=[3n,0n,0n];}, p=>{p.next=[0n,0n,0n];}, p=>{p.next=[2n];},
    p=>{p.pending_funding=1;}, p=>{p.examined=0;}, p=>{p.mode=2;},
  ];
  for (const change of bad) {
    const p=page();
    change(p.some);
    await assert.rejects(client(p).page({limit:1}));
  }
  await assert.rejects(client(page([row(),row()])).page());
  await assert.rejects(client(page([row(3,8)])).page(),/Excess/);
  await assert.rejects(client(page()).page({pendingOnly:true}));
  const again=page([],{next:[1n,0n,0n],examined:1});
  const v=client(again,again);
  const p=await v.page({limit:1,pendingOnly:true});
  await assert.rejects(v.page({cursor:p.next,limit:1,pendingOnly:true}),/Non-advancing/);
});
test('automatic LP exit keeps both token legs, with dispute distinct from available dust',async()=>{
  const p=page();
  const o=p.some.rows[0].operation;
  Object.assign(o,{op:9,automatic:true,position:8n,order:7n,order_state:3});
  Object.assign(o.status,{route:6,decision:7,requested:0n,settled:false,
    output:{...none(),gross:1n,fee:2n,state:6},refund:row(1,8).operation.status.output});
  p.some.balances.reserved1=40n;
  const {rows:[r]}=await client(p).page();
  assert.ok(r.automatic);
  assert.equal(r.label,'Automatic order exit');
  assert.deepEqual(r.legs.map(l=>[l.ledger,l.releasedCredit,l.reserved]),
    [[a.toText(),1n,0n],[b.toText(),0n,40n]]);
  assert.equal(r.legs[1].next,'investigate');
});
