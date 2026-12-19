// Compare fresh, registered pools using the same real LP payments and trades.
import {Assert} from 'node:assert';
import {writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {cpus,availableParallelism} from 'node:os';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {bytes,digest} from '../../registry/test/wallet.mjs';
import {setup,claimRound} from '../fixture.mjs';
import {createClaimReader} from '../client.mjs';
export {args} from '../fixture.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const {PROFILE_DIR:folder,PROFILE_IMAGE:image,PROFILE_MODE:mode}=process.env;
const current=image==='c15', tracing=mode==='trace', rounds=20;
assert.ok(isAbsolute(folder) && ['c14','c15'].includes(image) && ['trace','ordinary'].includes(mode));
const save=(name,data)=>writeFile(join(folder,name),data,{flag:'wx',mode:0o600});
const now=()=>performance.now();

async function trace(m) {
  const port=Number(process.env.POCKET_IC_MEMORY_ACCESS_VIEWER_PORT);
  assert.ok(Number.isInteger(port) && port>0 && port<65536);
  const api='http://127.0.0.1:'+port+'/api'+m.pic.client.instancePath+'/canisters/'+m.id.toText();
  const viewer=async (path,body)=>{
    const res=await fetch(api+path,{redirect:'error',...(body ? {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})});
    assert.ok(res.ok,path+' HTTP '+res.status);
    return res.json();
  };
  assert.equal((await viewer('/profile',{max_executions:8})).tracing,true);
  return async()=>{
    await viewer('/stop',{});
    const summary=await viewer('/summary?top=8');
    await save('summary.json',JSON.stringify(summary));
    console.log('TRACE',summary.executions,summary.recorded_bytes,summary.truncated);
    const raw=await m.pic.client.post('/read/get_memory_access_trace',{
      canister_id: Buffer.from(bytes(m.id)).toString('base64'),
    });
    await save('trace.json.gz',gzipSync(JSON.stringify(raw)));
  };
}

function request(m,wire) {
  const sizes=[];
  const query=async(name,...args)=>{
    const method=wire[name];
    assert.equal(method.mode,'query');
    const arg=method.encodeRequest(args);
    const raw=await m.pic.queryCall({canisterId:m.id,sender:Principal.anonymous(),
      method:method.methodName,arg});
    sizes.push([name,arg.byteLength,raw.byteLength]);
    return method.decodeResponse(raw);
  };
  const reader=current && createClaimReader({pool:bytes(m.id),creation:m.creation,
    ledger0:bytes(m.tokens[0].id),ledger1:bytes(m.tokens[1].id),wire,query});
  async function snapshot(){
    if (current) return reader.state();
    const {inventory0,inventory1,ledger0,ledger1}=await query('metadata');
    const {protocol0,protocol1,creation,receiver}=await query('pool_terms');
    return {inventory0,inventory1,protocol0,protocol1,creation,receiver,ledger0,ledger1};
  }
  async function log(limit) {
    const entries=[];
    let cursor=null,last;
    do {
      last=await reader.page({limit,cursor});
      entries.push(...last.entries);
      cursor=last.next;
    } while (cursor);
    return {entries,totals:last.totals,complete:last.complete};
  }
  return {sizes,snapshot,log};
}

function verify(m,view,state,limit){
  if (!limit) {
    const {inventory0,inventory1,ledger0,ledger1}=state.meta;
    const {protocol0,protocol1,creation,receiver}=state.terms;
    const {pool,high,unindexed_records,prior_last_ns,coverage,last_collection_ns,...common}=view;
    assert.deepEqual(common,{inventory0,inventory1,ledger0,ledger1,creation,receiver,protocol0,protocol1});
    if (current) assert.deepEqual([pool,high,unindexed_records,prior_last_ns,coverage,last_collection_ns],
      [bytes(m.id),m.rounds.length,0n,0n,'indexed',m.rounds.at(-1)?.committed_at_ns??0n]);
    return;
  }
  const entries=m.rounds.map(({amount0,amount1,committed_at_ns},i)=>
    ({sequence:i+1,amount0,amount1,timestamp_ns:committed_at_ns}));
  assert.deepEqual(view,{entries,totals:[state.receiver.available0,state.receiver.available1],complete:true});
}

async function wave(m,wire,state,limit,width){
  const start=now();
  const completed=await Promise.all(Array.from({length:width},async()=>{
    const r=request(m,wire);
    const t=now();
    const view=limit ? await r.log(limit) : await r.snapshot();
    return {elapsed:now()-t,view,sizes:r.sizes};
  }));
  const wall=now()-start;
  for (const {view,sizes} of completed) {
    verify(m,view,state,limit);
    assert.deepEqual(sizes,completed[0].sizes);
  }
  return {limit,width,wall,ms:completed.map(c=>c.elapsed),sizes:completed[0].sizes};
}

async function readWindows(m,wire,state){
  const before=await m.pic.getCyclesBalance(m.id);
  const rows=[];
  const limits=current ? [0,1,16] : [0];
  for (const width of [1,4]) {
    for (const limit of limits) await wave(m,wire,state,limit,width);
    for (let i=0;i<(width===1 ? 20 : 5);i++) {
      for (const limit of (i%2 ? [...limits].reverse() : limits))
        rows.push(await wave(m,wire,state,limit,width));
    }
  }
  assert.equal(await m.pic.getCyclesBalance(m.id),before);
  return {depth:m.rounds.length,rows};
}

export async function seed(ctx) {
  const source=await loadPool();
  const m=await setup(ctx,{source});
  const {pic,id}=m, {wire}=source;
  assert.equal(!!wire.claim_log,current);
  const report={image,mode,wasm:digest(source.wasm),registry:ctx.baseline.wasmSha256,
    pool:id.toText(),host:{cpu:cpus()[0]?.model,cpus:availableParallelism(),node:process.version},
    events:[],calls:[],reads:[]};
  const as=m.as;
  let measuring='empty', accrued;
  m.as=(owner,binding=wire)=>{
    const invoke=as(owner,binding);
    return async(name,...args)=>{
      if (name!=='collect_protocol') return invoke(name,...args);
      assert.equal(owner.toText(),m.trigger.toText());
      // Settle periodic storage debits after the seven-day fixture jumps.
      const prior=await pic.getCyclesBalance(id);
      if (measuring!=='empty') await pic.tick(40);
      const drain=prior-await pic.getCyclesBalance(id);
      const capture=tracing && measuring==='accepted' && m.rounds.length===rounds-1;
      const stop=capture && await trace(m);
      if (capture) report.reads.push(await wave(m,wire,accrued,0,1));
      const before=await pic.getCyclesBalance(id);
      const start=now();
      const result=await invoke(name,...args);
      const ms=now()-start;
      const after=await pic.getCyclesBalance(id);
      assert.ok(Number.isSafeInteger(before) && Number.isSafeInteger(after) && before>after);
      assert.equal(result,measuring==='accepted');
      report.calls.push({kind:measuring,ms,drain,before,after,cycles:before-after});
      if (capture) {
        if (current) {
          const r=request(m,wire);
          const view=await r.log(16);
          assert.equal(view.entries.length,rounds);
          assert.equal(view.complete,true);
          assert.deepEqual(view.totals,[accrued.receiver.available0+accrued.terms.protocol0,
            accrued.receiver.available1+accrued.terms.protocol1]);
          report.pageSizes=r.sizes;
        }
        await stop();
      }
      return result;
    };
  };
  for (let i=0;i<rounds;i++) {
    const row=await claimRound(m,{observe:async(stage,market,state)=>{
      if (stage==='accrued') {
        accrued=state;
        measuring=i ? 'early' : 'accepted';
        if (!tracing && (i===1 || i===rounds-1))
          report.reads.push(await readWindows(m,wire,state));
      } else if (stage==='tooEarly') measuring='accepted';
      else if (stage==='collected') measuring='empty';
    }});
    const {index,amount0,amount1,committed_at_ns,after}=row;
    report.events.push({index,amount0,amount1,committed_at_ns,available:[after.receiver.available0,
      after.receiver.available1],inventory:[after.meta.inventory0,after.meta.inventory1],
      balances:after.ledgers});
    if (i===0 || (i+1)%5===0) console.log(image,mode,'verified rounds',i+1);
  }
  assert.equal(report.calls.length,rounds*3-1);
  await save('observations.json',JSON.stringify(report,(_,x)=>typeof x==='bigint'?String(x):x));
}
