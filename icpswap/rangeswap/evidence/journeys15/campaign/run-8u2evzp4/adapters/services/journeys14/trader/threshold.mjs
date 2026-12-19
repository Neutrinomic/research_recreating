// End-to-end local customer journey. The registry provisions an unseeded
// pool and the ordinary headless wallet funds both users with real ledger calls.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {seed as setup, client, digest} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {provision} from '../../registry/test/provision.mjs';
import {named,waitFor} from '../../../test/rehearse.mjs';
import {formatAmount} from '../../../test/wallet/prices.mjs';
import {wallet,resolvePool} from '../../../test/wallet/wallet.mjs';
import {route} from '../../../test/wallet/accounting.mjs';
export {args} from '../../../test/chunked.mjs';

import {readAll,fence} from '../../owner-activity/test/wallet.mjs';

export async function threshold(ctx,delta) {
  const {pic,baseline} = ctx;
  assert.equal(baseline.wasmSha256,'041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c');
  const folder = new URL('../../../services/protocol-claims/target/exact/fresh/',import.meta.url);
  assert.equal(digest(await readFile(new URL('rangeswap.manifest.json',folder))),
    'cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864');
  const image = await loadPool(folder.pathname);
  assert.equal(digest(image.wasm),'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  assert.equal(image.wire.configure,undefined);
  const f = await setup(ctx);
  const {bank,token,a,b,x,y,expires,gov} = f;
  const pool = await provision(ctx,f,image);
  const [left,right] = [bank,token].sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  const pair = {ledger0:left.id, ledger1:right.id, feePpm:3000, spacing:60,
    scale0:100000000n,scale1:100000000n};
  assert.equal((await resolvePool(a,pair)).state,'absent');
  const offer = await b('issue',2n,y,x,3000,3n,expires);
  assert.equal(offer.state,4);
  const created = await b('create_pool',3n,offer.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(created.state,2);
  const home = await resolvePool(a,pair);
  assert.deepEqual([home.state,home.pool.toText(),home.creation],['active',pool.toText(),created.creation]);
  await assert.rejects(resolvePool(a,{...pair,spacing:10}),/Registry pair mismatch/);
  const trader = named('trade-13'), maker = named('maker-13');
  const call = owner=>client(pic,pool,image.wire,owner);
  const desk = call(trader), lp = call(maker), admin = call(gov);
  const now = async()=>BigInt(Math.floor(await pic.getTime()))*1000000n;
  const connect = (owner, actor=call(owner))=>wallet({owner,pool,now,call:actor,expectedPair:pair,
    ledger:id=>[left,right].find(t=>t.id.toText()===id.toText()).as(owner)});
  assert.equal(await admin('set_mode',0),true);
  const investor = connect(maker), user = connect(trader);
  await assert.rejects(connect(trader,lp).read(),/Wallet mismatch/);
  const initial = await user.read();
  assert.equal(initial.tokens[0].symbol,initial.tokens[1].symbol);
  assert.deepEqual(initial.tokens.map(t=>t.id),[left.id.toText(),right.id.toText()]);
  const req = (id,r,t,n,extra={})=>({id:BigInt(id),route:r,input:t.id,expires,amount:formatAmount(n,8),...extra});
  // Start without reserve inventory. Only the maker provides the output.
  await right.mint(maker,2996n+2n*right.fee);
  const liquidity = await investor.preview(req(1,route.pullDeposit,right,2996n));
  await investor.fund(liquidity);
  assert.equal(await investor.submit(liquidity),0);
  assert.equal((await waitFor(pic,lp,1)).funding.state,4);
  assert.equal(await lp('liquidity',{id:2n,op:1,position:0n,lower:-60,upper:0,desired0:0n,
    desired1:2996n,minimum0:0n,minimum1:0n,liquidity:[1000215n],limit:0,order:0n,
    other:Principal.anonymous().toUint8Array(),subaccount:[],fee0:left.fee,fee1:right.fee,expires}),0);
  assert.equal(await right.balance(maker),0n);
  assert.equal(await right.balance(pool),2996n);
  assert.equal(await left.balance(pool),0n);

  // The trade consumes 3,015. Choose a residual immediately around the input fee.
  const fee=left.fee, residual=fee+delta, amount=3015n+residual;
  const dust=residual<=fee?residual:0n, refund=residual>fee?residual-fee:0n;
  assert.deepEqual([fee,right.fee],[3n,2n]);
  await left.mint(trader,amount+2n*fee);
  const plan=await user.preview(req(1,route.pullSwap,left,amount,{partial:true}));
  assert.deepEqual([plan.swap.used,plan.swap.residual,plan.swap.expected.wallet],[3015n,residual,2993n]);
  assert.deepEqual([plan.refund.available,plan.refund.wallet],[dust,refund]);
  await user.fund(plan);
  const height=async t=>(await t.admin.icrc3_get_blocks([])).log_length;
  const walletBalances=async()=>[await left.balance(trader),await right.balance(trader)];
  const vault=async()=>[await left.balance(pool),await right.balance(pool)];
  const inputBlock=await height(left), outputBlock=await height(right);
  await left.admin.set_fault(2);
  assert.equal(await user.submit(plan),0);
  await waitFor(pic,desk,1n,s=>s.funding.state===3);
  // Change both fixture fees while the accepted pull awaits its receipt.
  // This keeps every promised payment unpaid for a balance check.
  assert.equal(await height(left),inputBlock+1n);
  await left.admin.set_fee(fee+1n);
  await right.admin.set_fee(right.fee+1n);
  assert.equal(await desk('reconcile_at',1n,0,inputBlock),true);
  const op=await waitFor(pic,desk,1n,s=>s.output.state===7 && s.refund.state===(dust?6:7));
  assert.equal(op.decision,2);
  assert.deepEqual([op.funding.state,op.output.state,op.refund.state],[4,7,dust?6:7]);
  assert.equal(op.funding.block.some,inputBlock);
  assert.deepEqual(await walletBalances(),[0n,0n]);
  assert.deepEqual(await vault(),[amount,2996n]);
  const feed={owner:trader,pool,registry:ctx.canisterId,creation:created.creation,
    ledgers:[left.id,right.id],wire:image.wire,query:desk};
  const balances=async()=> (await readAll(feed,false,1)).first.assets.map(a=>[a.available,a.reserved]);
  const before=await balances();
  assert.deepEqual(before,[[dust,residual-dust],[0n,2995n]]);
  assert.equal(await desk('resume',1n),false);
  assert.deepEqual([await height(left),await height(right)],[inputBlock+1n,outputBlock]);
  await left.admin.set_fee(fee);
  await right.admin.set_fee(right.fee);
  // The owner cannot withdraw against the promised output even in a new request.
  const conflicting={...plan.intent,id:2n,route:route.withdraw,zero_for_one:false,
    partial:false,amount:2995n,minimum:0n};
  assert.equal(await desk('submit',conflicting),5);
  if(refund) {
    // The automatic input refund is a promise too.
    assert.equal(await desk('submit',{...conflicting,zero_for_one:true,amount:residual}),5);
  }
  assert.equal((await desk('operation',2n)).id,0n);
  assert.deepEqual(await walletBalances(),[0n,0n]);
  await right.admin.set_fault(2);
  assert.equal(await desk('resume',1n),true);
  await waitFor(pic,desk,1n,s=>s.output.state===3 && s.refund.state===(dust?6:4));
  const held=await connect(trader).status(1n);
  assert.deepEqual(held.legs.map(l=>l.state),['paid','unknown',dust?'dust':'paid']);
  assert.deepEqual(held.legs.map(l=>l.reserved),[0n,2995n,0n]);
  assert.deepEqual([held.legs[2].releasedCredit,held.legs[2].confirmedNet],[dust,refund]);
  assert.equal(held.legs[2].chargedFee,dust?0n:fee);
  assert.equal(held.legs[2].block,dust?null:inputBlock+1n);
  assert.deepEqual(await walletBalances(),[refund,2993n]);
  assert.deepEqual(await balances(),[[dust,0n],[0n,2995n]]);
  const next=inputBlock+(refund?2n:1n);
  assert.deepEqual([await height(left),await height(right)],[next,outputBlock+1n]);
  assert.equal(await desk('reconcile_at',1n,1,outputBlock+1n),false);
  assert.deepEqual(await balances(),[[dust,0n],[0n,2995n]]);
  // Demonstrate spendability by combining dust with a separate deposit.
  // Leave the opposite asset's unknown outcome unresolved for this whole step.
  await left.mint(trader,10n+2n*fee);
  const deposit=await user.preview(req(2,route.pullDeposit,left,10n));
  await user.fund(deposit);
  assert.equal(await user.submit(deposit),0);
  await waitFor(pic,desk,2n);
  assert.deepEqual(await balances(),[[10n+dust,0n],[0n,2995n]]);
  const take=await user.preview(req(3,route.withdraw,left,10n+dust));
  assert.equal(await user.submit(take),0);
  await waitFor(pic,desk,3n);
  assert.deepEqual(await balances(),[[0n,0n],[0n,2995n]]);
  const net=refund+10n+dust-fee;
  assert.deepEqual(await walletBalances(),[net,2993n]);
  const inputEnd=await height(left);
  assert.equal(await desk('reconcile_at',1n,1,outputBlock),true);
  await waitFor(pic,desk,1n);
  assert.equal(await desk('submit',plan.intent),0);
  await pic.tick(12);
  const settled=await connect(trader).status(1n);
  assert.equal(settled.settled,true);
  assert.deepEqual([settled.legs[1].block,settled.legs[1].confirmedNet],[outputBlock,2993n]);
  assert.deepEqual((await readAll(feed,true,1)).items,[]);
  assert.deepEqual(await balances(),[[0n,0n],[0n,0n]]);
  assert.deepEqual(await walletBalances(),[net,2993n]);
  assert.deepEqual(await vault(),[3015n,1n]);
  assert.deepEqual([await height(left),await height(right)],[inputEnd,outputBlock+1n]);
  console.log('THRESHOLD15',JSON.stringify({pool:digest(image.wasm),registry:baseline.wasmSha256,
    fee:Number(fee),residual:Number(residual),available:Number(dust),reserved:Number(residual-dust),
    refund:Number(refund),outputReserved:2995,outputNet:2993,inputNet:Number(net),block:String(outputBlock)}));
}
