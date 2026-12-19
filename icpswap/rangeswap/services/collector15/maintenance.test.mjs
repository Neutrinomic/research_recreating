import assert from 'node:assert/strict';
import test from 'node:test';
import {Principal} from '@icp-sdk/core/principal';
import {comparePublic,matchDesk,matchPayments} from './maintenance.mjs';
import {normalizeHealth,normalizeOwner} from './target/client/room.mjs';

const p=n=>Principal.fromUint8Array(Uint8Array.of(n,1));
const b=n=>p(n).toUint8Array();
const desk=()=>({
  info:{receiver:b(1),controller:true,paused:true,burn_enabled:false},
  routes:[{pool:b(2),token0:b(3),token1:b(4),fee_ppm:3000,active:true,listed:true}],
  state:{registry:b(5),governance:b(6),icp:b(4),ics:b(3),lease:0n,sync_failed:false,count:1,
    policy:{automatic:true,to_ics:false,to_governance:false},completed:0n,phase:1,automatic_id:1n,
    active:{id:1n,kind:1,stage:5,route:0,paid:0n,forced:false}},
  logs:[]
});
const target={id:p(2),entry:{tier:3000},ledgers:[{id:p(3)},{id:p(4)}],receiver:p(1)};
test('external authority, route and command are part of the approval',()=>{
  const read=d=>matchDesk(d,target,p(6),p(5));
  read(desk());
  for(const [part,changes] of [
    [d=>d.info,{controller:false,paused:false,receiver:b(2),burn_enabled:true}],
    [d=>d.routes[0],{listed:false,active:false,pool:b(1),token0:b(4),token1:b(3),fee_ppm:500}],
    [d=>d.state,{phase:0,registry:b(7),governance:b(3),completed:1n,automatic_id:2n,lease:1n,sync_failed:true}],
    [d=>d.state.policy,{automatic:false,to_governance:true,to_ics:true}],
    [d=>d.state.active,{kind:4,stage:6,paid:1n,forced:true,route:1}]
  ]) for(const [key,value] of Object.entries(changes)) {
    const d=desk();
    part(d)[key]=value;
    assert.throws(()=>read(d),assert.AssertionError);
  }
});

test('gross, net, block, deadline and side identify the same payment even at block zero',()=>{
  const op={id:'2',route:5,decision:6,zero_for_one:false,settled:true,expires:'80',requested:'10',
    subaccount:[],minimum:'0',partial:false,output:{state:4,gross:'10',fee:'3',block:{some:'0'}}};
  const command={pool_id:'2',code:0,side:1,fee1:'3',expires:'80',amount:'10',stage:6,payout_block:'0',paid:'7'};
  const account={balances:{available0:'12',available1:'0',reserved0:'0',reserved1:'0'},renewals:[],
    rows:[{operation:{status:op}}]};
  const test=(c,a=account)=>matchPayments(a,{logs:[c],state:{active:{id:'0'}}},[12n,10n]);
  test(command);
  for(const [field,value] of Object.entries({pool_id:'1',amount:'7',side:0,paid:'10',payout_block:'1',
    expires:'81',fee1:'2',code:6})) assert.throws(()=>test({...command,[field]:value}),assert.AssertionError);
  for(const [field,value] of Object.entries({available0:'11',available1:'10',reserved0:'1'}))
    assert.throws(()=>test(command,{...account,balances:{...account.balances,[field]:value}}),assert.AssertionError);
  assert.throws(()=>test(command,{...account,rows:[...account.rows,...account.rows]}),/missing receiver withdrawal/);
});

test('owner table at capacity still admits an assigned principal with high zero',async()=>{
  for(const [users,assigned,room] of [[4096,true,28672],[4096,false,0],[4095,false,28672]]) {
    const records=8192n;
    const health={admissions:4096,users,records,user_slots:4096,max_records:4524288n,
      pending_operations:0,ordinary_remaining:28672};
    const context={health,limits:{max_positions:10000,max_modes:255,modes:2}};
    normalizeHealth(health,records,2);
    const read=async()=>({admissions:4096,records,extended:false,record_limit:4000000n,
      max_ordinary:1000000,owner_slots_full:users===4096,pending:0,exit_attempts0:8,exit_attempts1:8,
      ordinary_remaining:room,exit_only:!room});
    const call=flag=>normalizeOwner(read,context,{high:0n},false,
      {next_request:1n,remaining:BigInt(room)},[8,8],flag);
    await call(assigned);
    if(users===4096) await assert.rejects(call(!assigned),/raw admission capacity/);
  }
});
test('allocation can precede every admission',()=>{
  const h={admissions:0,users:1,user_slots:4096,max_records:4524288n,
    pending_operations:0,ordinary_remaining:32768};
  normalizeHealth(h,4n,1);
  assert.equal(h.ordinary_remaining,32768);
});

test('the C15 public history must match the amounts of each prior collection',async()=>{
  const claims=[{committed_at_ns:10n,amount0:4n,amount1:0n},{committed_at_ns:20n,amount0:2n,amount1:3n}];
  const state={high:2,receiver:b(1),inventory0:8n,inventory1:9n,protocol0:0n,protocol1:1n,
    last_collection_ns:20n,unindexed_records:0n};
  const page={high:2,entries:[{sequence:1,timestamp_ns:10n,amount0:4n,amount1:0n},
    {sequence:2,timestamp_ns:20n,amount0:2n,amount1:3n}],next:null,complete:true};
  const verify=(header={},result={})=>comparePublic({state:async()=>({...state,...header}),
    page:async()=>({...page,...result})},claims,p(1),[8n,9n,0n,1n]);
  await verify();
  for(const change of [{receiver:b(2)},{unindexed_records:1n},{last_collection_ns:21n},{protocol0:1n}])
    await assert.rejects(verify(change),/public token state/);
  await assert.rejects(verify({},{complete:false}),/missing legacy/);
  const moved=[{...page.entries[0],amount0:3n},{...page.entries[1],amount0:3n}];
  await assert.rejects(verify({},{entries:moved}),/claim log differs/);
});
