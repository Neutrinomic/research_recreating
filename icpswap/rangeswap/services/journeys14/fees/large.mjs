// J19 local-only populated KEEP. Real registry activations and ICRC fixture ledgers.
// The RSX runner uses this file with fees-v3 as baseline and fees-v4 as candidate.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {init} from '../../../peers/ledger/idl.mjs';
import {bytes,client,digest,install} from '../../../services/registry/test/wallet.mjs';
import {loadPool} from '../../../services/registry/test/rehearse.mjs';
import {activeMarket} from '../../fees-v4/test/registry.mjs';
export {args} from '../../../test/chunked.mjs';

const V3='41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7';
const POOL='ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const REGISTRY='be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const LEDGER='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const hex=x=>Buffer.from(x).toString('hex');
const receiver=(ctx,image)=>(...args)=>ctx.call(image,...args);
const bankSide=(r,bank)=>hex(r.token0)===hex(bytes(bank.id))?0:1;

async function cycles(fees) {
  const c=await fees('cycle_info');
  return (c.balance_high<<64n)+c.balance_low;
}

// 127 bank pairs use 128 tokens. One additional tier on the first pair uses
// the last pool ID without allocating an impossible 129th token.
async function market(ctx,fees) {
  const f=await activeMarket(ctx);
  const {gov,govern,bank,token,registry,registryWire}=f;
  const {sender,pic}=ctx;
  const {wire,wasm,arg}=await loadPool();
  const ledger=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.deepEqual([f.registryHash,digest(wasm),hex(f.found.hash),bank.hash,digest(ledger)],
    [REGISTRY,POOL,POOL,LEDGER,LEDGER]);
  assert.equal(wire.configure,undefined);
  assert.equal(await fees('configure',bytes(bank.id),bytes(token.id),bytes(gov)),true);
  assert.equal(await fees('bind_registry',bytes(registry)),true);
  const user=client(pic,registry,registryWire,sender);
  const expires=async()=>(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  await bank.mint(sender,385n);
  await bank.approve(sender,383n);
  assert.equal((await user('move_funds',1n,2,381n,2n,await expires())).state,2);
  assert.equal(await client(pic,f.id,wire,gov)('set_mode',0),true);
  const keys=[{id:f.id,creation:f.creation,token:token.id,tier:3000}];
  let nonce=2n;
  async function grow(to) {
    assert.ok(to>=keys.length && to<=128);
    while(keys.length<to) {
      const last=keys.length===127;
      const peer=last?token.id:await install(ctx,ledger,IDL.encode(init({IDL}),[3n]));
      const tier=last?500:3000;
      if (!last) assert.equal(await govern('set_token',bytes(peer),3n,true),0);
      const id=await install(ctx,wasm,arg);
      assert.equal(await client(pic,id,wire,sender)('authorize_registry',bytes(registry)),true);
      await pic.updateCanisterSettings({canisterId:id,sender,controllers:[gov,registry]});
      assert.equal(await govern('queue_pool',bytes(id)),0);
      const end=await expires();
      const pass=await user('issue',nonce++,bytes(bank.id),bytes(peer),tier,3n,end);
      assert.equal(pass.state,4);
      const made=await user('create_pool',nonce++,pass.ticket,[0n,1n<<32n,0n],end);
      assert.equal(made.state,2);
      assert.ok(made.creation>keys.at(-1).creation);
      assert.equal(await client(pic,id,wire,gov)('set_mode',0),true);
      keys.push({id,creation:made.creation,token:peer,tier});
    }
  }
  return {...f,keys,grow};
}

async function listing(f,retired=[]) {
  const rows=[], pages=[];
  let after=0n;
  for (let i=0;i<5;i++) {
    const page=await f.govern('pools',3,after,32);
    pages.push(page.length);
    assert.ok(page.length<=32);
    for(const entry of page) {
      assert.ok(entry.creation>after);
      after=entry.creation;
      rows.push(entry);
    }
    if (page.length!==32) break;
  }
  assert.ok(pages.at(-1)<32);
  const live=f.keys.filter((_,i)=>!retired.includes(i));
  assert.equal(rows.length,live.length);
  for (const [i,e] of rows.entries()) {
    const given=live[i];
    assert.deepEqual([e.id,e.creation,e.phase,e.tier,hex(e.hash)],[bytes(given.id),given.creation,3,given.tier,POOL]);
    assert.deepEqual([hex(e.ledger0),hex(e.ledger1)].sort(),[hex(bytes(f.bank.id)),hex(bytes(given.token))].sort());
  }
  return {rows,pages};
}

async function checkRoutes(fees,f,expected,retired,limit) {
  const cap=await fees('route_capacity');
  const used=f.keys.length;
  assert.deepEqual([cap.limit,cap.used,cap.remaining,cap.listed,cap.ready,cap.failed,cap.last_sync_code.some],
    [limit,used,limit-used,expected.length,true,false,0]);
  const routes=await fees('routes'), tokens=await fees('tokens');
  assert.equal(routes.length,used);
  const unique=new Set();
  for (const [i,r] of routes.entries()) {
    const key=f.keys[i];
    assert.deepEqual([r.pool,r.fee_ppm,r.active,r.listed],[bytes(key.id),key.tier,true,!retired.includes(i)]);
    assert.deepEqual([hex(r.token0),hex(r.token1)].sort(),[hex(bytes(f.bank.id)),hex(bytes(key.token))].sort());
    if (!r.listed) continue;
    const listed=expected.find(e=>e.creation===key.creation);
    assert.deepEqual([r.token0,r.token1],[listed.ledger0,listed.ledger1]);
    unique.add(hex(r.token0));
    unique.add(hex(r.token1));
  }
  assert.deepEqual(tokens.map(hex),[...unique]);
  return {cap,routes,tokens};
}

async function sync(fees,f,{limit=128,retired=[],run=false}={}) {
  const {rows,pages}=await listing(f,retired);
  const before=await cycles(fees);
  assert.equal(await fees('start',true),true);
  assert.equal((await fees('status')).phase,6);
  assert.deepEqual(await fees('tokens'),[]);
  assert.equal(await fees('advance'),true);
  const after=await cycles(fees);
  const s=await fees('status');
  assert.deepEqual([s.phase,s.count,s.sync_failed],[1,f.keys.length,false]);
  if (!run) assert.equal(await fees('recover_worker',s.generation,1,0n,true),true);
  const snapshot=await checkRoutes(fees,f,rows,retired,limit);
  console.log('J19_SYNC',JSON.stringify({limit,used:s.count,listed:rows.length,pages,
    tokens:snapshot.tokens.length,receiverBefore:String(before),receiverAfter:String(after),
    receiverDelta:String(before-after)}));
  return snapshot;
}

async function complete(fees,pic,id) {
  let s;
  for (let step=0;step<24;step++) {
    assert.equal(await fees('advance'),true);
    s=await fees('status');
    if (s.completed===id) {
      assert.equal(s.active.id,0n);
      return s;
    }
    assert.equal(s.active.id,id);
    await pic.tick(4);
  }
  assert.fail('receiver command '+id+' remained pending');
}

async function deposit(ctx,fees,f,index,nonce,id,wallet) {
  const {bank,gov}=f;
  const route=await fees('route',index), side=bankSide(route,bank);
  const pool=f.keys[index].id;
  const sub=new Uint8Array(32);
  sub[0]=bytes(ctx.canisterId).length;
  sub.set(bytes(ctx.canisterId),1);
  await bank.admin.mint({owner:pool,subaccount:[sub]},100n);
  assert.deepEqual((await fees('balances',index,side)).some,[wallet,100n,0n,2n]);
  assert.equal(await fees('request',nonce,5,index,side,0n,2,0n,bytes(gov)),true);
  await complete(fees,ctx.pic,id);
  const [row]=await fees('logs',id-1n,1);
  assert.deepEqual([row.id,row.route,row.side,row.kind,row.code,row.deposited],[id,index,side,5,0,98n]);
  assert.deepEqual((await fees('balances',index,side)).some,[wallet,0n,98n,2n]);
  return {row,side};
}

export async function seed(ctx) {
  const fees=receiver(ctx,ctx.baseline);
  assert.equal(ctx.baseline.wasmSha256,V3);
  assert.equal(ctx.baseline.descriptor.methods.length,27);
  const f=await market(ctx,fees);
  await f.grow(32);
  const prior=await sync(fees,f,{limit:32});
  const first=await deposit(ctx,fees,f,0,1n,1n,0n);
  await f.grow(33);
  const {rows,pages}=await listing(f);
  assert.deepEqual(pages,[32,1]);
  assert.equal(await fees('start',true),true);
  assert.equal(await fees('advance'),false);
  const cap=await fees('route_capacity');
  assert.deepEqual([cap.limit,cap.used,cap.listed,cap.remaining,cap.ready,cap.failed,cap.last_sync_code.some,cap.last_success],
    [32,32,32,0,false,true,7,prior.cap.last_success]);
  assert.deepEqual(await fees('routes'),prior.routes);
  assert.deepEqual(await fees('tokens'),[]);
  assert.equal(await fees('request',2n,2,0,first.side,0n,2,0n,bytes(f.gov)),false);
  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  const status=await fees('status');
  assert.deepEqual([status.phase,status.completed,status.sync_failed],[0,1n,true]);
  const [audit]=await fees('debug_log',0n,1);
  const balance=await cycles(fees);
  console.log('J19_V3',JSON.stringify({saved:cap.used,refused:rows.length,code:cap.last_sync_code.some,
    stagedCredit:Number(first.row.deposited),paused:pause.paused,receiverCycles:String(balance)}));
  return {f,rows,first,cap,status,audit,init:await fees('init_args'),routes:prior.routes,balance};
}
// Resolve generated TypeN aliases before comparing the actual method schemas.
function signatures({descriptor}) {
  const shape=x=>{
    if (Array.isArray(x)) return x.map(shape);
    if (!x || typeof x!=='object') return x;
    if (x.k==='ref') return shape(descriptor.types[x.name]);
    return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,shape(v)]));
  };
  return Object.fromEntries(descriptor.methods.map(m=>[m.name,shape(m)]));
}

async function history(fees,group=0) {
  const result=[];
  for(let page=0;page<=16;page++) {
    const after=result.at(-1)?.id??0n;
    const rows=group===0?await fees('logs',after,32):await fees('events',group,after,32);
    assert.ok(rows.length<=32);
    for(const row of rows) {
      assert.ok(row.id>(result.at(-1)?.id??0n));
      result.push(row);
    }
    if (rows.length<32) return result;
  }
  assert.fail('command history did not terminate');
}

// One predecessor deposit is funded. The remaining claims and conversion
// candidates must record empty balances, not decode, price or authority errors.
async function sweep(ctx,old,next,f,routes,first) {
  const before=await cycles(next);
  const completed=BigInt(routes.length*2);
  assert.equal(await next('route_cursor'),0);
  for (let i=0;i<routes.length*2;i++) {
    const s=await complete(i%2?old:next,ctx.pic,BigInt(i+2));
    assert.deepEqual([s.phase,s.cursor,await next('route_cursor')],[1,Math.min(i+1,255),i+1]);
    if (i===254 || i===255) {
      assert.deepEqual(await old('status'),await next('status'));
      console.log('J19_CURSOR',JSON.stringify({examined:i+1,legacy:s.cursor}));
    }
  }
  const after=await cycles(next);
  assert.equal(await next('advance'),false);
  const waiting=await old('status');
  assert.deepEqual([waiting.phase,waiting.completed,await next('route_cursor')],[2,1n+completed,0]);
  assert.equal(await f.bank.balance(ctx.canisterId),96n);
  assert.deepEqual((await next('balances',0,first.side)).some,[96n,0n,0n,2n]);
  const claims=await history(old,1);
  assert.equal(claims.length,Number(completed));
  for (const [i,r] of claims.entries()) {
    const paid=i===first.side;
    assert.deepEqual([r.id,r.kind,r.route,r.side,r.forced,r.stage,r.code,r.paid],
      [BigInt(i+2),1,Math.floor(i/2),i%2,true,6,paid?0:1,paid?96n:0n]);
  }
  assert.deepEqual(await history(next,1),claims);

  // The fixture uses the default delayed conversion schedule. The bank is
  // ICP and token is ICS. Every distinct, non-base token has a zero balance.
  assert.deepEqual([waiting.policy.automatic,waiting.policy.to_ics,waiting.policy.to_governance],[false,false,false]);
  await ctx.pic.advanceTime(Number(waiting.policy.delay+1n)*1000);
  // Complete timer callbacks awakened by the time jump before sampling cycles.
  await ctx.pic.tick(8);
  const eligible=routes.flatMap((r,i)=>{
    const side=1-bankSide(r,f.bank);
    const token=side===0?r.token0:r.token1;
    return r.fee_ppm===3000 && hex(token)!==hex(bytes(f.token.id))?[[i,side]]:[];
  });
  const startConversions=await cycles(old);
  for (const [i,[route,side]] of eligible.entries()) {
    const s=await complete(next,ctx.pic,completed+BigInt(i+2));
    assert.deepEqual([s.phase,await next('route_cursor')],[3,route*2+side+1]);
  }
  assert.equal(await old('advance'),false);
  assert.deepEqual([(await old('status')).phase,await next('route_cursor')],[0,0]);
  const end=await cycles(next);
  const conversions=await history(next,2);
  assert.equal(conversions.length,eligible.length);
  assert.deepEqual(await history(old,2),conversions);
  for (const [i,r] of conversions.entries()) {
    assert.deepEqual([r.id,r.kind,r.route,r.side,r.forced,r.stage,r.code,r.paid],
      [completed+BigInt(i+2),2,...eligible[i],true,6,1,0n]);
  }
  const rows=await history(old);
  assert.deepEqual(rows,[first.row,...claims,...conversions]);
  assert.deepEqual(await history(next),rows);
  assert.equal((await next('info')).earliest_log,1n);
  console.log('J19_WORK',JSON.stringify({claims:claims.length,emptyClaims:claims.length-1,paid:96,
    emptyConversions:conversions.length,claimReceiverBefore:String(before),claimReceiverAfter:String(after),
    claimReceiverDelta:String(before-after),conversionReceiverBefore:String(startConversions),conversionReceiverAfter:String(end),
    conversionReceiverDelta:String(startConversions-end)}));
  return rows;
}

async function retiredExit(ctx,old,next,f,prior) {
  const index=f.keys.length-1;
  const route=await next('route',index);
  const id=BigInt(prior.length+1);
  assert.equal(await f.bank.balance(ctx.canisterId),96n);
  const last=await deposit(ctx,old,f,index,2n,id,96n);
  // Remove both ends so an implementation which compacts keys cannot pass.
  const retired=[0,index];
  for (const k of retired) assert.equal(await f.govern('retire',f.keys[k].creation),true);
  const removed=await f.govern('pools',5,0n,32);
  assert.deepEqual(removed.map(r=>r.creation),retired.map(i=>f.keys[i].creation));
  const recovered=await sync(next,f,{retired});
  assert.equal(recovered.cap.remaining,0);
  assert.deepEqual(await old('route_capacity'),recovered.cap);
  assert.deepEqual(await old('routes'),recovered.routes);
  assert.deepEqual(await old('tokens'),recovered.tokens);
  assert.deepEqual((await next('route',0)).pool,bytes(f.id));
  const historical=await old('route',index);
  assert.deepEqual([historical.pool,historical.listed,historical.fee_ppm],[route.pool,false,route.fee_ppm]);
  const gov=bytes(f.gov);
  assert.equal(await old('request',3n,2,0,0,0n,2,0n,gov),false);
  assert.equal(await next('request',3n,3,index,last.side,0n,2,0n,gov),false);
  assert.equal(await old('request',3n,1,index,last.side,0n,2,0n,gov),true);
  await complete(next,ctx.pic,id+1n);
  const [paid]=await old('logs',id,1);
  assert.deepEqual([paid.id,paid.route,paid.side,paid.kind,paid.code,paid.paid],[id+1n,index,last.side,1,0,96n]);
  assert.equal(await next('request',3n,1,index,last.side,0n,2,0n,gov),false);
  assert.equal(await next('advance'),false);
  assert.deepEqual((await next('balances',index,last.side)).some,[192n,0n,0n,2n]);
  assert.equal(await f.bank.balance(ctx.canisterId),192n);
  assert.equal(await f.bank.balance(f.keys[index].id),0n);
  assert.equal(await f.bank.balance(f.id),0n);
  const rows=[...prior,last.row,paid];
  for(const fees of [old,next]) {
    assert.equal((await fees('info')).earliest_log,1n);
    assert.deepEqual(await history(fees),rows);
    assert.deepEqual(await history(fees,5),[rows[0],last.row]);
    assert.deepEqual(await history(fees,1),rows.filter(r=>r.kind===1));
    assert.deepEqual(await history(fees,6),rows.filter(r=>r.code!==0));
    assert.deepEqual(await fees('route',index),historical);
    assert.equal((await fees('status')).completed,BigInt(rows.length));
  }
  console.log('J19_EXIT',JSON.stringify({route:index,listed:recovered.cap.listed,
    used:recovered.cap.used,paid:Number(paid.paid),wallet:192,commands:rows.length}));
  return rows;
}
export async function verify(ctx) {
  const {f,rows,first,cap,status,audit,init,routes,balance}=ctx.state;
  const {baseline,current}=ctx;
  assert.notEqual(current.wasmSha256,V3);
  const old=receiver(ctx,baseline), next=receiver(ctx,current);
  const original=signatures(baseline), successor=signatures(current);
  for (const [name,method] of Object.entries(original)) assert.deepEqual(successor[name],method,name);
  assert.equal(successor.route_cursor.mode,'query');
  assert.deepEqual(successor.route_cursor.response.items,[{bits:16,k:'u'}]);
  assert.equal(await next('route_cursor'),0);
  const installed=await cycles(next);
  console.log('J19_KEEP',JSON.stringify({baseline:V3,candidate:current.wasmSha256,originalMethods:Object.keys(original).length,
    methods:Object.keys(successor).length,before:String(balance),after:String(installed),receiverDelta:String(balance-installed)}));

  for(const fees of [old,next]) {
    assert.equal((await fees('info')).paused,false);
    assert.deepEqual(await fees('init_args'),init);
    assert.deepEqual(await fees('status'),status);
    assert.deepEqual({...await fees('route_capacity')},{...cap,limit:128,remaining:96});
    assert.deepEqual(await fees('routes'),routes);
    assert.deepEqual(await fees('tokens'),[]);
    assert.deepEqual(await fees('logs',0n,32),[first.row]);
    const journal=await fees('debug_log',0n,2);
    assert.deepEqual(journal[0],audit);
    assert.deepEqual([journal[1].event,journal[1].seq],[1,audit.seq+1n]);
    assert.deepEqual((await fees('balances',0,first.side)).some,[0n,0n,98n,2n]);
  }
  assert.equal(await next('request',2n,2,0,first.side,0n,2,0n,bytes(f.gov)),false);
  assert.deepEqual((await listing(f)).rows,rows);

  // The old generated client can retry the identical rejected snapshot on V4.
  const recovered=await sync(old,f);
  assert.deepEqual(recovered.routes.slice(0,32),routes);
  assert.deepEqual(await next('routes'),recovered.routes);
  assert.deepEqual(await next('tokens'),recovered.tokens);
  assert.deepEqual(await next('route_capacity'),recovered.cap);
  let snapshot=recovered;
  for (const count of [64,65,96,97,127,128]) {
    await f.grow(count);
    const client=count%2?old:next, check=count%2?next:old;
    const updated=await sync(client,f,{run:count===128});
    assert.deepEqual(updated.routes.slice(0,snapshot.routes.length),snapshot.routes);
    assert.deepEqual(await check('routes'),updated.routes);
    assert.deepEqual(await check('tokens'),updated.tokens);
    assert.deepEqual(await check('route_capacity'),updated.cap);
    snapshot=updated;
  }
  assert.deepEqual([snapshot.routes.length,snapshot.tokens.length],[128,128]);
  for (const [index,row] of snapshot.routes.entries()) {
    assert.deepEqual(await old('route',index),row);
    assert.deepEqual(await next('route',index),row);
  }
  assert.equal(snapshot.routes.at(-1).fee_ppm,500);
  const revenue=(await f.govern('revenue')).some;
  assert.deepEqual([revenue.earned,revenue.free,revenue.refundable,await f.bank.balance(f.registry)],[384n,13n,0n,397n]);
  const prior=await sweep(ctx,old,next,f,snapshot.routes,first);
  assert.equal(prior.length,383);
  const all=await retiredExit(ctx,old,next,f,prior);
  assert.equal(all.length,385);
  assert.equal((await f.govern('revenue')).some.earned,384n);
  console.log('J19_LARGE',JSON.stringify({routes:128,tokens:128,claims:256,conversions:126,commands:all.length,
    retired:[0,127],wallet:Number(await f.bank.balance(ctx.canisterId)),receiverCycles:String(await cycles(next))}));
  return 'V3 KEEP recovered the 33rd identity. Both clients read 128 keys, 128 tokens and 385 commands. The full claim cursor reached 256 and route 127 paid from its original pool after retirement.';
}

export {market,sync,deposit,sweep,retiredExit};
