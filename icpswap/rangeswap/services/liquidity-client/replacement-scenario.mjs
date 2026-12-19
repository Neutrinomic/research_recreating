// Fresh PocketIC images only. Keep the old ledgers and the same wallet when
// the registry creates a second pool for exactly the same canonical key.
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {active,loadPool} from '../registry/test/rehearse.mjs';
import {client,bytes,install} from '../registry/test/wallet.mjs';
import {named,deadline,waitFor} from '../../test/rehearse.mjs';
import {liquidityClient} from './client.mjs';
import {fileStore} from './scenario.mjs';
export {args} from '../../test/chunked.mjs';

export async function seed(ctx) {
  const {id:old,creation,wire,bank,token,gov,found,govern}=await active(ctx);
  const {pic,canisterId:registry,baseline}=ctx;
  const [a,b]=[bank,token].sort((x,y)=>x.id.toText()<y.id.toText()?-1:1);
  const owner=named('pinned-owner'),trader=named('pinned-trader'),creator=named('new-pool-creator');
  const admin=client(pic,old,wire,gov),desk=client(pic,old,wire,owner);
  const taker=client(pic,old,wire,trader),registryCall=client(pic,registry,baseline.wire,owner);
  const issuer=client(pic,registry,baseline.wire,creator);
  assert.equal(await admin('set_mode',0),true);
  if (!(await desk('pool_terms')).orders) assert.equal(await admin('set_orders_enabled',true),true);
  const dir=await mkdtemp(fileURLToPath(new URL('./target/pin-',import.meta.url)));
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1000000n;
  const expires=await deadline(pic);
  let feeRace=false,dropReply=false;
  const updates=[];
  const onPool=(id,as=owner)=>client(pic,id,wire,as);
  function reconnect() {
    return liquidityClient({owner,registry,registryCall,registryWire:baseline.wire,poolWire:wire,
      poolCall(id) {
        const send=onPool(id);
        return async (method,...args)=>{
          const update=wire[method].mode==='update';
          if (update) updates.push({id:id.toText(),method});
          assert.ok(!['submit','liquidity'].includes(method),'Expected detailed admission');
          if (method==='liquidity_detailed' && feeRace) {
            feeRace=false;
            await b.admin.set_fee(b.fee+1n);
          }
          const result=await send(method,...args);
          if (method==='liquidity_detailed' && dropReply) {
            dropReply=false;
            assert.equal(result.code,0);
            throw Error('lost original pool reply');
          }
          return result;
        };
      },
      ledger:id=>[a,b].find(t=>t.id.toText()===id.toText()).as(owner),
      connected:()=>owner,journal:fileStore(dir),now});
  }
  let lp=reconnect();
  const common={base:{ledger:a.id,decimals:8},quote:{ledger:b.id,decimals:8},feePpm:3000,expires};
  const range=(x,y)=>({...common,base:{...common.base,desired:x},quote:{...common.quote,desired:y},
    low:'1.01',high:'1.018'});
  const length=async t=>(await t.admin.icrc3_get_blocks([{start:0n,length:100n}])).log_length;
  const step=async(job,action)=>{
    const preview=await lp.review(job);
    assert.equal(preview.action,action,job+' '+JSON.stringify([preview.action,action,preview.reason]));
    return preview;
  };
  const submit=async(job,action)=>{
    const reply=await lp.confirmDetailed(await step(job,action));
    assert.deepEqual([reply.code,reply.reason,reply.next],[0,'accepted','status']);
    assert.ok(reply.now>0n);
    return reply.high;
  };
  const mint=async(job,pool)=>{
    const id=await submit(job,'mint');
    await waitFor(pic,onPool(pool),id);
    const created=await step(job,'complete');
    assert.equal(created.admission.reason,'accepted');
    return created.position;
  };
  for (const t of [a,b]) await t.mint(owner,20000n);
  const initial=await lp.start('order',range(3000n,0n));
  assert.deepEqual([initial.lower,initial.upper,initial.creation],[60,180,creation]);
  assert.ok('Ok' in await lp.confirm(await step('order','stage')));
  await waitFor(pic,desk,await submit('order','deposit'));
  assert.equal(await mint('order',old),1n);
  await lp.position('place',{...common,action:'place',position:1n,limit:120});
  assert.equal(await submit('place','position'),3n);
  const order=(await step('place','complete')).order;
  const cancel=await lp.position('cancel',{...common,action:'cancel',position:1n});
  const reserved=await lp.start('fund',range(3000n,0n));
  assert.equal(reserved.legs[0].id,cancel.id);
  const obsolete=await step('cancel','position');

  // A real opposing trade takes the full upper range and Reactor closes
  // the position using the next request ID while the cancel is unsigned.
  await b.mint(trader,3050n+2n*b.fee);
  assert.ok('Ok' in await b.as(trader).icrc2_approve({spender:{owner:old,subaccount:[]},
    amount:3050n+b.fee,fee:[b.fee],expected_allowance:[0n],expires_at:[expires],
    from_subaccount:[],created_at_time:[],memo:[]}));
  const trade={zero_for_one:false,partial:false,fee0:a.fee,fee1:b.fee,expires,subaccount:[]};
  assert.equal(await taker('submit',{...trade,id:1n,route:4,amount:3050n,minimum:0n}),0);
  await waitFor(pic,taker,1n);
  assert.equal(await taker('submit',{...trade,id:2n,route:0,amount:3047n,minimum:2999n}),0);
  await waitFor(pic,taker,2n);
  for (let turn=0;turn<6 && !(await desk('order_result',order)).request;++turn) {
    await pic.tick(5);
    await pic.advanceTime(1100);
    await pic.tick(8);
  }
  assert.equal((await desk('order_result',order)).request,cancel.id);
  await waitFor(pic,desk,cancel.id);
  const checkpoint=updates.length;
  await assert.rejects(lp.confirm(obsolete),/Stale preview/);
  for (const name of ['fund','cancel']) {
    const status=await step(name,'stale');
    assert.equal(status.takenId,cancel.id);
    assert.equal(status.next,'readHistory');
    assert.match(status.reason,/automatic/);
    assert.equal(status.receipt,undefined);
  }
  assert.equal(updates.length,checkpoint);

  // The next one-sided position is funded by token1 after conversion.
  // An unrelated public block (including block zero) proves nothing.
  const second=await lp.start('second',range(0n,4000n));
  assert.ok('Ok' in await lp.confirm(await step('second','stage')));
  await b.admin.set_fault(2);
  const fundingBlock=await length(b);
  const dep=await submit('second','deposit');
  await waitFor(pic,desk,dep,r=>r.funding.state===3);
  assert.equal(await lp.confirm(await lp.reviewReconcile('second',0,0n)),false);
  assert.equal((await desk('operation',dep)).funding.state,3);
  assert.equal(await lp.confirm(await lp.reviewReconcile('second',0,fundingBlock)),true);
  await waitFor(pic,desk,dep);
  assert.equal(await length(b),fundingBlock+1n);
  assert.equal(await mint('second',old),2n);
  const partly={...common,position:2n,action:'reduce',amount:second.minimum/4n};
  const hold=await lp.position('hold',partly);
  feeRace=true;
  await submit('hold','position');
  await waitFor(pic,desk,hold.id,r=>r.refund.state===7);
  const held=await step('hold','settling');
  assert.deepEqual(held.holds[0].choices,['verifyOriginalFee','returnFee','refreshFees']);
  assert.equal(held.holds[0].currentFee,b.fee+1n);
  assert.equal(await lp.confirm(await lp.reviewFeeVerification('hold',2)),false);
  assert.equal((await desk('operation',hold.id)).refund.state,7);
  assert.equal(await lp.confirm(await lp.reviewFeeRefresh('hold',2)),true);
  assert.equal((await desk('operation',hold.id)).refund.fee,b.fee);
  assert.equal(await lp.confirm(await lp.reviewFeeReturn('hold',2)),true);
  await b.admin.set_fee(b.fee);
  assert.equal(await admin('refresh_fees'),true);
  assert.equal((await step('hold','complete')).receipt.legs[0].releasedCredit,hold.gross[1]);

  // Commit a second reduction, lose the admission reply and leave the
  // payout unknown. Replace the canonical pool before doing any recovery.
  const reduction=await lp.position('uncertain',partly);
  const payoutBlock=await length(b);
  await b.admin.set_fault(2);
  dropReply=true;
  await assert.rejects(submit('uncertain','position'),/lost original/);
  await waitFor(pic,desk,reduction.id,r=>r.refund.state===3);
  await lp.start('unsigned',range(0n,4000n));
  assert.equal(await govern('retire',creation),true);
  assert.equal((await desk('pool_terms')).retired,true);

  const {wasm,arg}=await loadPool();
  const fresh=await install(ctx,wasm,arg);
  assert.equal(await onPool(fresh,ctx.sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({canisterId:fresh,sender:ctx.sender,controllers:[gov,registry]});
  assert.equal(await govern('queue_pool',bytes(fresh)),0);
  await bank.mint(creator,12n);
  await bank.approve(creator,10n);
  assert.equal((await issuer('move_funds',1n,2,8n,bank.fee,expires)).state,2);
  const grant=await issuer('issue',2n,bytes(a.id),bytes(b.id),3000,3n,expires);
  assert.equal(grant.state,4);
  const replacement=await issuer('create_pool',3n,grant.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(replacement.state,2);
  assert.ok(replacement.creation>creation);
  assert.equal(await onPool(fresh,gov)('set_mode',0),true);
  const row=await registryCall('get_pool',bytes(b.id),bytes(a.id),3000);
  assert.equal(row.some.creation,replacement.creation);
  assert.deepEqual([...row.some.id],[...bytes(fresh)]);

  // Reopen the wallet from disk. Every historical query and every repair
  // continues on the original instance despite the new active pool.
  lp=reconnect();
  const boundary=updates.length;
  await step('unsigned','stale');
  await step('second','complete');
  assert.equal((await step('uncertain','verifyPosition')).plan.creation,creation);
  assert.equal(await submit('uncertain','verifyPosition'),reduction.id);
  await assert.rejects(lp.reviewFeeReturn('uncertain',2),/fee refusal/);
  assert.equal(await lp.confirm(await lp.reviewReconcile('uncertain',2,fundingBlock)),false);
  assert.equal((await desk('operation',reduction.id)).refund.state,3);
  const hinted=await lp.reviewReconcile('uncertain',2,payoutBlock);
  assert.equal(hinted.ledger,b.id.toText());
  assert.equal(await lp.confirm(hinted),true);
  await waitFor(pic,desk,reduction.id);
  const paid=await step('uncertain','complete');
  assert.equal(paid.receipt.legs[0].block,payoutBlock);
  assert.equal(paid.receipt.pool,old.toText());
  assert.equal((await onPool(fresh)('balances')).high,0n);
  const close=await lp.position('close',{...partly,amount:reduction.remaining,creation});
  assert.equal(close.pool,old.toText());
  await submit('close','position');
  await waitFor(pic,desk,close.id);
  await step('close','complete');
  assert.equal((await desk('position',2n)).id,0n);
  assert.ok(updates.slice(boundary).every(event=>event.id===old.toText()));
  assert.equal((await onPool(fresh)('balances')).high,0n);
  const newEntry=await lp.start('fresh',range(3000n,0n));
  assert.equal(newEntry.creation,replacement.creation);
  assert.equal(newEntry.pool,fresh.toText());
  assert.ok('Ok' in await lp.confirm(await step('fresh','stage')));
  await waitFor(pic,onPool(fresh),await submit('fresh','deposit'));
  assert.equal(await mint('fresh',fresh),1n);
  assert.equal((await step('order','complete')).receipt.pool,old.toText());
  console.log('Wallet creation continuity verified',JSON.stringify({
    poolWasm:Buffer.from(found.hash).toString('hex'),old:old.toText(),fresh:fresh.toText(),
    creation:String(creation),replacement:String(replacement.creation),automaticId:String(cancel.id),
    fundingBlock:String(fundingBlock),payoutBlock:String(payoutBlock),exit:String(close.id)}));
}
