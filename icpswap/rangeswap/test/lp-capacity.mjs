// Populate all C10 LP and tick slots on an ordinary registry-activated
// pool. Use the actual installed client's bytes and the two local ledgers.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,intent,ledger,named,waitFor} from './rehearse.mjs';
import {pulse} from './automation.mjs';
export {args} from './chunked.mjs';
const bytes=p=>p.toUint8Array();
const registry=named('c9-capacity-registry');
const client=(ctx,image,who)=>(...args)=>ctx.callAs(who,image,...args);

async function snapshot(desk) {
  return Promise.all([
    desk('metadata'),desk('balances'),desk('position',1n),desk('position',64n),
    desk('positions',bytes(alice),32n,32),desk('ticks',-887273,64),
    desk('ticks',3900,64),desk('tick_bitmaps'),desk('market_snapshot'),
    desk('position_page',true,32n,32),desk('range_positions',null,32),
    desk('limit_order_queue'),desk('operation',1n)
  ]);
}
export async function seed(ctx) {
  const {baseline,pic,sender,canisterId}=ctx;
  const as=who=>client(ctx,baseline,who);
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
      left.fee,right.fee,3000,60,[0n,1n<<32n,0n]),true);
  assert.equal(await admin('set_mode',0),true);
  for(const [who,t,amount] of [[alice,left,210000n],[bob,right,3047n]]) {
    await t.mint(who,amount+2n*t.fee);
    await t.approve(who,amount+t.fee);
    assert.equal(await as(who)('submit',intent(1,4,amount,{...terms,zero_for_one:t===left})),0);
    assert.equal((await waitFor(pic,as(who),1)).funding.state,4);
  }
  assert.equal(await desk('liquidity',command(2,1,{lower:60,upper:180,desired0:3000n})),0);
  assert.equal(await desk('liquidity',command(3,7,{position:1n,limit:120})),0);
  const mint=(n)=>command(n+2,1,{lower:120*n+60,upper:120*n+120,desired0:3000n});
  for(let n=2;n<=64;n++) assert.equal(await desk('liquidity',mint(n)),0);
  const limits=await admin('operator_limits');
  assert.deepEqual([limits.positions,limits.max_positions,limits.ticks,limits.max_ticks],[64,64,128,128]);
  assert.equal(await desk('liquidity',mint(65)),4);
  assert.equal((await desk('balances')).high,66n);
  assert.equal(await desk('liquidity',command(67,5,{position:64n,other:bytes(bob)})),0);
  assert.equal(await buyer('submit',intent(2,0,3047n,{...terms,zero_for_one:false,minimum:2999n})),0);
  assert.equal((await waitFor(pic,buyer,2)).tick,180);
  assert.equal((await desk('position',1n)).state,2);
  if (!ctx.expectedRejection) assert.equal(await admin('set_mode',1),true);
  await pic.tick(8);
  assert.equal((await admin('set_dispatch_paused',true)).paused,true);
  await pic.tick(8);
  return {desk,admin,right,left,command,before:await snapshot(desk)};
}

export async function rollback(ctx) {
  const {desk,admin,before,right}=ctx.state;
  assert.deepEqual(await snapshot(desk),before);
  assert.equal((await admin('operator_limits')).max_positions,64);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  assert.equal(await admin('set_mode',1),true);
  assert.equal(await admin('set_mode',0),true);
  assert.equal(await right.balance(alice),0n);
}

export async function verify(ctx) {
  const {desk,admin,before,right,command}=ctx.state;
  for(const image of [ctx.baseline,ctx.current]) {
    assert.deepEqual(await snapshot(client(ctx,image,alice)),before);
  }
  const limits=await admin('operator_limits');
  assert.deepEqual([limits.positions,limits.max_positions,limits.ticks,limits.max_ticks],[64,10000,128,20000]);
  const preview=await client(ctx,ctx.current,alice)('liquidity_capacity');
  assert.deepEqual([preview.active_orders,preview.max_active_orders],[1,64]);
  assert.equal(await admin('set_mode',0),true);
  const promoted=command(68,1,{lower:7980,upper:8040,desired0:3000n});
  assert.equal(await desk('liquidity',promoted),0);
  assert.equal(await client(ctx,ctx.current,alice)('liquidity',promoted),0);
  const grown=await admin('operator_limits');
  assert.deepEqual([grown.positions,grown.ticks],[65,130]);
  assert.deepEqual(await desk('positions',bytes(alice),64n,32),[65n]);
  assert.equal((await desk('position_page',true,64n,32)).total,65);
  assert.deepEqual((await desk('ticks',7900,2)).map(t=>t.id),[7980,8040]);
  await pulse(ctx.pic);
  await pulse(ctx.pic);
  const paid=await waitFor(ctx.pic,desk,69n);
  assert.deepEqual([paid.refund.gross,paid.refund.state],[3044n,4]);
  assert.equal((await desk('position',1n)).id,0n);
  assert.equal(await right.balance(alice),3044n-right.fee);
  const blocks=(await right.history()).log_length;
  await pulse(ctx.pic,90_000);
  assert.equal((await right.history()).log_length,blocks);
  assert.equal((await desk('balances')).high,69n);
  assert.equal((await admin('operator_limits')).positions,64);
}
