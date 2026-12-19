// Diagnostic for the v2 oracle rejection. Evaluate the original wave schedule
// in submission order, stopping just after the first leftwards split at Q96.
// Equal gross within a wave is deliberately not assumed for this probe.
export async function seed(ctx) {
  const wasm=await readFile(process.env.ICPSWAP_POOL_WASM);
  assert.equal(hash(wasm),reviewedHashes[0]);
  assert.equal(ctx.baseline.wasmSha256,'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  const a=await prepare(ctx,true,wasm),b=await prepare(ctx,false,wasm);
  for(const f of [a,b])await seedTraders(ctx,f);
  const expires=await deadline(ctx.pic),results=[];
  let x=Q;
  for(let i=0;i<9;++i) {
    const left=i<4 || i===8,owner=i%4;
    let start=x,netIn=100n,paidFee=0n,output=0n;
    if(i===8) {
      assert.ok(x>Q);
      const toEdge=ceildiv(L*(x-Q),x);
      paidFee=ceildiv(toEdge*3n,997n);
      netIn-=toEdge+paidFee;
      output=L*(x-Q)/Q;
      assert.deepEqual([toEdge,paidFee,output],[1n,1n,0n]);
      start=Q;
    }
    const usable=netIn*997n/1000n;
    paidFee+=netIn-usable;
    const end=left?ceildiv(L*Q*start,L*Q+usable*start):start+usable*Q/L;
    output+=left?L*(start-end)/Q:L*Q*(end-start)/(end*start);
    const original=ok(await a.clients[owner].actor.swap({zeroForOne:left,amountIn:'100',amountOutMinimum:'1'}));
    const {desk}=b.clients[owner];
    const id=BigInt(Math.floor(i/4)+(owner===0?6:3));
    assert.equal(await desk('submit',intent(id,0,100n,{zero_for_one:left,expires,fee0:2n,fee1:2n})),0);
    const receipt=await desk('operation',id);
    assert.deepEqual([receipt.id,receipt.decision,receipt.settled,receipt.fee,receipt.used,receipt.gross],
        [id,2,true,paidFee,100n,output]);
    assert.equal(original,output);
    const market=await a.metadata();
    assert.deepEqual(market,await b.metadata());
    assert.equal(market.sqrtPriceX96,end);
    const balance=ok(await a.clients[owner].actor.getUserUnusedBalance(owners[owner]));
    const other=await desk('balances');
    assert.deepEqual([balance.balance0,balance.balance1,0n,0n],[other.available0,other.available1,other.reserved0,other.reserved1]);
    results.push({i,owner,left,original,rewrite:receipt.gross,expected:output,fee:paidFee,market,balance});
    x=end;
  }
  assert.equal(results.at(-1).original,96n);
  console.log('SCALE_PAIR '+JSON.stringify({width:1,repeat:0,diagnostic:'tick zero, excluded from comparison',results,
      original:hash(wasm),rewrite:ctx.baseline.wasmSha256},(_,v)=>typeof v==='bigint'?v.toString():v));
}
