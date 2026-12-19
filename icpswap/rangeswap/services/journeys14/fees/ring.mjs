// Real local fees-v3 commands. The old ring wraps before KEEP. A transfer
// has committed on the ledger but has no matching receipt in the ring yet.
import assert from 'node:assert/strict';
import {activeMarket} from '../../fees-v4/test/registry.mjs';
export {args} from '../../../test/chunked.mjs';

const V3 = '41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7';
const POOL = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const REGISTRY = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const bytes = p=>p.toUint8Array();
const receiver = (ctx,image)=>(...args)=>ctx.call(image,...args);
const logLength = async t=>(await t.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;

// Different amounts and recipients make an off-by-one in a migrated slot
// observable. Every 17th command is dust and must leave the ledger untouched.
function schedule(token,side,gov,other,firstBlock) {
  let block=firstBlock, gross=0n, governance=0n, external=0n;
  const commands=[];
  for(let id=1n;id<=653n;id++) {
    const dust=id%17n===0n, toGov=id%7n!==0n;
    const amount=dust ? 1n : 8n+id%13n;
    const paid=dust ? 0n : amount-token.fee;
    const recipient=bytes(toGov ? gov : other);
    const receipt={id,nonce:1000n+id,kind:4,route:0,side,amount,recipient,stage:6,
      code:dust?6:0,wallet_ok:!dust,wallet_block:dust?0n:block++,paid,sent_amount:paid};
    if(!dust) gross+=amount;
    if(toGov) governance+=paid;
    else external+=paid;
    commands.push({receipt,block,gross,governance,external,toGov});
  }
  return commands;
}

async function balances(f,n) {
  const {token,gov,other,self,commands}=f;
  const {gross,governance,external,block}=commands[n-1];
  assert.deepEqual([await token.balance(self),await token.balance(gov),
    await token.balance(other),await logLength(token)],
    [commands.at(-1).gross-gross,governance,external,block]);
  assert.equal(gross,governance+external+(block-f.firstBlock)*token.fee);
}

async function command(fees,entry) {
  const r=entry.receipt;
  assert.equal(await fees('request',r.nonce,r.kind,r.route,r.side,r.amount,0,0n,r.recipient),true);
  assert.equal(await fees('advance'),true);
}

async function history(fees,group=0) {
  const rows=[];
  for(let i=0;i<=16;i++) {
    const after=rows.at(-1)?.id??0n;
    const page=group ? await fees('events',group,after,32) : await fees('logs',after,32);
    assert.ok(page.length<=32);
    for (const row of page) {
      assert.ok(row.id>(rows.at(-1)?.id??0n));
      rows.push(row);
    }
    if(page.length<32) return rows;
  }
  assert.fail('More than 512 retained commands');
}

async function check(fees,f,first,last) {
  assert.equal((await fees('info')).earliest_log,BigInt(first));
  assert.equal((await fees('status')).completed,BigInt(last));
  const rows=await history(fees);
  const expected=f.commands.slice(first-1,last);
  assert.equal(rows.length,expected.length);
  for(const [i,row] of rows.entries()) {
    const r=expected[i].receipt;
    const observed=Object.fromEntries(Object.keys(r).map(k=>[k,row[k]]));
    assert.deepEqual(observed,r);
    assert.equal(row.side===0 ? row.fee0 : row.fee1,f.token.fee);
    assert.equal(row.sent_at>0n,r.wallet_ok);
    assert.ok(row.completed>=row.started && row.started>0n);
    assert.deepEqual(row.actor,bytes(f.other));
  }
  assert.deepEqual(await fees('logs',BigInt(first-2),1),[rows[0]]);
  assert.deepEqual(await fees('logs',BigInt(last),32),[]);
  assert.deepEqual(await fees('events',4,0n,255),rows.slice(0,32));
  assert.deepEqual(await history(fees,3),rows.filter((r,i)=>expected[i].toGov && r.wallet_ok));
  assert.deepEqual(await history(fees,6),rows.filter(r=>!r.wallet_ok));
  return rows;
}

export async function seed(ctx) {
  const {baseline,canisterId:self,sender:other}=ctx;
  assert.equal(baseline.wasmSha256,V3);
  const fees=receiver(ctx,baseline);
  const {bank,token,gov,registry,registryHash,found,wire}=await activeMarket(ctx);
  assert.deepEqual([registryHash,Buffer.from(found.hash).toString('hex'),bank.hash,token.hash],
    [REGISTRY,POOL,LEDGER,LEDGER]);
  assert.equal(wire.configure,undefined);
  assert.equal(await fees('configure',bytes(bank.id),bytes(token.id),bytes(gov)),true);
  assert.equal(await fees('bind_registry',bytes(registry)),true);
  assert.equal(await fees('start',false),true);
  assert.equal(await fees('advance'),true);
  const synced=await fees('status');
  assert.equal(synced.phase,1);
  assert.equal(await fees('recover_worker',synced.generation,1,0n,true),true);
  const routes=await fees('routes');
  assert.equal(routes.length,1);
  assert.deepEqual([routes[0].pool,routes[0].listed,routes[0].active],[found.id,true,true]);
  const side=token.id.toText()<bank.id.toText() ? 0 : 1;
  assert.deepEqual(side===0 ? routes[0].token0 : routes[0].token1,bytes(token.id));
  assert.equal((await fees('info')).earliest_log,0n);
  const firstBlock=await logLength(token);
  const commands=schedule(token,side,gov,other,firstBlock);
  const f={self,other,gov,token,commands,firstBlock};
  await token.mint(self,commands.at(-1).gross);
  for (const entry of commands.slice(0,140)) await command(fees,entry);
  await balances(f,140);
  const rows=await check(fees,f,13,140);

  await token.admin.set_fault(2);
  await command(fees,commands[140]);
  await balances(f,141);
  const status=await fees('status'), pending=commands[140].receipt;
  assert.deepEqual([status.completed,status.active.id,status.active.stage,status.active.wallet_ok,
    status.active.sent_amount,status.request],[140n,141n,2,false,pending.paid,pending.nonce]);
  assert.deepEqual(await history(fees),rows);
  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  const [prior]=await fees('debug_log',0n,1);
  assert.deepEqual([prior.event,prior.stage,prior.kind],[13,2,4]);
  console.log('J19_RING_BASELINE',JSON.stringify({first:13,last:140,retained:rows.length,
    pending:141,paid:String(pending.paid),block:String(pending.wallet_block)}));
  return {f,rows,routes,status,prior,init:await fees('init_args')};
}

function cursorTypes({descriptor},extended) {
  const status=descriptor.methods.find(m=>m.name==='status');
  const state=descriptor.types[status.response.items[0].name];
  assert.deepEqual(state.fields.find(f=>f.name==='cursor').value,{bits:8,k:'u'});
  const cursor=descriptor.methods.find(m=>m.name==='route_cursor');
  if(extended) {
    assert.equal(cursor.mode,'query');
    assert.deepEqual(cursor.response.items,[{bits:16,k:'u'}]);
  } else assert.equal(cursor,undefined);
}

export async function verify(ctx) {
  const {f,rows,routes,status,prior,init}=ctx.state;
  const old=receiver(ctx,ctx.baseline), next=receiver(ctx,ctx.current);
  assert.notEqual(ctx.current.wasmSha256,V3);
  cursorTypes(ctx.baseline,false);
  cursorTypes(ctx.current,true);
  assert.equal(await next('route_cursor'),status.cursor);
  for(const fees of [old,next]) {
    assert.equal((await fees('info')).paused,false);
    assert.deepEqual(await fees('status'),status);
    assert.deepEqual(await fees('init_args'),init);
    assert.deepEqual(await fees('routes'),routes);
    assert.deepEqual(await check(fees,f,13,140),rows);
    const audit=await fees('debug_log',0n,2);
    assert.deepEqual(audit[0],prior);
    assert.deepEqual([audit[1].event,audit[1].seq],[1,prior.seq+1n]);
  }
  // Neither a wrong command nor the adjacent real transfer can settle #141.
  const receipt=f.commands[140].receipt, block=receipt.wallet_block;
  assert.equal(await next('confirm_transfer',140n,block),false);
  assert.equal(await next('confirm_transfer',141n,block-1n),false);
  assert.deepEqual((await old('status')).active,status.active);
  assert.deepEqual(await history(old),rows);
  await balances(f,141);
  assert.equal(await old('confirm_transfer',141n,block),true);
  assert.equal(await next('confirm_transfer',141n,block),false);
  assert.equal(await next('advance'),false);
  const replay=()=>old('request',receipt.nonce,4,0,receipt.side,receipt.amount,0,0n,receipt.recipient);
  assert.equal(await replay(),false);
  const [paid]=await next('logs',140n,1);
  assert.deepEqual([paid.paid,paid.wallet_block,paid.sent_at,paid.wallet_ok],
    [receipt.paid,block,status.active.sent_at,true]);
  await balances(f,141);
  const saved=[...rows,paid];
  let count=141;
  // The missing pre-upgrade prefix stays absent until the wider ring
  // fills. #141 remains the oldest receipt at #652, then ages out at #653.
  for(const [first,last] of [[13,141],[13,524],[14,525],[141,652],[142,653]]) {
    for (const entry of f.commands.slice(count,last)) await command(next,entry);
    count=last;
    const kept=await check(next,f,first,last);
    assert.deepEqual(kept.slice(0,Math.max(0,142-first)),saved.slice(first-13));
    assert.deepEqual(await history(old),kept);
    assert.equal((await old('info')).earliest_log,BigInt(first));
    await balances(f,last);
    console.log('J19_RING_KEEP',JSON.stringify({first,last,retained:kept.length,
      block:String(block),includes141:kept.some(row=>row.id===141n)}));
  }
  // Eviction removes the visible receipt. It cannot reset the sender nonce.
  assert.equal(await replay(),false);
  assert.equal(await old('confirm_transfer',141n,block),false);
  assert.equal(await next('advance'),false);
  const final=await old('status');
  assert.deepEqual([final.completed,final.request,final.active.id],[653n,1653n,0n]);
  await balances(f,653);
  const totals=f.commands.at(-1);
  console.log('J19_RING_SETTLED',JSON.stringify({ledgerTransfers:Number(totals.block-f.firstBlock),
    gross:String(totals.gross),governance:String(totals.governance),other:String(totals.external)}));
  return 'KEEP preserved IDs 13–140. Proof for command 141 settled once. Both clients read 512 retained commands up to IDs 142–653.';
}
