// Disposable PocketIC load only. Measure sequential local calls. No
// measurement here is a network throughput guarantee or a launch target.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,intent,ledger,named,waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';
const bytes=p=>p.toUint8Array();
const registry=named('lpcap10-registry');
const median=(t,q)=>[...t].sort((a,b)=>a-b)[Math.ceil(t.length*q)-1];
async function status({pic,sender,canisterId}) {
  const targetSubnetId=await pic.getCanisterSubnetId(canisterId);
  const arg=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const reply=await pic.updateCall({canisterId:Principal.managementCanister(),sender,targetSubnetId,
    method:'canister_status',arg});
  const [s]=IDL.decode([IDL.Record({cycles:IDL.Nat,memory_metrics:IDL.Record({
    wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat
  })})],reply);
  return {cycles:s.cycles,heap:s.memory_metrics.wasm_memory_size,stable:s.memory_metrics.stable_memory_size};
}

export async function seed(ctx) {
  const {baseline,pic,sender,canisterId}=ctx;
  const as=who=>(...args)=>ctx.callAs(who,baseline,...args);
  const admin=as(sender),desk=as(alice),buyer=as(bob);
  const tokens=[await ledger(ctx,canisterId,2n),await ledger(ctx,canisterId,3n)];
  if(tokens[0].id.toText()>tokens[1].id.toText()) tokens.reverse();
  const [left,right]=tokens;
  const terms={expires:await deadline(pic),fee0:left.fee,fee1:right.fee};
  const command=(id,op,extra={})=>({...terms,id:BigInt(id),op,position:0n,
    lower:0,upper:0,desired0:0n,desired1:0n,minimum0:0n,minimum1:0n,
    liquidity:[],limit:0,order:0n,other:bytes(Principal.anonymous()),subaccount:[],...extra});
  assert.equal(await admin('authorize_registry',bytes(registry)),true);
  assert.equal(await as(registry)('activate_pool',1n,bytes(alice),bytes(left.id),bytes(right.id),
      left.fee,right.fee,500,10,[0n,1n<<32n,0n]),true);
  assert.equal(await admin('set_mode',0),true);
  for(const [who,t,amount] of [[alice,left,10_010_000_000n],[bob,right,100_000n]]) {
    await t.mint(who,amount+2n*t.fee);
    await t.approve(who,amount+t.fee);
    assert.equal(await as(who)('submit',intent(1,4,amount,{...terms,zero_for_one:t===left})),0);
    assert.equal((await waitFor(pic,as(who),1)).funding.state,4);
  }
  const mint=n=>command(n+1,1,{lower:20*(n-1),upper:20*(n-1)+10,desired0:1_000_000n});
  let prior=0, next=2;
  for (const count of [64,1000,10000]) {
    const mints=[];
    for (let n=prior+1;n<=count;n++) {
      const t=performance.now();
      assert.equal(await desk('liquidity',mint(n)),0,'mint '+n);
      mints.push(performance.now()-t);
    }
    prior=count;
    const limits=await admin('operator_limits');
    assert.deepEqual([limits.positions,limits.ticks],[count,count*2]);
    assert.deepEqual((await desk('position_page',true,BigInt(count-1),32)).rows.map(p=>p.id),[BigInt(count)]);
    const before=await status(ctx);
    const query=[],trade=[];
    for(let i=0;i<32;i++) {
      const q=performance.now();
      const quote=await buyer('quote',false,500n);
      query.push(performance.now()-q);
      assert.equal(quote.used,500n);
      assert.ok(quote.gross>0n);
      const start=performance.now();
      const id=next++;
      assert.equal(await buyer('submit',intent(id,0,500n,{...terms,zero_for_one:false,minimum:quote.gross})),0);
      const actual=await buyer('operation',BigInt(id));
      trade.push(performance.now()-start);
      assert.deepEqual([actual.gross,actual.used,actual.settled],[quote.gross,quote.used,true]);
    }
    const after=await status(ctx);
    const stats=a=>({n:a.length,p50_ms:median(a,.50),p95_ms:median(a,.95)});
    console.log('LP_GROWTH '+JSON.stringify({count,ticks:limits.ticks,heap:Number(before.heap),stable:Number(before.stable),
      cycles_per_iteration:Number(before.cycles-after.cycles)/32,mint:stats(mints),query:stats(query),trade_and_read:stats(trade)}));
  }
  // At maximum occupancy, place all 64 concurrent orders. Check the
  // additional guard and sample direct fills while all orders rest.
  for(let n=1;n<=64;n++) {
    const position=100+n;
    const cmd=command(10001+n,7,{position:BigInt(position),limit:20*(position-1)+10});
    assert.equal(await desk('liquidity',cmd),0);
  }
  const limits=await desk('liquidity_capacity');
  assert.deepEqual([limits.positions,limits.ticks,limits.active_orders,limits.max_active_orders],[10000,20000,64,64]);
  const refused=command(10066,7,{position:166n,limit:3310});
  assert.equal(await desk('liquidity',refused),4);
  const started=await status(ctx);
  const times=[];
  for(let i=0;i<32;i++) {
    const q=await buyer('quote',false,500n);
    const start=performance.now();
    const id=next++;
    assert.equal(await buyer('submit',intent(id,0,500n,{...terms,zero_for_one:false,minimum:q.gross})),0);
    const row=await buyer('operation',BigInt(id));
    times.push(performance.now()-start);
    assert.deepEqual([row.gross,row.settled],[q.gross,true]);
  }
  const ended=await status(ctx);
  console.log('LP_ORDERS '+JSON.stringify({orders:64,count:10000,n:32,p50_ms:median(times,.5),
    p95_ms:median(times,.95),cycles_per_iteration:Number(started.cycles-ended.cycles)/32}));
  const account=await desk('balances');
  assert.equal(await desk('liquidity',{...mint(10001),id:10066n}),4);
  assert.deepEqual(await desk('balances'),account);
  assert.equal((await desk('market_snapshot')).some.next_position,10001n);
  const p=await desk('position',10000n);
  assert.equal(await desk('liquidity',command(10066,4,{position:p.id,liquidity:p.liquidity})),0);
  const paid=await waitFor(pic,desk,10066n);
  assert.equal(paid.output.state,4);
  assert.equal(await left.balance(alice),p.principal0-left.fee);
  assert.equal(await desk('liquidity',command(10067,1,{lower:200000,upper:200010,desired0:1_000_000n})),0);
  assert.deepEqual(await desk('positions',bytes(alice),9999n,32),[10001n]);
  assert.equal((await desk('position',10000n)).id,0n);
  assert.equal((await admin('operator_limits')).ticks,20000);
}
