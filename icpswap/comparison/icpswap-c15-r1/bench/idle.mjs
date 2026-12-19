// Disposable PocketIC only. The original Wasm is built from reviewed source
// in a temporary directory. Never run upstream shell scripts or bundled Wasm.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,intent,ledger,named,waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';
const hash = data => createHash('sha256').update(data).digest('hex');
// The Motoko compiler records the source path. Keep the two reviewed
// invocations explicit. Only the relative invocation is needed to reproduce.
const reviewedHashes = [
  'c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440',
  '1f89ebda9a75b1c14dbab916559d2175057b3471f76acca3ef2eab3e8e18dad9',
];
const {Nat,Int,Text,Record,Variant,Bool,Null,Opt,Vec,Nat8} = IDL;
const Token = Record({standard:Text,address:Text});
const ErrorType=Variant({InsufficientFunds:Null,CommonError:Null,InternalError:Text,UnsupportedToken:Text});
const Result = ok=>Variant({ok,err:ErrorType});
const Swap = {zeroForOne:Bool,amountIn:Text,amountOutMinimum:Text};
const service = () => IDL.Service({
  init:IDL.Func([Nat,Int,Nat],[],[]),
  setMode:IDL.Func([Variant({Normal:Null,WithdrawOnly:Null})],[],[]),
  depositFrom:IDL.Func([Record({token:Text,amount:Nat,fee:Nat})],[Result(Nat)],[]),
  mint:IDL.Func([Record({token0:Text,token1:Text,fee:Nat,tickLower:Int,tickUpper:Int,
    amount0Desired:Text,amount1Desired:Text})],[Result(Nat)],[]),
  quote:IDL.Func([Record(Swap)],[Result(Nat)],['query']),
  swap:IDL.Func([Record(Swap)],[Result(Nat)],[]),
  depositFromAndSwap:IDL.Func([Record({...Swap,tokenInFee:Nat,tokenOutFee:Nat})],[Result(Nat)],[]),
  metadata:IDL.Func([],[Result(Record({liquidity:Nat,sqrtPriceX96:Nat,tick:Int}))],['query']),
  getUserUnusedBalance:IDL.Func([IDL.Principal],[Result(Record({balance0:Nat,balance1:Nat}))],['query']),
});
const bytes = p => p.toUint8Array();
const ok = result => { assert.equal(result.err,undefined,JSON.stringify(result.err));return result.ok; };
const registry=named('comparison-registry');
async function snapshot({pic,sender},canisterId) {
  const targetSubnetId=await pic.getCanisterSubnetId(canisterId);
  const arg=IDL.encode([Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]);
  const response=await pic.updateCall({canisterId:Principal.managementCanister(),sender,targetSubnetId,
    method:'canister_status',arg});
  const [s]=IDL.decode([Record({cycles:Nat, idle_cycles_burned_per_day:Nat, memory_size:Nat, module_hash:Opt(Vec(Nat8)),memory_metrics:Record({
    wasm_memory_size:Nat,stable_memory_size:Nat,wasm_binary_size:Nat,global_memory_size:Nat,
    custom_sections_size:Nat,canister_history_size:Nat,wasm_chunk_store_size:Nat,
    snapshots_size:Nat,log_memory_store_size:Opt(Nat)
  })})],response);
  return {at:Math.floor(await pic.getTime()),parts:s.memory_metrics,cycles:s.cycles, heap:s.memory_metrics.wasm_memory_size, stable:s.memory_metrics.stable_memory_size,
    idle:s.idle_cycles_burned_per_day, memory:s.memory_size, wasm:Buffer.from(s.module_hash[0]).toString('hex')};
}
const emit = (who,stage,data) => console.log('IDLE '+JSON.stringify(
  {who,stage,...data},(_,v)=>typeof v==='bigint'?v.toString():v));
const price = limbs=>limbs.reduceRight((n,w)=>(n<<64n)+w,0n);
const elapsed = start => Math.round((performance.now()-start)*1000)/1000;
const percentile=(v,q)=>[...v].sort((a,b)=>a-b)[Math.ceil(q*v.length)-1];

async function prepare(ctx,isOld,wasm) {
  const {pic,sender,baseline}=ctx;
  const pool = isOld ? await pic.createCanister({sender,controllers:[sender],cycles:100_000_000_000_000n}) : ctx.canisterId;
  const mark = async stage => emit(isOld?'icpswap':'rangeswap',stage,await snapshot(ctx,pool));
  if(!isOld) await mark('installed');
  const tokens=[await ledger(ctx,pool,2n),await ledger(ctx,pool,2n)];
  tokens.sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  const [a,b]=tokens, [token0,token1]=tokens.map(t=>t.id.toText());
  const client=caller=>async (name,...args)=>ctx.callAs(caller,baseline,name,...args);
  const desk=client(alice);
  const terms={fee0:2n,fee1:2n,expires:await deadline(pic)};
  const as=owner=>{const actor=pic.createActor(service,pool);actor.setPrincipal(owner);return actor};
  let old;
  if(isOld) {
    // All constructor peers belong to this isolated subnet. A non-pool
    // observer absorbs the original pool's asynchronous index notification.
    const sink=await pic.createCanister({sender,controllers:[sender]});
    const arg=IDL.encode([Token,Token,IDL.Principal,IDL.Principal,IDL.Principal],
      [{standard:'ICRC2',address:token0},{standard:'ICRC2',address:token1},sink,sink,sink]);
    await pic.installCode({sender,canisterId:pool,wasm,arg});
    await mark('installed');
    const admin=as(sender);
    await admin.init(3000n,60n,1n<<96n);
    await mark('initialized');
    await admin.setMode({Normal:null});
    old=as(alice);
  } else {
    assert.equal(await client(sender)('authorize_registry',bytes(registry)),true);
    assert.equal(await client(registry)('activate_pool',1n,bytes(alice),bytes(a.id),bytes(b.id),2n,2n,3000,60,[0n,1n<<32n,0n]),true);
    await mark('initialized');
    assert.equal(await client(sender)('set_mode',0),true);
  }
  assert.equal((await snapshot(ctx,pool)).wasm,isOld?hash(wasm):baseline.wasmSha256);
  await mark('active');
  let high=0;
  async function submit(route,amount,zero_for_one) {
    const request=intent(++high,route,amount,{...terms,zero_for_one});
    assert.equal(await desk('submit',request),0);
    return request.id;
  }
  async function deposit(i,amount) {
    const t=tokens[i];
    await t.mint(alice,amount+4n);
    await t.approve(alice,amount+2n);
    if(isOld) assert.equal(ok(await old.depositFrom({token:t.id.toText(),fee:2n,amount})),amount);
    else assert.equal((await waitFor(pic,desk,await submit(4,amount,i===0))).funding.state,4);
  }
  await deposit(0,3000n);
  await mark('first-deposit');
  await deposit(1,3000n);
  // Exclude the two deposits and approvals from opening a funded range.
  await pic.tick(12);
  const openBefore = await snapshot(ctx,pool);
  if(isOld) ok(await old.mint({token0,token1,fee:3000n,tickLower:-60n,tickUpper:60n,
    amount0Desired:'3000',amount1Desired:'3000'}));
  else assert.equal(await desk('liquidity',{...terms,id:BigInt(++high),op:1,position:0n,
    desired0:3000n,desired1:3000n,minimum0:0n,minimum1:0n,liquidity:[],lower:-60,upper:60,order:0n,
    limit:0,other:bytes(Principal.anonymous()),subaccount:[]}),0);
  await pic.tick(12);
  const openAfter = await snapshot(ctx,pool);
  await mark('minted');
  const mint = {cycles:openBefore.cycles-openAfter.cycles,
    heapGrowth:openAfter.heap-openBefore.heap, heap:openAfter.heap};
  assert.ok(mint.cycles > 0n && openAfter.wasm === openBefore.wasm);
  async function metadata() {
    if(isOld) return ok(await old.metadata());
    const m=(await desk('market_snapshot')).some;
    return {liquidity:price(m.active),sqrtPriceX96:price(m.sqrt),tick:BigInt(m.tick)};
  }
  const m=await metadata();
  assert.deepEqual([m.liquidity,m.sqrtPriceX96,m.tick],[1001550n,1n<<96n,0n]);
  async function balance() {
    if(isOld) return ok(await old.getUserUnusedBalance(alice));
    const {available0:balance0,available1:balance1,reserved0,reserved1}=await desk('balances');
    assert.deepEqual([reserved0,reserved1],[0n,0n]);
    return {balance0,balance1};
  }
  await deposit(0,6000n);
  await deposit(1,6000n);
  assert.deepEqual(await balance(),{balance0:6000n,balance1:6000n});
  for (const t of tokens) {
    await t.mint(alice,50002n);
    await t.approve(alice,50000n);
  }
  await mark('funded');
  return {pool, mark, mint, tokens, balance, metadata, old, desk, submit, isOld,
    label:isOld?'icpswap':'rangeswap'};
}

async function trade(ctx, f, wallet, left) {
  const {pic}=ctx;
  const {old,desk,submit,isOld,tokens}=f;
  const q={zeroForOne:left,amountIn:'100',amountOutMinimum:'1'};
  const start=performance.now();
  const expected=isOld ? ok(await old.quote(q)) : (await desk('quote',left,100n)).gross;
  const quoteMs=elapsed(start);
  assert.ok(expected>0n);
  const out=tokens[Number(left)];
  const target=wallet?(await out.balance(alice))+expected-2n:0n;
  const t=performance.now();
  if (isOld) {
    const gross=wallet?ok(await old.depositFromAndSwap({...q,tokenInFee:2n,tokenOutFee:2n})):ok(await old.swap(q));
    assert.equal(gross,expected);
  } else {
    const id=await submit(wallet?2:0,100n,left);
    if(wallet) {
      const row=await waitFor(pic,desk,id);
      assert.deepEqual([row.gross,row.output.state],[expected,4]);
    }
  }
  if(wallet) {
    for(let i=0;i<80;i++){
      if(await out.balance(alice)===target) break;
      await pic.advanceTime(100);
      await pic.tick(2);
    }
    assert.equal(await out.balance(alice),target);
  }
  return {gross:expected,ms:elapsed(t),quoteMs};
}
async function inspect(f) {
  const values=[];
  for(const t of f.tokens) values.push(await t.balance(alice),await t.balance(f.pool),(await t.allowance(alice)).allowance);
  return {market:await f.metadata(),credit:await f.balance(),values};
}
export async function seed(ctx) {
  const wasm=await readFile(process.env.ICPSWAP_POOL_WASM);
  const originalHash=hash(wasm);
  assert.ok(reviewedHashes.includes(originalHash), "Unexpected upstream image");
  const old=await prepare(ctx,true,wasm);
  const app=await prepare(ctx,false);
  const pair=[old,app];
  const count=Number(process.env.COMPARISON_TRADES||32);
  assert.ok([2,4,8,16,32,64].includes(count));
  const mint = pair.map(f => ({pool:f.label,...f.mint}));
  assert.deepEqual(await inspect(old), await inspect(app));
  const result=[];
  for(const wallet of [false,true]) {
    const stats=pair.map(()=>({ms:[],quote:[],gross:0n}));
    const before=[await snapshot(ctx,old.pool),await snapshot(ctx,app.pool)];
    for(let i=0;i<count;i++){
      const left=i%2===0;
      const outputs=[];
      for(const j of (i%4<2?[0,1]:[1,0])) {
        const r=await trade(ctx,pair[j],wallet,left);
        stats[j].ms.push(r.ms);stats[j].quote.push(r.quoteMs);stats[j].gross+=r.gross;
        outputs.push(r.gross);
      }
      assert.equal(outputs[0],outputs[1]);
      if([0,3,7,15,count-1].includes(i))
        for (const f of pair) await f.mark((wallet?'wallet':'direct')+'-'+(i+1));
    }
    // Drain both pools' immediate work and the source's short activity timers.
    await ctx.pic.advanceTime(5000);
    await ctx.pic.tick(16);
    for (const f of pair) await f.mark((wallet?'wallet':'direct')+'-drained');
    const after=[await snapshot(ctx,old.pool),await snapshot(ctx,app.pool)];
    const a=await inspect(old), b=await inspect(app);
    assert.deepEqual(a,b);
    for(const [j,f] of pair.entries()){
      const x=stats[j], cost=before[j].cycles-after[j].cycles;
      result.push({pool:f.label,route:wallet?'wallet':'direct',n:count,cycles:cost,
        cyclesPerTrade:Number(cost)/count, heap:after[j].heap,stable:after[j].stable,
        heapGrowth:after[j].heap-before[j].heap, gross:x.gross,
        idleCyclesPerDay:after[j].idle, totalMemory:after[j].memory,
        quoteP50:percentile(x.quote,.5), p50:percentile(x.ms,.5),p95:percentile(x.ms,.95)});
    }
  }
  const final=await inspect(app);
  for (const f of pair) await f.mark('quiet-start');
  for (const f of pair) await f.mark('quiet-control');
  for (let t=1;t<=96*60;t++) {
    await ctx.pic.advanceTime(60_000);
    await ctx.pic.tick(12);
    if(t%1440===0) for (const f of pair) await f.mark('quiet-'+t);
  }
  // Both approvals expire at 600 seconds. Every other financial value remains unchanged.
  for (const i of [2,5]) {assert.ok(final.values[i] > 0n);final.values[i]=0n;}
  assert.deepEqual(await inspect(old),final);
  assert.deepEqual(await inspect(app),final);
  console.log('PAIRED_COMPARISON '+JSON.stringify({originalHash,appHash:ctx.baseline.wasmSha256,mint,result},
    (_,v)=>typeof v==='bigint'?v.toString():v));
}
