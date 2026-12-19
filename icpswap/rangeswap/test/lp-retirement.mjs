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

  const n=257;
  for(let i=1;i<=n;++i) assert.equal(await desk('liquidity',mint(i)),0);
  assert.equal(await as(registry)('retire_pool',1n),true);
  const page=(height,offset)=>admin('retirement_inventory',1n,height,offset,16);
  const first=(await page(0n,0n)).some;
  assert.equal(first.position_count,BigInt(n));
  const begin=first.owner_count+first.operation_count;
  const ids=[];
  for(let end=begin;end!==undefined;){
    const row=(await page(first.revision,end)).some;
    ids.push(...row.positions.map(p=>p.id));
    assert.equal(row.can_clear,false);
    end=row.next?.some;
  }
  assert.deepEqual(ids,Array.from({length:n},(_,i)=>BigInt(i+1)));
  const tickIds=[];
  for(let after=-887273;;) {
    const rows=await desk('ticks',after,64);
    if (!rows.length) break;
    assert.ok(rows.length<=64);
    tickIds.push(...rows.map(t=>t.id));
    after=rows.at(-1).id;
  }
  assert.deepEqual(tickIds,Array.from({length:2*n},(_,i)=>i*10));
  const market=await desk('sum_tick');
  assert.equal(market.magnitude.every(x=>x===0n),true);
  const p=await desk('position',257n);
  assert.equal(await desk('liquidity',command(259,4,{position:257n,liquidity:p.liquidity})),0);
  assert.equal((await waitFor(pic,desk,259n)).output.state,4);
  assert.equal(await page(first.revision,begin+240n),null);
  const now=(await page(0n,0n)).some;
  assert.equal(now.position_count,256n);
  console.log('257 retired positions, 514 tick rows and stale-cursor rejection passed');
}
