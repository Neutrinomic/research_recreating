import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {active} from '../registry/test/rehearse.mjs';
import {client,bytes} from '../registry/test/wallet.mjs';
import {named,deadline,waitFor} from '../../test/rehearse.mjs';
import {liquidityClient} from './client.mjs';
import {fileStore} from './scenario.mjs';
export {args} from '../../test/chunked.mjs';

export async function seed(ctx) {
  const {id:pool,wire,bank,token,gov,found,govern,creation}=await active(ctx);
  const {pic,canisterId:registry,baseline}=ctx;
  const [a,b]=[bank,token].sort((x,y)=>x.id.toText()<y.id.toText()?-1:1);
  const owner=named('positions-owner'),trader=named('positions-trader'),other=named('positions-recipient');
  const admin=client(pic,pool,wire,gov),desk=client(pic,pool,wire,owner);
  const counterparty=client(pic,pool,wire,trader);
  assert.equal(await admin('set_mode',0),true);
  if (!(await desk('pool_terms')).orders) assert.equal(await admin('set_orders_enabled',true),true);
  const dir=await mkdtemp(fileURLToPath(new URL('./target/position-',import.meta.url)));
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1000000n;
  const expires=await deadline(pic);
  const signed=[];
  let priceRace=false,feeRace=false,dropTransfer=false;
  function reconnect() {
    return liquidityClient({owner,registry,registryWire:baseline.wire,poolWire:wire,registryCall:client(pic,registry,baseline.wire,owner),
      poolCall(id) {
        assert.equal(id.toText(),pool.toText());
        return async (method,...args)=>{
          if (['liquidity','liquidity_detailed'].includes(method)) signed.push(structuredClone(args[0]));
          if (['liquidity','liquidity_detailed'].includes(method) && args[0].op===4 && priceRace) {
            priceRace=false;
            await trade(3n,100n);
          }
          if (['liquidity','liquidity_detailed'].includes(method) && args[0].op===4 && feeRace) {
            feeRace=false;
            await a.admin.set_fee(a.fee+1n);
          }
          const r=await desk(method,...args);
          if (['liquidity','liquidity_detailed'].includes(method) && args[0].op===6 && dropTransfer) {
            dropTransfer=false;
            assert.equal(r.code??r,0);
            throw Error('Transfer reply lost');
          }
          return r;
        };
      },
      ledger:id=>[a,b].find(t=>t.id.toText()===id.toText()).as(owner),
      connected:()=>owner,journal:fileStore(dir),now});
  }
  let lp=reconnect();
  const base={ledger:a.id,decimals:8},quote={ledger:b.id,decimals:8};
  const poolTerms={base,quote,feePpm:3000,expires};
  const options=amount=>({...poolTerms,base:{...base,desired:amount},quote:{...quote,desired:amount},
    low:'0.995',high:'1.005'});
  const count=async t=>(await t.admin.icrc3_get_blocks([{start:0n,length:100n}])).log_length;
  const step=async(job,action)=>{
    const preview=await lp.review(job);
    assert.equal(preview.action,action,job+' '+JSON.stringify([preview.action,action,preview.reason]));
    return preview;
  };
  const submit=async(job,action)=>lp.confirm(await step(job,action));
  const trade=async(id,amount)=>{
    const stage=Uint8Array.from(await counterparty('staging_subaccount'));
    assert.ok('Ok' in await a.as(trader).icrc1_transfer({amount:amount+a.fee,fee:[a.fee],
      from_subaccount:[],to:{owner:pool,subaccount:[stage]},created_at_time:[],memo:[]}));
    assert.equal(await counterparty('submit',{id,route:1,zero_for_one:true,minimum:1n,partial:false,
      amount,fee0:a.fee,fee1:b.fee,expires,subaccount:[]}),0);
    assert.equal((await waitFor(pic,counterparty,id)).decision,2);
  };
  const deposit=async(job,index)=>{
    const s=await step(job,'deposit');
    assert.equal(s.index,index);
    assert.equal(await lp.confirm(s),0);
    const result=await waitFor(pic,desk,s.plan.legs[index].id);
    assert.equal(result.decision,5);
  };
  const mint=async job=>{
    const preview=await step(job,'mint');
    assert.equal(await lp.confirm(preview),0);
    assert.deepEqual(signed.at(-1).liquidity,[preview.plan.minimum,0n]);
    await waitFor(pic,desk,preview.plan.mint);
    const r=await step(job,'complete');
    const p=await desk('position',r.position);
    assert.equal(p.liquidity[0],preview.quote.liquidity);
    return p;
  };
  const position=(job,action,params={})=>lp.position(job,{...poolTerms,position:1n,action,...params});
  const applyPosition=async(job,action,params={})=>{
    const plan=await position(job,action,params);
    assert.equal(await submit(job,'position'),0);
    const cmd=signed.at(-1);
    assert.deepEqual([cmd.position,cmd.op,cmd.order,cmd.expires],[plan.position,plan.op,plan.order,plan.expires]);
    assert.deepEqual([cmd.minimum0,cmd.minimum1],plan.minimum);
    assert.deepEqual(cmd.subaccount,plan.subaccount);
    await waitFor(pic,desk,plan.id);
    const op=await step(job,'complete');
    assert.equal(op.position,plan.position);
    assert.equal((await lp.review(job)).action,'complete');
    return {op,plan};
  };
  for (const t of [a,b]) await t.mint(owner,30000n);
  await a.mint(trader,10000n);

  // The ledger responds with a genuine Candid error and debits nothing.
  // The signature for a second attempt requires separate explicit consent.
  await lp.start('entry',options(4000n));
  const before=await count(a);
  await a.admin.set_fault(1);
  const refused=await submit('entry','stage');
  assert.ok('GenericError' in refused.Err);
  assert.equal(await count(a),before);
  lp=reconnect();
  const retry=await step('entry','walletRefused');
  assert.equal(retry.retryAllowed,true);
  assert.ok('Ok' in await lp.retry(retry));
  assert.equal(await count(a),before+1n);
  await assert.rejects(lp.retry(retry),/Review this step/);
  await deposit('entry',0);
  assert.ok('Ok' in await submit('entry','stage'));
  await deposit('entry',1);
  const first=await mint('entry');
  assert.equal(first.id,1n);

  // A small trade changes the real Q96 price. Review recomputes both
  // budgets under an opted-in 100 bp cap and signs the original floor.
  const next=await lp.start('tolerant',{...options(2000n),mintToleranceBps:100n});
  await trade(1n,10n);
  const changed=await step('tolerant','stage');
  assert.ok(changed.quote.changed);
  assert.ok(changed.quote.liquidity>=next.minimum);
  assert.notDeepEqual(changed.quote.debit,next.debit);
  assert.ok('Ok' in await lp.confirm(changed));
  await deposit('tolerant',0);
  assert.ok('Ok' in await submit('tolerant','stage'));
  await deposit('tolerant',1);
  assert.equal((await mint('tolerant')).id,2n);

  // Top up ordinary unused credit. Increasing an existing range needs
  // no new wallet signatures once those funds were confirmed.
  await lp.start('fund',options(1800n));
  for (const i of [0,1]) {
    assert.ok('Ok' in await submit('fund','stage'));
    await deposit('fund',i);
  }
  const increase=await applyPosition('increase','increase',{desired:[600n,600n]});
  assert.equal((await desk('position',1n)).liquidity[0],increase.plan.remaining);
  await trade(2n,3200n);
  const payoutAccount=new Uint8Array(32).fill(17);
  const claim=await applyPosition('collect','claim',{subaccount:payoutAccount});
  assert.ok(claim.plan.minimum[0]>0n);
  assert.equal(await a.balance(owner,payoutAccount),claim.plan.payouts[0].wallet);
  assert.equal((await desk('position',1n)).income0,0n);

  // Change the fee after review. One token is held while the other can
  // settle independently. An owner action returns the gross held amount.
  const delta=increase.plan.remaining/2n;
  // A trade in the final call gap violates one signed minimum. The
  // command must fail atomically without consuming the request ID.
  const raced=await position('raced','reduce',{amount:delta});
  priceRace=true;
  assert.equal(await submit('raced','position'),7);
  assert.deepEqual([signed.at(-1).minimum0,signed.at(-1).minimum1],raced.minimum);
  assert.equal((await step('raced','refused')).code,7);
  assert.equal((await desk('position',1n)).liquidity[0],increase.plan.remaining);
  assert.equal((await desk('operation',raced.id)).id,0n);
  const reduction=await position('reduce','reduce',{amount:delta});
  assert.equal(reduction.id,raced.id);
  assert.ok(reduction.minimum[1]<raced.minimum[1]);
  const available=(await desk('balances')).available0;
  feeRace=true;
  assert.equal(await submit('reduce','position'),0);
  await waitFor(pic,desk,reduction.id,r=>r.output.state===7&&r.refund.state===4);
  lp=reconnect();
  const held=await step('reduce','settling');
  assert.equal(held.receipt.legs[0].reserved,reduction.minimum[0]);
  assert.equal((await desk('balances')).available0,available);
  await assert.rejects(lp.reviewFeeReturn('reduce',2),/fee refusal/);
  const release=await lp.reviewFeeReturn('reduce',1);
  assert.equal(release.credit,reduction.minimum[0]);
  assert.equal(await lp.confirm(release),true);
  await assert.rejects(lp.confirm(release),/Review this step/);
  await assert.rejects(lp.reviewFeeReturn('reduce',1),/fee refusal/);
  assert.equal((await desk('balances')).available0,available+release.credit);
  assert.equal((await desk('position',1n)).liquidity[0],reduction.remaining);
  assert.equal((await step('reduce','complete')).receipt.legs[0].releasedCredit,release.credit);
  await a.admin.set_fee(a.fee);

  // Position ownership and approval version change exactly once even
  // if the transfer reply is lost after the successful commit.
  await applyPosition('allow','approve',{other});
  const approved=await desk('position',1n);
  assert.deepEqual([...approved.approved],[...bytes(other)]);
  const transfer=await position('send','transfer',{other});
  assert.equal(transfer.order,approved.approval_version);
  dropTransfer=true;
  await assert.rejects(submit('send','position'),/reply lost/);
  lp=reconnect();
  assert.equal(await submit('send','verifyPosition'),0);
  assert.deepEqual(signed.at(-1),signed.at(-2));
  assert.equal((await step('send','complete')).position,1n);
  const moved=await desk('position',1n);
  assert.deepEqual([...moved.owner],[...bytes(other)]);
  assert.equal(moved.approval_version,transfer.order+1n);
  await assert.rejects(position('lost','claim'),/owner/);

  // A one-sided position exercises strict placement and cancellation.
  await lp.start('single',{...options(0n),base:{...base,desired:600n},low:'1.01',high:'1.018'});
  const single=await mint('single');
  const placed=await applyPosition('place','place',{position:single.id,limit:single.upper});
  assert.equal(placed.op.orderState,1);
  assert.ok(placed.op.order>0n);
  await assert.rejects(position('locked','transfer',{position:single.id,other}),/locked/);
  const cancel=await applyPosition('cancel','cancel',{position:single.id,subaccount:payoutAccount});
  assert.equal(cancel.plan.order,placed.op.order);
  assert.equal(cancel.op.orderState,4);
  assert.deepEqual(cancel.plan.minimum,[single.principal0,single.principal1]);
  assert.equal((await desk('position',single.id)).id,0n);
  assert.deepEqual(await desk('positions',bytes(owner),0n,5),[2n]);
  assert.deepEqual(await desk('positions',bytes(other),0n,5),[1n]);
  // Retirement stops entry while leaving an exact, owner-signed close.
  assert.equal(await govern('retire',creation),true);
  await assert.rejects(lp.start('retired',options(100n)),/unavailable/);
  const close=await applyPosition('close','reduce',{position:2n,amount:changed.quote.liquidity});
  assert.equal(close.plan.remaining,0n);
  assert.equal((await desk('position',2n)).id,0n);
  assert.deepEqual(await desk('positions',bytes(owner),0n,5),[]);
  assert.equal((await step('tolerant','complete')).position,2n);
  console.log('Wallet positions verified',JSON.stringify({poolWasm:Buffer.from(found.hash).toString('hex'),
    quote:next.quotedLiquidity.toString(),floor:next.minimum.toString(),actual:changed.quote.liquidity.toString(),
    feeReturned:release.credit.toString(),partialBurn:delta.toString(),order:placed.op.order.toString(),
    rejectedMinimum:raced.minimum[1].toString(),freshMinimum:reduction.minimum[1].toString()}));
}
