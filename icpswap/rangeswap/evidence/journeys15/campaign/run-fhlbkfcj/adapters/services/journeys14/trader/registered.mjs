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

export async function seed(ctx) {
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

  // The trader first stages, then trades from credit. A stale confirmation
  // cannot repeat the transfer. Reopening the wallet discovers the staging.
  const gross = 4000n+left.fee;
  await left.mint(trader,gross+left.fee);
  const deposit = req(1,route.stagedDeposit,left,gross);
  const consent = await user.preview(deposit);
  await user.fund(consent);
  user.invalidate();
  await assert.rejects(user.fund(consent),/Stale/);
  const fresh = connect(trader);
  const ready = await fresh.preview(deposit);
  assert.deepEqual([ready.budget.action,ready.view.tokens[0].staged,ready.budget.credit],[null,gross,4000n]);
  assert.equal(await fresh.submit(ready),0);
  await waitFor(pic,desk,1);
  assert.equal(await left.balance(trader),0n);
  assert.equal(await left.balance(pool),4000n);
  const sell = req(2,route.direct,left,4000n);
  await assert.rejects(fresh.preview(sell),/Maximum input 3015/);
  const plan = await fresh.preview({...sell,partial:true});
  assert.deepEqual([plan.swap.used,plan.swap.residual,plan.swap.swapFeeIncluded,plan.swap.minimum,
    plan.swap.expected.available],[3015n,985n,10n,2995n,2995n]);
  assert.equal(await fresh.submit(plan),0);
  assert.equal((await waitFor(pic,desk,2)).settled,true);
  await assert.rejects(fresh.submit(plan),/Stale/);
  assert.deepEqual((await fresh.read()).tokens.map(t=>t.available),[985n,2995n]);
  assert.equal(await right.balance(trader),0n);

  // A transfer lands but its reply never supplies a receipt. The controller
  // feed omits it until recovery, and a second debit cannot draw on the hold.
  const sub = Array(32).fill(17);
  const take = await fresh.preview(req(3,route.withdraw,right,2995n,{subaccount:sub}));
  const net = 2995n-right.fee;
  assert.equal(take.withdrawal.wallet,net);
  const nextBlock = (await right.admin.icrc3_get_blocks([])).log_length;
  await right.admin.set_fault(2);
  assert.equal(await fresh.submit(take),0);
  await waitFor(pic,desk,3,r=>r.output.state===3);
  assert.equal(await right.balance(trader,Uint8Array.from(sub)),net);
  const recovered = connect(trader);
  const sent = await recovered.status(3n);
  assert.deepEqual([sent.settled,sent.legs[0].next,sent.legs[0].reserved],[false,'reconcile',2995n]);
  assert.equal(await investor.status(3n),null);
  const view = await recovered.read();
  assert.deepEqual([view.tokens[1].reserved,view.tokens[1].available],[2995n,0n]);
  await assert.rejects(recovered.preview(req(4,route.withdraw,right,2995n)),/outside funding bounds/);
  const conflict = {...take.intent,id:4n};
  assert.equal(await desk('submit',conflict),5);
  assert.equal((await desk('operation',4n)).id,0n);
  assert.equal(await lp('reconcile_at',3n,1,nextBlock),false);
  // Current owner activity must agree with the older wallet during uncertainty.
  const activity=(owner,query)=>({owner,pool,registry:ctx.canisterId,creation:created.creation,
    ledgers:[left.id,right.id],wire:image.wire,query});
  const feed=activity(trader,desk);
  const pending=await readAll(feed,true,1);
  assert.deepEqual(pending.first.assets.map(a=>[a.available,a.reserved]),[[985n,0n],[0n,2995n]]);
  assert.equal(pending.items.length,1);
  const held=pending.items[0];
  assert.deepEqual([held.id,held.settled,held.legs[0].guidance.method,held.legs[0].block],
    [3n,false,'reconcile_at',null]);
  assert.equal(held.legs[0].reserved,2995n);
  assert.equal(held.legs[0].ledger,right.id.toText());
  assert.deepEqual((await readAll(activity(maker,lp),true,1)).items,[]);
  await assert.rejects(readAll(activity(trader,lp),false,1));
  const invalidateOldPage=await fence(feed);
  const before = await admin('read_transactions',null,null);
  assert.equal(before.state.completed,4);
  assert.equal(await desk('reconcile_at',3n,1,nextBlock+1n),false);
  assert.equal(await desk('reconcile_at',3n,1,nextBlock),true);
  const final = await waitFor(pic,desk,3);
  assert.equal(final.output.block.some,nextBlock);
  assert.equal(await desk('reconcile_at',3n,1,nextBlock),false);
  assert.equal((await right.admin.icrc3_get_blocks([])).log_length,nextBlock+1n);
  const receipt = await recovered.status(3n);
  assert.equal(receipt.settled,true);
  assert.deepEqual([receipt.legs[0].confirmedNet,receipt.legs[0].reserved],[net,0n]);
  const after = await admin('read_transactions',{some:4},null);
  assert.equal(after.rows.length,1);
  assert.deepEqual(after.rows[0].record.output.block,final.output.block);
  assert.deepEqual([...after.rows[0].record.subaccount],sub);
  assert.equal((await recovered.history()).length,3);
  assert.equal(await right.balance(pool),1n);
  assert.equal(await left.balance(pool),4000n);
  const vault = await desk('metadata');
  assert.equal(vault.inventory0 + 985n,await left.balance(pool));
  assert.equal(vault.inventory1,await right.balance(pool));
  assert.equal(await right.balance(trader),0n);
  assert.equal(await desk('verify_receipt',3n,1,nextBlock),true);
  assert.equal(await lp('verify_receipt',3n,1,nextBlock),false);
  assert.equal(await desk('submit',take.intent),0);
  await pic.tick(12);
  assert.equal((await right.admin.icrc3_get_blocks([])).log_length,nextBlock+1n);
  assert.deepEqual(await admin('read_transactions',{some:4},null),after);
  assert.equal(await right.balance(trader,Uint8Array.from(sub)),net);
  assert.deepEqual((await recovered.read()).tokens.map(t=>[t.available,t.reserved]),[[985n,0n],[0n,0n]]);
  await invalidateOldPage();
  const paid=await readAll(feed,false,1);
  assert.deepEqual(paid.items.map(row=>row.id),[3n,2n,1n]);
  assert.deepEqual((await readAll(feed,true,1)).items,[]);
  assert.deepEqual(paid.first.assets.map(a=>[a.available,a.reserved]),[[985n,0n],[0n,0n]]);
  const finished=paid.items[0];
  assert.deepEqual([finished.settled,finished.transaction,finished.legs[0].block,finished.legs[0].guidance,
    finished.legs[0].confirmedNet],[true,held.transaction,nextBlock,null,net]);
  assert.equal(await right.balance(trader,Uint8Array.from(sub)),net);
  console.log('OWNER15',JSON.stringify({entries:paid.items.length,transaction:finished.transaction,
    uncertain:Number(held.legs[0].reserved),before:pending.items.length,after:0,stalePageRejected:true}));
  console.log('TRADER15',JSON.stringify({pool:digest(image.wasm),registry:baseline.wasmSha256,
    creation:String(created.creation),used:3015,residual:985,fee:10,output:2995,net:Number(net),
    block:String(nextBlock),completed:after.state.completed}));
}
