// Receiver-only costs. Populate C14 via paid V5 registry activations before each sample set.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {createMarket} from '../test/capacity-keep.mjs';
import {bytes,digest} from '../../registry/test/wallet.mjs';
export {args} from '../../../test/chunked.mjs';

async function memory({pic,sender,canisterId,baseline}) {
  const metrics=IDL.Record({wasm_memory_size:IDL.Nat,stable_memory_size:IDL.Nat});
  const response=IDL.Record({memory_metrics:metrics,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))});
  const reply=await pic.updateCall({canisterId:Principal.managementCanister(),sender,
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
  const [{memory_metrics:m,module_hash:[hash]}]=IDL.decode([response],reply);
  assert.equal(Buffer.from(hash).toString('hex'),baseline.wasmSha256);
  return {heap:Number(m.wasm_memory_size),stable:Number(m.stable_memory_size)};
}

async function capture({pic,viewer,canisterId,output,baseline},task,call) {
  const api='http://127.0.0.1:'+viewer+'/api'+pic.client.instancePath+'/canisters/'+canisterId.toText();
  async function request(route,body) {
    const reply=await fetch(api+route,{redirect:'error',...(body&&{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    assert.ok(reply.ok,route+' failed: '+reply.status);
    return reply.json();
  }
  assert.equal((await request('/profile',{max_executions:16})).tracing,true);
  let debit;
  try {debit=await call();} finally {await request('/stop',{});}
  const summary=await request('/summary?top=16');
  const save=(ext,value)=>writeFile(output+'/'+task+ext,value,{flag:'wx',mode:0o600});
  await save('.json',JSON.stringify(summary));
  assert.equal(summary.tracing,false);
  assert.equal(summary.canister_id,canisterId.toText());
  assert.equal(summary.instructions.detail_complete,true);
  assert.equal(summary.pages.detail_complete,true);
  assert.equal(summary.truncated,false);
  const raw=await pic.client.post('/read/get_memory_access_trace',{
    canister_id:Buffer.from(bytes(canisterId)).toString('base64')});
  await save('.json.gz',gzipSync(JSON.stringify(raw)));
  assert.equal(raw.truncated||raw.dropped_instructions_incomplete,false);
  assert.equal(BigInt(raw.dropped_executions)+BigInt(raw.dropped_instructions),0n);
  assert.equal(Number(summary.executions),raw.executions.length);
  assert.ok(raw.executions.length>0&&raw.executions.length<16);
  let total=0n;
  for(const e of raw.executions) {
    assert.equal(e.module_hash,baseline.wasmSha256);
    assert.ok(e.attempt.instructions_available&&e.instruction_profile);
    assert.ok(!e.detail_truncated&&!e.instruction_profile.truncated);
    assert.notEqual(e.api_type,'non replicated query');
    total+=BigInt(e.instructions);
  }
  assert.equal(total,BigInt(summary.instructions.total));
  assert.equal(summary.runtime_cost_totals_incomplete,false);
  const charge=summary.runtime_cost_totals.filter(x=>x.unit==='cycles')
    .reduce((n,x)=>n+(x.kind==='refund'?-1n:1n)*BigInt(x.amount),0n);
  assert.equal(charge,BigInt(debit));
  const names=raw.executions.filter(e=>e.api_type==='update').map(e=>e.function);
  assert.deepEqual(names,['canister_update '+(task==='payment32'?'transfer_all':'start'),'canister_update advance']);
  // Stopping a trace only pauses it. Clear this local export before measuring the next task.
  await request('/clear',{expected_server_generation:raw.server_generation,
    trace_generation:String(raw.trace_generation),last_sequence_number:String(raw.executions.at(-1).sequence_number)});
  console.log('TRACE',task,total,summary.executions,summary.pages.distinct_written);
}

export async function benchmark(ctx) {
  const {pic,sender,canisterId,baseline,fees,viewer}=ctx;
  const {create,govern,bank,gov,registry,registryWire,registryHash,found}=await createMarket(ctx);
  const controllers=[sender,...[2,3,4].map(n=>Principal.selfAuthenticating(Uint8Array.of(n)))];
  await pic.updateCanisterSettings({canisterId,sender,controllers});
  const cycles=async()=>{
    const result=Number(await pic.getCyclesBalance(canisterId));
    assert.ok(Number.isSafeInteger(result)&&result>0);
    return result;
  };
  assert.equal(await cycles(),await cycles());
  const samples=[],snapshots=[];
  const {wire}=baseline;
  const payloads={start:wire.start.encodeRequest([false]).length,advance:wire.advance.encodeRequest([]).length};
  const started=wire.start;
  const measure=async(task,pools,width,submit)=>{
    async function one() {
      const before=await cycles();
      const t=performance.now();
      const n=await submit();
      assert.equal(n,1);
      const accepted=performance.now();
      assert.equal(await fees('advance'),true);
      const done=performance.now();
      const after=await cycles();
      assert.ok(before>after);
      samples.push({task,pools,width,before,after,cycles:before-after,
        startMs:accepted-t,elapsedMs:done-t,refused:width-n});
      return before-after;
    }
    if(viewer&&task!=='expanded')await capture(ctx,task+pools,one);
    else await one();
  };
  async function scan(pools) {
    const rows=await govern('pools',3,0n,32);
    assert.equal(rows.length,pools);
    assert.deepEqual(await govern('pools',3,rows.at(-1).creation,1),[]);
    const listingHash=digest(registryWire.pools.encodeResponse(rows));
    const before=await memory(ctx);
    const tasks=viewer?['expanded','sync']:['expanded',...Array(10).fill('sync'),...Array(5).fill('burst')];
    for(const task of tasks) {
      const width=task==='burst'?controllers.length:1;
      await measure(task,pools,width,async()=>{
        if(width===1)return Number(await fees('start',false));
        const pending=[];
        for(const actor of controllers)pending.push(await pic.client.submitCall({canisterId,sender:actor,
          method:started.methodName,payload:started.encodeRequest([false])}));
        let accepted=0;
        for(const ticket of pending) {
          const result=await pic.client.awaitCall(ticket);
          accepted+=Number(started.decodeResponse(new Uint8Array(result.body)));
        }
        return accepted;
      });
      const status=await fees('status');
      const cap=await fees('route_capacity');
      const routes=await fees('routes');
      assert.deepEqual([status.policy.automatic,status.phase,status.active.id,cap.limit,cap.used,cap.listed,
        cap.remaining,cap.ready,cap.failed,cap.last_sync_code.some],[false,1,0n,128,pools,pools,128-pools,true,false,0]);
      assert.deepEqual(routes.map(r=>[r.pool,r.token0,r.token1,r.fee_ppm,r.listed,r.active]),
        rows.map(r=>[r.id,r.ledger0,r.ledger1,r.tier,true,true]));
      assert.equal((await fees('tokens')).length,pools+1);
      assert.equal(await fees('recover_worker',status.generation,1,0n,true),true);
      const idle=await fees('status');
      assert.deepEqual([idle.active.id,idle.lease,idle.phase],[0n,0n,0]);
    }
    snapshots.push({pools,listingHash,before,after:await memory(ctx)});
    console.log('SYNC',pools,samples.filter(m=>m.pools===pools).map(m=>m.cycles));
  }
  await scan(1);
  for(let n=1;n<32;n++)await create();
  await scan(32);

  assert.equal((await govern('revenue')).some.earned,96n);
  assert.equal(await bank.balance(canisterId),0n);
  const initial=await bank.balance(gov);
  assert.equal(await govern('transfer_surplus',1n,bytes(canisterId),12n,2n),0);
  assert.equal(await bank.balance(canisterId),10n);
  const route=await fees('route',0);
  const side=Buffer.from(route.token0).equals(Buffer.from(bytes(bank.id)))?0:1;
  assert.deepEqual(route['token'+side],bytes(bank.id));
  const args=[1n,0,side,bytes(gov)];
  payloads.transfer_all=wire.transfer_all.encodeRequest(args).length;
  await measure('payment',32,1,async()=>Number(await fees('transfer_all',...args)));
  const [tx]=await fees('logs',0n,1);
  assert.deepEqual([tx.kind,tx.code,tx.amount,tx.paid,tx.wallet_ok],[4,0,10n,8n,true]);
  assert.equal(await bank.balance(canisterId),0n);
  assert.equal(await bank.balance(gov),initial+8n);
  assert.equal(await fees('transfer_all',...args),false);
  assert.equal(await bank.balance(gov),initial+8n);
  const end=await fees('status');
  assert.deepEqual([end.active.id,end.lease,end.phase,end.completed],[0n,0n,0,1n]);
  return {registryHash,registry:registry.toText(),poolHash:Buffer.from(found.hash).toString('hex'),
    ledgerHash:bank.hash,samples,snapshots,finalMemory:await memory(ctx),payloads,
    payment:{paid:Number(tx.paid),gross:Number(tx.amount),block:String(tx.wallet_block),replay:false}};
}
