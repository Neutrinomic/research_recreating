// One incoming bid at a full book. Repeat after compaction with an expired
// quote, a better self quote and an ask one tick beyond the fallback price.
import assert from 'node:assert/strict';
import {alice,bo,cy,checkReceipt,identity,installLedgers} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const S=1_000_000_000n,BTC=1,lot=1_000_000n,cash=100_000_000n,inventory=260n*lot;
const mark=1_000_000_000n,cap=1_200_000_000n,bid=1_020_000_000n;
const publishers=Array.from({length:9},(_,i)=>identity(40+i));

async function turn(ctx) {
  const post=(path,payload=target)=>ctx.pic.client.post(path,payload);
  const target={canister_id:Buffer.from(ctx.canisterId.toUint8Array()).toString('base64')};
  await post('/update/start_instruction_profiling',{...target,max_executions:8});
  try {assert.equal(await ctx.callAs(cy,ctx.baseline,'settle_stages'),0);}
  finally {await post('/update/stop_memory_access_tracing');}
  const t=await post('/read/get_memory_access_trace');
  assert.deepEqual([t.truncated,Number(t.dropped_executions),Number(t.dropped_instructions),
    t.dropped_instructions_incomplete,t.executions.length],[false,0,0,false,1]);
  const [x]=t.executions,p=x.instruction_profile;
  assert.deepEqual([x.function,x.outcome,x.attempt.status,x.module_hash,x.detail_truncated,
    p.page_details_truncated,p.ledger.reconciled,p.ledger.unexplained_instructions,p.ledger.reported_instructions],
    ['canister_update settle_stages','reply','completed',ctx.baseline.wasmSha256,false,false,true,'0',x.instructions]);
  const calls=name=>Number(p.api_calls.find(c=>c.api===name)?.calls??'0');
  assert.deepEqual([calls('call_perform'),calls('call_new')],[0,0]);
  await post('/update/clear_memory_access_trace',{...target,expected_server_generation:t.server_generation,
    expected_trace_generation:t.trace_generation,expected_last_sequence_number:x.sequence_number,
    expected_last_runtime_cost_sequence_number:t.last_runtime_cost_sequence_number});
  return {instructions:Number(x.instructions),pageInstructions:Number(x.page_access_instructions),
    sent:calls('call_perform')};
}

export async function seed(ctx) {
  const {baseline,canisterId,pic,sender}=ctx;
  const call=(who,...args)=>ctx.callAs(who,baseline,...args);
  const run=async(who,...args)=>assert.equal(await call(who,...args),0,args.join(' '));
  const account=who=>call(who,'account_snapshot');
  const rev=async()=>(await account(alice)).revision;
  const peers=await installLedgers(ctx),[usd,btc]=peers;
  for (const p of peers) await run(sender,'configure',p.asset,p.canisterId.toUint8Array());
  for(const [p,from,amount,key] of [[usd,alice,cash,901n],[btc,bo,inventory,902n],[btc,alice,lot,903n]]){
    const block=await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    await run(from,'claim_push',p.asset,amount,key,block);
  }
  const blocks=()=>Promise.all(peers.map(p=>p.blocks())),history=await blocks();
  await run(sender,'configure_prices',1n,publishers.map(p=>p.toUint8Array()));
  await run(sender,'begin_prices',BTC,1n,1n);
  for(let i=0;i<5;i++)await run(publishers[i],'report_price',BTC,1n,1n,i,mark);
  await pic.tick(10);
  const pause=await ctx.call(baseline,'set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_timer_callbacks,pause.pending_call_callbacks],[true,0,0n]);
  const tape=[],profiles=[],receipts=[];
  let gross=0n,taker=0n,maker=0n,vault=0n;
  const initial=await rev();
  // A payment key cannot grant authority to post a new quote.
  assert.equal(await call(bo,"order",BTC,902n,1,lot,mark,0,0n),10);
  assert.equal(await rev(),initial);
  for(let round=0;round<2;round++){
    const start=(await call(alice,'maker_state')).now_ns,base=BigInt(round*128);
    const offers=[];
    for(let i=0;i<127;i++){
      const id=base+BigInt(i+1),key=2000n-id;
      const self=round===1&&i===3,expired=round===1&&i===58,away=round===1&&i===121;
      const price=self?900_000_000n:expired?880_000_000n:away?bid+1n:[bid,mark,980_000_000n][i%3];
      const who=self?alice:bo;
      await run(who,'order',BTC,key,1,lot,price,0,expired?start+10n*S:0n);
      offers.push({id,key,price,who,status:self?3:expired?4:away?1:2});
    }
    const key=base+128n,amount=127n*lot;
    const cmd=['stage_stall_limit',BTC,key,0,amount,cap,1n,start+48n*S];
    await run(alice,...cmd);
    const pending=await call(alice,'stage_status',key);
    assert.deepEqual([pending.status,pending.reserved,pending.order_id],[49,15_255_240n,0n]);
    const before=await rev();
    assert.equal(await call(bo,'order',BTC,9911n,1,lot,bid,0,0n),7);
    assert.equal(await rev(),before);
    await pic.setTime(Math.floor(await pic.getTime())+16000);
    await pic.tick();
    profiles.push(await turn(ctx));
    // The second service includes exactly one real expiry sweep.
    const committed=before+1n+BigInt(round);
    assert.equal(await rev(),committed);
    await run(cy,'settle_stages');
    await run(alice,...cmd);
    assert.equal(await rev(),committed);
    const {receipt:r,order:o}=await call(alice,'stage_detail',key);
    receipts.push(r);
    const taken=offers.filter(t=>t.status===2).sort((a,b)=>Number(a.price-b.price||a.id-b.id));
    assert.equal(taken.length,round?124:127);
    let spent=0n,fee=0n;
    for(const t of taken){
      const cost=t.price*lot/10_000_000_000n;
      spent+=cost;fee+=cost/1000n;maker+=cost/2000n;
      vault+=(cost/1000n+cost/2000n)/2n;
      tape.push({key,makerKey:t.key,price:t.price,cost,time:r.final_ns});
    }
    gross+=spent;taker+=fee;
    assert.deepEqual([r.status,r.source,r.price,r.mark,r.order_id,r.gross,r.fee],[50,3,cap,mark,key,spent,fee]);
    const remaining=round?3n*lot:0n,held=round?306_306n:0n;
    assert.deepEqual([o.some.id,o.some.price,o.some.filled,o.some.remaining,o.some.held,o.some.status],
      [key,bid,amount-remaining,remaining,held,round?1:2]);
    for(const who of [alice,bo]){
      const mine=offers.filter(t=>t.who===who);
      for(let pos=0;pos<mine.length;pos+=32){
        const group=mine.slice(pos,pos+32);
        const actual=await call(who,'order_status',group.map(t=>t.key));
        assert.deepEqual(actual.map(({some:{order:t}})=>[t.id,t.key,t.status,t.filled,t.held]),
          group.map(t=>[t.id,t.key,t.status,t.status===2?lot:0n,t.status===1?lot:0n]));
      }
    }
    const sold=BigInt(tape.length)*lot;
    const wallet=async who=>(await account(who)).wallet.wallet.assets.slice(0,2).map(a=>[a.free,a.held,a.locked]);
    assert.deepEqual(await wallet(alice),[[cash-gross-taker-held,held,0n],[sold+lot,0n,0n]]);
    const away=round?lot:0n;
    assert.deepEqual(await wallet(bo),[[gross-maker,0n,0n],[inventory-sold-away,away,0n]]);
    if(round){
      await run(alice,'cancel_released',key);
      await run(alice,'cancel_released',key);
      await run(bo,'cancel',offers[121].key);
      assert.deepEqual(await wallet(alice),[[cash-gross-taker,0n,0n],[sold+lot,0n,0n]]);
      assert.deepEqual(await wallet(bo),[[gross-maker,0n,0n],[inventory-sold,0n,0n]]);
    }
  }
  assert.equal(await rev()-initial,261n);
  for(const r of receipts)assert.deepEqual((await call(alice,'stage_detail',r.key)).receipt,r);
  for(const who of [alice,bo]){
    const seller=who===bo,all=[];
    let next=0n;
    for(let i=0;i<4;i++){
      const p=await call(who,'my_fill_page',next,251n,64);
      assert.deepEqual([p.code,p.gap,p.high_water,p.has_more],[0,false,251n,i<3]);
      all.push(...p.fills);next=p.next_after;
    }
    assert.equal(next,251n);
    assert.deepEqual(all.map(({asset,fill:f})=>[asset,f.id,f.key,f.maker,f.price,f.amount,f.gross,f.fee,f.at_ns]),
      tape.map((f,i)=>[BTC,BigInt(i+1),seller?f.makerKey:f.key,seller,f.price,lot,f.cost,
        f.cost/(seller?2000n:1000n),f.time]));
  }
  const fees=await call(alice,'protocol_fees',0);
  assert.deepEqual([fees.vault,fees.treasury],[vault,maker+taker-vault]);
  assert.equal((await ctx.call(baseline,'set_dispatch_paused',false)).paused,false);
  for(const p of peers){
    const a=await ctx.call(baseline,'reserve_status',p.asset);
    const n=p===usd?cash:p===btc?inventory+lot:0n;
    assert.deepEqual([a.valid,a.exact,a.actual,a.liabilities,a.fees,a.locked,a.unresolved],
      [true,true,n,n,p===usd?taker+maker:0n,0n,0]);
  }
  assert.deepEqual(await blocks(),history);
  const result={fills:tape.length,profiles,gross:String(gross),taker:String(taker),maker:String(maker),
    vault:String(vault),heldThenReleased:'306306',orders:256,unchangedLedgers:5};
  console.log(JSON.stringify(result));
  return result;
}
