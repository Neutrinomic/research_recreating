// The runner prepends the exact pinned comparison setup (before trade())
// and mounts this composed source over test/compare.mjs, read-only in a
// private, loopback-only namespace. No source file is modified.
const owners=[alice,bob,named('third'),named('fourth')];
async function seedTraders(ctx,f) {
  f.clients=[];
  const expires=await deadline(ctx.pic);
  for(const [j,owner] of owners.entries()) {
    const actor=ctx.pic.createActor(service,f.pool);
    actor.setPrincipal(owner);
    const desk=(name,...args)=>ctx.callAs(owner,ctx.baseline,name,...args);
    f.clients.push({actor,desk});
    if(j===0)continue;
    for(const [k,t] of f.tokens.entries()) {
      await t.mint(owner,6004n);await t.approve(owner,6002n);
      if(f.isOld) assert.equal(ok(await actor.depositFrom({token:t.id.toText(),fee:2n,amount:6000n})),6000n);
      else {
        const request=intent(k+1,4,6000n,{zero_for_one:k===0,expires,fee0:2n,fee1:2n});
        assert.equal(await desk('submit',request),0);
        assert.equal((await waitFor(ctx.pic,desk,request.id)).funding.state,4);
      }
    }
  }
}
const Q=1n<<96n, L=1001550n;
const ceildiv=(a,b)=>(a+b-1n)/b;
function directOracle(n) {
  let price=Q, c=[6000n,6000n];
  const rows=[];
  for(let i=0;i<n;++i) {
    // All trades stay inside [-60, 60), one direction per four-party wave.
    const input=i<4?0:(Math.floor(i/4)+1)%2, left=input===0, amount=100n;
    const net=amount*997000n/1000000n;
    const next=left?ceildiv(L*Q*price,L*Q+net*price):price+net*Q/L;
    assert.ok(next>Q*999n/1000n && next<Q);
    const gross=left?L*(price-next)/Q:L*Q*(next-price)/(next*price);
    assert.ok(gross>=1n && c[input]>=amount);
    // At these quantities, permuting a wave between owners leaves every
    // output identical. Enforce this independently of PocketIC ordering.
    if(i%4)assert.equal(gross,rows[i-1].gross);
    else {c[input]-=amount;c[1-input]+=gross;}
    rows.push({left,amount,fee:amount-net,gross,price:next,credit:{balance0:c[0],balance1:c[1]}});
    price=next;
  }
  return rows;
}
async function inspectState(f,expected) {
  const values=[];
  for(const t of f.tokens) {
    values.push(await t.balance(f.pool));
    for (const owner of owners) values.push(await t.balance(owner),(await t.allowance(owner)).allowance);
  }
  const market=await f.metadata(),credit=await f.balance();
  for(const [i,{actor,desk}] of f.clients.entries()) {
    if(f.isOld)assert.deepEqual(ok(await actor.getUserUnusedBalance(owners[i])),credit);
    else {
      const row=await desk('balances');
      assert.deepEqual([row.available0,row.available1,row.reserved0,row.reserved1],[credit.balance0,credit.balance1,0n,0n]);
    }
  }
  assert.equal(market.liquidity,L);
  assert.equal(market.sqrtPriceX96,expected?.price??Q);
  assert.deepEqual(credit,expected?.credit??{balance0:6000n,balance1:6000n});
  return {market,credit,values};
}
const oldRequest=Record(Swap),oldResponse=Result(Nat);
function payloads(ctx,f,from,rows,expires) {
  const wire=ctx.baseline.wire.submit;
  return rows.map(({amount,left},j)=>{
    const index=(from+j)%4, id=BigInt(Math.floor((from+j)/4)+(index===0?6:3));
    const request=f.isOld?IDL.encode([oldRequest],[{zeroForOne:left,amountIn:String(amount),amountOutMinimum:'1'}]):
       wire.encodeRequest([intent(id,0,amount,{zero_for_one:left,expires,fee0:2n,fee1:2n})]);
    return {id,index,call:{canisterId:f.pool,sender:owners[index],method:f.isOld?'swap':wire.methodName,payload:new Uint8Array(request)}};
  });
}
async function cohort(ctx,f,from,rows,width) {
  const {pic}=ctx, requests=payloads(ctx,f,from,rows,await deadline(pic));
  // Consecutive status observations at the same simulated time calibrate
  // the per-observation cost for this pool, independent of the other side.
  const baseline=await snapshot(ctx,f.pool),start=await snapshot(ctx,f.pool);
  const ticketTimes=[];
  const now=()=>performance.now();
  const t0=now();
  for(let i=0;i<requests.length;i+=width) {
    for(let j=i;j<i+width;++j) {
      const o=requests[j];
      o.sent=now();
      o.ticket=await pic.client.submitCall(o.call);
    }
    for(let j=i;j<i+width;++j) {
      const o=requests[j];
      const result=await pic.client.awaitCall(o.ticket);
      const bytes=new Uint8Array(result.body);
      if(f.isOld) assert.equal(ok(IDL.decode([oldResponse],bytes)[0]),rows[j].gross,'original output at '+(from+j));
      else assert.equal(ctx.baseline.wire.submit.decodeResponse(bytes),0);
      ticketTimes.push([o.sent-t0,now()-t0]);
    }
  }
  const elapsedMs=now()-t0;
  // Direct credit settles at the update. Drain background activity separately.
  await pic.advanceTime(5000);
  await pic.tick(16);
  const drainMs=now()-t0-elapsedMs;
  const end=await snapshot(ctx,f.pool),probe=await snapshot(ctx,f.pool);
  const probeCost=baseline.cycles-start.cycles;
  assert.equal(probeCost,end.cycles-probe.cycles);
  assert.equal(start.wasm,end.wasm);
  const rawCycles=start.cycles-end.cycles;
  assert.ok(rawCycles>probeCost);
  // Check every RSX durable receipt, outside the measured window.
  if(!f.isOld)for(let j=0;j<requests.length;++j) {
    const {id}=requests[j],{amount,fee,gross,left}=rows[j];
    const r=await f.clients[requests[j].index].desk('operation',id);
    assert.deepEqual([r.id,r.decision,r.settled,r.zero_for_one,r.used,r.gross,r.fee],[id,2,true,left,amount,gross,fee]);
  }
  const latency=ticketTimes.map(([s,e])=>e-s);
  return {side:f.isOld?'A':'B',from,width,completions:requests.length,backlog:0,refusals:0,timeouts:0,
    elapsedMs,drainMs,ticketTimes,p50:percentile(latency,0.5),p95:percentile(latency,0.95),
    rate:requests.length*1000/elapsedMs,rawCycles,probeCost,netCycles:rawCycles-probeCost,
    cyclesPer: Number(rawCycles-probeCost)/requests.length,
    heapBefore:start.heap,heapAfter:end.heap,stableBefore:start.stable,stableAfter:end.stable,
    memoryBefore:start.memory,memoryAfter:end.memory};
}
export async function seed(ctx) {
  const wasm=await readFile(process.env.ICPSWAP_POOL_WASM);
  assert.equal(hash(wasm),reviewedHashes[0]);
  assert.equal(ctx.baseline.wasmSha256,'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  const width=Number(process.env.SCALE_WIDTH),repeat=Number(process.env.SCALE_REPEAT);
  assert.ok([1,4].includes(width) && [0,1,2,3].includes(repeat));
  const smoke=repeat===0;
  const original=await prepare(ctx,true,wasm);
  const rewrite=await prepare(ctx,false,wasm);
  const pair=[original,rewrite], results=[];
  const spec=smoke?[[4,false],[4,true]]:[[8,false],[32,true],[64,false],[32,true]];
  const rows=directOracle(spec.reduce((a,b)=>a+b[0],0));
  for(const f of pair) await seedTraders(ctx,f);
  await ctx.pic.advanceTime(5000);await ctx.pic.tick(16);
  const initial=await inspectState(original);
  assert.deepEqual(initial,await inspectState(rewrite));
  let from=0;
  for(const [count,measured] of spec) {
    const work=rows.slice(from,from+count);
    const order=(repeat+(from>40?1:0))%2===1?[0,1]:[1,0];
    const result=[];
    for(const j of order)result.push(await cohort(ctx,pair[j],from,work,width));
    const a=await inspectState(original,work.at(-1)),b=await inspectState(rewrite,work.at(-1));
    assert.deepEqual(a,b);assert.deepEqual(a.values,initial.values);
    results.push({measured,from,count,state:a,result});
    from+=count;
  }
  console.log('SCALE_PAIR '+JSON.stringify({width,repeat,initial,results,original:hash(wasm),rewrite:ctx.baseline.wasmSha256},
         (_,v)=>typeof v==='bigint'?v.toString():v));
}
