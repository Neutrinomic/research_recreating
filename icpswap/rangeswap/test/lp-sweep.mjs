// Disposable PocketIC load only. Measure sequential local calls. No
// measurement here is a network throughput guarantee or a launch target.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,intent,ledger,named,waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';
const bytes=p=>p.toUint8Array();
const registry=named('lpcap10-registry');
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
      left.fee,right.fee,500,10,[13411757839041284211n,195088n,0n]),true);
  assert.equal(await admin('set_mode',0),true);
  for(const [who,t,amount] of [[alice,left,10_010_000_000n],[bob,right,1_000_000_000_000n]]) {
    await t.mint(who,amount+2n*t.fee);
    await t.approve(who,amount+t.fee);
    assert.equal(await as(who)('submit',intent(1,4,amount,{...terms,zero_for_one:t===left})),0);
    assert.equal((await waitFor(pic,as(who),1)).funding.state,4);
  }
  // The spanning range keeps liquidity active across every gap.
  // All 20,000 initialized boundaries are distinct, including the two
  // endpoints of that spanning position. The initial tick is -200,000.
  const mint=n=>command(n+1,1,n===1?{lower:-200000,upper:0,desired0:1000000n}:
    {lower:20*(n-2)-199990,upper:20*(n-2)-199980,desired0:1000000n});

  assert.equal((await admin('metadata')).tick,-200000);
  const max=1_000_000_000_000n;
  const time=()=>performance.now();
  function log(kind,details) {
    console.log('LP_EDGE_'+kind+' '+JSON.stringify(details,(_,v)=>typeof v==='bigint'?String(v):v));
  }
  async function measure(kind,details,f) {
    const before=await status(ctx);
    const started=time();
    const value=await f();
    const ms=time()-started;
    const after=await status(ctx);
    log(kind,{...details,ms,cycles:before.cycles-after.cycles,heap:after.heap,deltaHeap:after.heap-before.heap,
        value});
    return value;
  }
  let prior=0,quote;
  const original=await buyer('balances');
  for(const n of [64,256,512,1024,2048,4096,6144,8192,10000]) {
    for(let i=prior+1;i<=n;++i) assert.equal(await desk('liquidity',mint(i)),0,'mint '+i);
    prior=n;
    const occupancy=await admin('operator_limits');
    assert.deepEqual([occupancy.positions,occupancy.ticks],[n,2*n]);
    // Tiny-price ranges refund rounded excess. Let those independent
    // settlements finish before attributing records or cycles to a quote.
    for(let i=0;i<32&&(await admin('operator_health')).pending_operations>0;++i) {
      await pic.tick(16);
      await pic.advanceTime(1100);
    }
    await pic.tick(4);
    assert.equal((await admin('operator_health')).pending_operations,0);
    const metadata=await desk('metadata');
    const details={n,ticks:2*n,expectedCrosses:2*n-1};
    quote=await measure('QUOTE',details,()=>buyer('quote',false,max));
    assert.ok(quote.gross>BigInt(n)*990_000n);
    assert.equal(quote.tick,887271);
    const fail=intent(2,0,max,{...terms,zero_for_one:false,minimum:(1n<<64n)-1n,partial:true});
    const result=await measure('MINIMUM',details,()=>buyer('submit',fail));
    assert.equal(result,7);
    assert.deepEqual(await buyer('balances'),original);
    assert.deepEqual(await buyer('metadata'),metadata);
  }
  // Exercise an actual long-range trade and the reverse through ICRC-2.
  const forward=intent(2,0,max,{...terms,zero_for_one:false,minimum:quote.gross,partial:true});
  const direct=await measure('DIRECT',{n:10000},()=>buyer('submit',forward));
  assert.equal(direct,0);
  {
    const actual=await buyer('operation',2n);
    assert.equal(actual.decision,2);
    assert.equal(actual.tick,887271);
    assert.equal(actual.settled,true);
    assert.deepEqual([actual.gross,actual.used],[quote.gross,quote.used]);
    log('DIRECT_RESULT',{used:actual.used,gross:actual.gross,fee:actual.fee,tick:actual.tick});
  }
  const token=left;
  const payer=named('lpcap10-payer'), pay=as(payer);
  await token.mint(payer,max+2n*token.fee);
  await token.approve(payer,max+token.fee);
  const reverse=await measure('REVERSE_QUOTE',{n:10000},()=>pay('quote',true,max));
  // Authorization and funding both succeed. The maximum minimum makes
  // the trade unacceptable only after running the full conversion.
  const snapshot=await pay('metadata');
  const held=intent(1,2,max,{...terms,zero_for_one:true,minimum:(1n<<64n)-1n,partial:true});
  const refunded=await measure('FUNDED_REFUSAL',{n:10000},async()=>{
    assert.equal(await pay('submit',held),0);
    return waitFor(pic,pay,1n);
  });
  assert.equal(refunded?.settled,true);
  assert.deepEqual([refunded.decision,refunded.funding.state,refunded.output.state,refunded.refund.state,refunded.refund.gross],[3,4,0,4,max]);
  const unchanged=await pay('metadata');
  assert.ok(unchanged.records>snapshot.records);
  assert.deepEqual({...unchanged,records:snapshot.records},{...snapshot});
  const balance=await token.balance(payer);
  assert.equal(balance,max-token.fee);
  assert.equal((await pay('balances')).reserved0,0n);
  assert.equal((await pay('balances')).reserved1,0n);
  const old=await token.history();
  assert.equal(await pay('submit',held),0);
  await pic.tick(16);
  assert.equal((await token.history()).log_length,old.log_length);
  await token.mint(payer,3n*token.fee);
  await token.approve(payer,max+token.fee);
  const order=intent(2,2,max,{...terms,zero_for_one:true,minimum:reverse.gross,partial:true});
  const final=await measure('FUNDED',{n:10000},async()=>{
    assert.equal(await pay('submit',order),0);
    return waitFor(pic,pay,2n);
  });
  const result=await pay('operation',2n);
  log('SETTLEMENT',{result,balances:await pay('balances'),left:await left.balance(payer),right:await right.balance(payer)});
  assert.equal(final?.settled,true);
  assert.equal(result.funding.state,4);
  assert.equal(result.output.state,4);
  assert.equal(result.refund.state,4);
  assert.equal(result.decision,2);
  assert.equal(result.tick,-887272);
  assert.deepEqual([result.gross,result.used],[reverse.gross,reverse.used]);
  assert.equal(await left.balance(payer),max-result.used-left.fee);
  assert.equal(await right.balance(payer),result.gross-right.fee);
  assert.equal(result.refund.gross,max-result.used);
  const closed=await pay('balances');
  assert.deepEqual([closed.available0,closed.available1,closed.reserved0,closed.reserved1],[0n,0n,0n,0n]);

  // Read every entry at capacity, including the final partial pages.
  const scan=time();
  let after=0n, positions=0;
  for(;;) {
    const page=await desk('position_page',true,after,64);
    assert.equal(page.total,10000);
    if(!page.rows.length) break;
    assert.ok(page.rows.length<=64);
    for(const p of page.rows) {
      assert.equal(p.id,++after);
      assert.equal(p.principal1,0n);
      ++positions;
    }
  }
  assert.equal(positions,10000);
  let edge=-887273, ticks=0;
  for(;;) {
    const page=await desk('ticks',edge,64);
    if(!page.length) break;
    assert.ok(page.length<=64);
    for(const t of page) {
      assert.equal(t.id,ticks<19999?-200000+10*ticks:0);
      edge=t.id;
      ++ticks;
    }
  }
  assert.equal(ticks,20000);
  const sum=await desk('sum_tick');
  assert.ok(sum.magnitude.every(x=>x===0n));
  const words=await desk('tick_bitmaps');
  const popCount=words.flatMap(w=>w.bits).reduce((n,b)=>n+b.toString(2).replaceAll('0','').length,0);
  assert.equal(popCount,ticks);
  log('BACKUP',{positions,ticks,words:words.length,ms:time()-scan});
}
