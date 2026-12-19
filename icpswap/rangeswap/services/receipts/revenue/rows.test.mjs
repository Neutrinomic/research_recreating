import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {paymentRow} from './rows.mjs';

const p = i=>Principal.fromUint8Array(Uint8Array.of(i,1));
const [service,recipient,ledger,pool,authority] = [1,2,3,4,5].map(p);
const bytes = id=>id.toUint8Array();
const scope = {kind:'receiver',id:10n,service:service.toText(),recipient:recipient.toText(),
  authority:authority.toText(),ledger:ledger.toText(),pool:pool.toText(),
  route:4,side:0,fee:2n,gross:10n,net:8n};
const pending = {kind:4,route:4,side:0,id:10n,allowance:false,recipient:bytes(recipient),amount:10n,
  sent_amount:8n,fee0:2n,fee1:3n,sent_at:21n,started:20n,actor:bytes(authority),nonce:3n,
  forced:false,stage:2,wallet_ok:false,wallet_block:0n,paid:0n,completed:0n,code:0};
const paid = {...pending,stage:6,wallet_ok:true,paid:8n,completed:23n};
function read(command,logs,patch={}) {
  const values = {
    info:{controller:true,receiver:bytes(service),paused:false},
    status:{ics:bytes(ledger),governance:bytes(recipient),count:5,active:command,
      completed:logs ? 11n : 9n},
    route:{pool:bytes(pool),token0:bytes(ledger),token1:bytes(authority)},
    logs,...patch,
  };
  return paymentRow(scope,async(method,...args)=>{
    if (method==='logs') assert.deepEqual(args,[9n,1]);
    if (method==='route') assert.deepEqual(args,[4]);
    return values[method];
  });
}
test('a command already logged at block zero remains paid after another command starts',async()=>{
  const held = await read(pending);
  assert.deepEqual([held.status,held.block,held.created],['pending',null,21n]);
  const final = await read({id:12n},[paid]);
  assert.deepEqual([final.status,final.block,final.created],['paid',0n,21n]);
  assert.deepEqual(final.context,held.context);
  assert.equal(final.context.actor,authority.toText());
});
test('eviction cannot substitute the nearest retained command',async()=>{
  for (const logs of [[],[{...paid,id:11n}],[paid,paid]])
    await assert.rejects(read({id:12n},logs),/evicted/);
});
test('a terminal success requires the verified block and exact net',async()=>{
  for (const patch of [{stage:2},{code:4},{wallet_ok:false},{wallet_block:null},
    {wallet_block:-1n},{completed:20n},{paid:10n}])
    await assert.rejects(read({id:0n},[{...paid,...patch}]),/Unconfirmed/);
});
test('a pending transfer excludes approvals, conversions and incomplete amounts',async()=>{
  for (const patch of [{kind:2},{allowance:true},{stage:1},{side:1},{route:3},{wallet_block:4n},
    {paid:8n},{sent_at:8n},{recipient:bytes(authority)},{sent_amount:7n},{fee0:1n}])
    await assert.rejects(read({...pending,...patch}),/receiver transfer|pending outgoing/);
});
test('both the original route and the current controller are required',async()=>{
  await assert.rejects(read(pending,null,{info:{controller:false}}),/controller/);
  await assert.rejects(read(pending,null,{route:{pool:bytes(recipient),token0:bytes(ledger)}}),/pool/);
  await assert.rejects(read(pending,null,{route:{pool:bytes(pool),token0:bytes(recipient)}}),/token/);
  await assert.rejects(read(pending,null,{info:{receiver:bytes(service),controller:true,paused:true}}),
    /unavailable/);
});
const spend = {id:10n,recipient:bytes(recipient),gross:10n,fee:2n,balance:18n,time:32n,state:1,block:null};
function treasury(row,gov=authority) {
  return paymentRow({...scope,kind:'treasury'},async name=>name==='metadata'
    ? {governance:bytes(gov),ledger:bytes(ledger),fee:4n} : row && {some:row});
}
test('treasury receipts preserve pricing through a later fee change',async()=>{
  assert.equal((await treasury(null)).status,'missing');
  assert.equal((await treasury(spend)).status,'pending');
  assert.equal((await treasury({...spend,state:3})).status,'refused');
  const done = await treasury({...spend,state:2,block:{some:0n}});
  assert.deepEqual([done.status,done.block,done.context.balanceAtAdmission],['paid',0n,18n]);
});
test('an inconsistent treasury state or changed destination cannot prove a spend',async()=>{
  await assert.rejects(treasury(spend,recipient),/governance/);
  for (const patch of [{id:9n},{balance:9n},{fee:4n},{gross:11n},{time:0n},{state:2},
    {recipient:bytes(ledger)},{block:{some:1n}},{state:3,block:{some:0n}}])
    await assert.rejects(treasury({...spend,...patch}),/treasury/);
});
