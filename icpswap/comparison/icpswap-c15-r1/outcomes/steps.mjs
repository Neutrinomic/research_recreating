// Appended to the reviewed comparison's setup and inspect() in the local namespace.
const amounts = Result(Record({amount0:Nat,amount1:Nat}));
const more = () => IDL.Service({
  withdrawToSubaccount: IDL.Func([Record({amount:Nat, fee:Nat, subaccount:Vec(Nat8), token:Text})],[Result(Nat)],[]),
  getUserPositionIdsByPrincipal: IDL.Func([IDL.Principal],[Result(Vec(Nat))],['query']),
  claim: IDL.Func([Record({positionId:Nat})],[amounts],[]),
  decreaseLiquidity: IDL.Func([Record({positionId:Nat,liquidity:Text})],[amounts],[]),
});
const sub = Uint8Array.from(Array(32).fill(42));
const fmt = v=>JSON.stringify(v,(_,x)=>typeof x==='bigint'?x.toString():x);
// Ratio powers and integer square roots only. No pool or SDK price formulas are imported.
function sqrt(x) {
  let a=x,b=(a+1n)/2n;
  while (b<a) [a,b]=[b,(b+x/b)/2n];
  return a;
}
function oracle() {
  const scale=1n<<96n, lo=sqrt(10000n**60n*scale**2n/10001n**60n)+1n;
  const hi=sqrt(10001n**60n*scale**2n/10000n**60n)+1n;
  const liquidity=3000n*scale/(scale-lo);
  assert.equal(3000n*hi/(hi-scale),liquidity);
  const ceiling=(a,b)=>(a+b-1n)/b;
  const input=ceiling((scale-lo)*liquidity,lo);
  const fee=ceiling(input*3000n,997000n);
  const used=input+fee,gross=(scale-lo)*liquidity/scale;
  const earned=(((fee<<128n)/liquidity)*liquidity)>>128n;
  return {liquidity,used,fee,gross,earned,claim:earned-earned/5n,principal:(hi-lo)*liquidity*scale/(hi*lo)};
}
async function run(ctx,f) {
  const {tokens,desk,isOld,old,pool}=f;
  const {pic}=ctx;
  const act=isOld?pic.createActor(more,pool):null;
  if(act) act.setPrincipal(alice);
  const ids=async()=>isOld?ok(await act.getUserPositionIdsByPrincipal(alice)):await desk('positions',bytes(alice),0n,32);
  const positionIds=await ids();
  assert.equal(positionIds.length,1);
  const positionId=positionIds[0];
  const {liquidity,used,fee,gross,claim,principal}=oracle();
  const offer=4000n;
  const terms={fee0:2n,fee1:2n,expires:await deadline(pic)};
  const q=min=>({zeroForOne:true,amountIn:String(offer),amountOutMinimum:String(min)});
  const withdraw=(fee)=>({amount:1000n,token:tokens[1].id.toText(),fee,subaccount:sub});
  const read=async()=>({
    ...(await inspect(f)),sub1:await tokens[1].balance(alice,sub),
    lengths:await Promise.all(tokens.map(async t=>(await t.history()).log_length)),
    positions:(await ids()).length,
  });
  const result={};
  async function log(name){
    await pic.advanceTime(1000);await pic.tick(16);
    const v=result[name]=await read();
    console.log('CUT '+fmt({name,side:f.label,v}));
    return v;
  }
  const base=await log('initial');
  assert.equal(base.sub1,0n);
  assert.deepEqual(base.credit,{balance0:6000n,balance1:6000n});
  assert.deepEqual(base.lengths,[5n,5n]);
  if(isOld) assert.equal(ok(await old.quote(q(1n))),gross);
  else {
    const quote=await desk('quote',true,offer);
    assert.deepEqual([quote.used,quote.gross,quote.fee],[used,gross,fee]);
  }
  assert.deepEqual(await log('quote'),base);
  if(isOld) assert.match((await old.swap(q(gross+1n))).err.InternalError,/slippage/i);
  else assert.equal(await desk('submit',intent(6,0,offer,{...terms,minimum:gross+1n,partial:true})),7);
  assert.deepEqual(await log('minimumRefused'),base);
  if(isOld) assert.match((await act.withdrawToSubaccount(withdraw(3n))).err.InternalError,/fee/i);
  else assert.equal(await desk('submit',intent(6,5,1000,{...terms,fee1:3n,zero_for_one:false,subaccount:[...sub]})),1);
  assert.deepEqual(await log('feeRefused'),base);
  if(isOld) assert.equal(ok(await old.swap(q(gross))),gross);
  else {
    assert.equal(await desk('submit',intent(6,0,offer,{...terms,minimum:gross,partial:true})),0);
    const trade=await waitFor(pic,desk,6);
    assert.deepEqual([trade.used,trade.gross,trade.fee],[used,gross,fee]);
  }
  const filled=await log('partial');
  assert.equal(filled.market.liquidity,0n);
  assert.deepEqual(filled,{...base,market:filled.market,credit:{balance0:6000n-used,balance1:6000n+gross}});
  if(isOld) assert.equal(ok(await act.withdrawToSubaccount(withdraw(2n))),1000n);
  else {
    assert.equal(await desk('submit',intent(7,5,1000,{...terms,zero_for_one:false,subaccount:[...sub]})),0);
    assert.equal((await waitFor(pic,desk,7)).output.state,4);
  }
  const sent=await log('withdrawal');
  const expected=structuredClone(filled);
  expected.credit.balance1-=1000n;
  expected.values[4]-=1000n;
  expected.lengths[1]++;
  expected.sub1+=998n;
  assert.deepEqual(sent,expected);
  for(const [op,id,payout,label] of [[3,8n,claim,'claim'],[4,9n,principal,'close']]){
    if(isOld){
      const response=op===3?await act.claim({positionId}):await act.decreaseLiquidity({positionId,liquidity:String(liquidity)});
      assert.deepEqual(ok(response),{amount0:payout,amount1:0n});
    }else{
      const cmd={id,op,position:positionId,lower:0,upper:0,desired0:0n,desired1:0n,
        minimum0:0n,minimum1:0n,liquidity:op===3?[]:[liquidity],limit:0,order:0n,
        other:bytes(Principal.anonymous()),subaccount:[],...terms};
      assert.equal(await desk('liquidity',cmd),0);
      const {output}=await waitFor(pic,desk,id);
      assert.deepEqual([output.state,output.gross,output.fee],[4,payout,2n]);
    }
    const cut=await log(label);
    expected.values[0]+=payout-2n;
    expected.values[1]-=payout;
    expected.lengths[0]++;
    if(op===4) expected.positions=0;
    assert.deepEqual(cut,expected);
  }
  return result;
}
export async function seed(ctx) {
  const wasm=await readFile(process.env.ICPSWAP_POOL_WASM);
  assert.equal(hash(wasm),reviewedHashes[0]);
  assert.equal(ctx.baseline.wasmSha256,'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  const order=process.env.OUTCOME_ORDER;
  assert.ok(['AB','BA'].includes(order));
  const reads={};
  for(const side of order) reads[side]=await run(ctx,await prepare(ctx,side==='A',wasm));
  assert.deepEqual(reads.A,reads.B);
  console.log('OUTCOMES '+fmt({order,original:hash(wasm),rewrite:ctx.baseline.wasmSha256,oracle:oracle(),reads}));
}
