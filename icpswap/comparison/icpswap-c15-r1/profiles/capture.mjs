// Appended to the reviewed test/compare.mjs adapter before its seed() export.
// Each stopped profile is persisted in full at /summary?top=64, including
// instruction counters for every observed execution. No detailed trace export.
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const save=(name,obj)=>writeFile(join(process.env.PAIR_DIR,name),
  JSON.stringify(obj,(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n',{flag:'wx',mode:0o600});

async function capture(ctx, f, wallet, left, prefix) {
  const {pic}=ctx;
  const port=Number(process.env.POCKET_IC_MEMORY_ACCESS_VIEWER_PORT);
  assert.ok(Number.isInteger(port)&&port>1024&&port<65536);
  const api='http://127.0.0.1:'+port+'/api'+pic.client.instancePath+'/canisters/'+f.pool.toText();
  const request = async (path, body) => {
    const res = await fetch(api+path,{redirect:'error',...(body?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    }:{})});
    assert.ok(res.ok,'local profiler '+path+' HTTP '+res.status);
    return res.json();
  };
  assert.equal((await request('/profile',{max_executions:64})).tracing,true);
  let fill;
  try {
    fill=await trade(ctx,f,wallet,left);
    await pic.advanceTime(5000);
    await pic.tick(16);
  } finally { await request('/stop',{}); }
  const summary=await request('/summary?top=64');
  const file=prefix+'-'+f.label+'.json';
  await save(file,summary);
  assert.equal(summary.tracing,false);
  assert.equal(summary.canister_id,f.pool.toText());
  assert.equal(summary.truncated,false);
  assert.equal(summary.dropped_instructions_incomplete,false);
  assert.equal(BigInt(summary.dropped_executions)+BigInt(summary.dropped_instructions),0n);
  assert.equal(summary.instructions.detail_complete,true);
  assert.equal(summary.executions,summary.instructions.available_executions);
  const exec=summary.most_expensive_executions;
  assert.equal(Number(summary.executions),exec.length);
  assert.ok(exec.length>0&&exec.length<64);
  assert.equal(new Set(exec.map(e=>e.sequence_number)).size,exec.length);
  const queryType='non replicated query',inspectType='inspect message';
  const split=accept=>{
    const rows=exec.filter(e=>accept(e.api_type));
    return {count:rows.length,instructions:rows.reduce((n,e)=>n+BigInt(e.instructions),0n)};
  };
  const replicated=split(t=>t!==queryType&&t!==inspectType);
  const query=split(t=>t===queryType);
  const inspect=split(t=>t===inspectType);
  const logical=Object.values(summary.logical_executions);
  assert.equal(logical.filter(x=>x.identity.startsWith('non_replicated:')).length,inspect.count+query.count);
  assert.equal(replicated.instructions+query.instructions+inspect.instructions,BigInt(summary.instructions.total));
  assert.equal(exec.filter(e=>e.function==='canister_query quote').length,1);
  assert.equal(exec.filter(e=>e.function==='canister_update '+(f.isOld?(wallet?'depositFromAndSwap':'swap'):'submit')).length,1);
  const result={file,gross:fill.gross,replicated,query,inspect};
  // Stopping does not reset a capture. Clear only this exported trace, with all guards.
  await request('/clear',{expected_server_generation:summary.server_generation,
    trace_generation:String(summary.trace_generation),last_sequence_number:String(summary.last_sequence_number)});
  console.log('PROFILE',file,replicated.instructions.toString(),query.instructions.toString(),inspect.instructions.toString());
  return result;
}

export async function seed(ctx) {
  const wasm=await readFile(process.env.ICPSWAP_POOL_WASM);
  const A=hash(wasm),B=ctx.baseline.wasmSha256;
  assert.equal(A,reviewedHashes[0]);
  assert.equal(B,'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  const old=await prepare(ctx,true,wasm);
  const app=await prepare(ctx,false);
  await ctx.pic.advanceTime(5000);
  await ctx.pic.tick(16);
  let before=await inspect(old);
  assert.deepEqual(before,await inspect(app));
  const cases=[];
  for(const [wallet,left] of [[false,true],[false,false],[true,true],[true,false]]) {
    const route=wallet?'wallet':'direct',direction=left?'0to1':'1to0',prefix=route+'-'+direction;
    const pair={route,direction,before};
    for(const f of left?[old,app]:[app,old]) pair[f.label]=await capture(ctx,f,wallet,left,prefix);
    assert.equal(pair.icpswap.gross,pair.rangeswap.gross);
    const after=await inspect(old);
    assert.deepEqual(after,await inspect(app));
    const input=Number(!left);
    for(const side of [0,1]) {
      const field=side?'balance1':'balance0';
      const delta=side===input?-100n:pair.icpswap.gross;
      assert.equal(after.credit[field]-before.credit[field],wallet?0n:delta);
      assert.equal(after.values[3*side]-before.values[3*side],wallet?delta-2n:0n);
      assert.equal(after.values[3*side+1]-before.values[3*side+1],wallet?-delta:0n);
      assert.equal(after.values[3*side+2]-before.values[3*side+2],wallet&&side===input?-102n:0n);
    }
    pair.after=after;
    cases.push(pair);
    before=after;
  }
  await save('outcomes.json',{A,B,cases});
}
