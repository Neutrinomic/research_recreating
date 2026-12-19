// Read-only governance windows on the pinned local V6 registry. The original
// wallet fixture and growth actions are outside the measurement windows.
import {Assert} from 'node:assert';
import {writeFile} from 'node:fs/promises';
import {join, isAbsolute} from 'node:path';
import {platform, arch, availableParallelism, cpus} from 'node:os';
import {gzipSync} from 'node:zlib';
import {bytes, seed as wallet} from '../../registry/test/wallet.mjs';
import {reviewLog} from '../review/reader.mjs';
export {args} from '../../registry/test/wallet.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const count = 16;
// Keep fixture checks off both measured request shapes. With a matching
// earlier limit of 8 the profiler saw only the 16 single-entry executions.
const referenceLimit = 4;
const depths = [16,32,144,160];
const dir = process.env.PROFILE_DIR;
const capture = Number(process.env.PROFILE_DEPTH);
assert.ok(isAbsolute(dir) && [0,...depths].includes(capture));
const save = (name, data) => writeFile(join(dir,name),data,{flag:'wx',mode:0o600});
const now = () => performance.now();

async function wave(f, limit, width) {
  const started = now();
  const results = await Promise.all(Array.from({length:width},async()=>{
    const pages = [];
    const call = async (method,...args) => {
      assert.equal(method,'manager_log');
      const arg = f.wire.encodeRequest(args);
      const raw = await f.pic.queryCall({canisterId:f.id,sender:f.gov,method,arg});
      pages.push([arg.byteLength,raw.byteLength]);
      return f.wire.decodeResponse(raw);
    };
    const t = now();
    const view = await reviewLog({...f.scope,call,count,limit});
    return {duration:now()-t,view,pages};
  }));
  const wall = now()-started;
  // No timed validation outside reviewLog itself. A wrong or partial view
  // aborts the run instead of reducing the denominator of the result.
  for (const {view,pages} of results) {
    assert.equal(view.status,'ready',view.message);
    assert.deepEqual(view,f.reference);
    assert.equal(pages.length,count/limit);
    assert.deepEqual(pages,results[0].pages);
  }
  return {limit,width,wall,ms:results.map(r=>r.duration),pages:results[0].pages};
}

async function ordinary(f, offset) {
  const waves = [];
  const client = f.pic.client.serverClient;
  const prev = client.request;
  let tally;
  // Preserve the driver's retry behavior and count its HTTP 409s separately.
  client.request = async function(init) {
    const response = await prev.call(this,init);
    if (tally && init.path.endsWith('/read/query')) {
      const code=String(response.status);
      tally[code] = (tally[code]??0)+1;
    }
    return response;
  };
  try {
    for (const width of [1,4]) {
      for (const limit of [1,8]) await wave(f,limit,width);
      for (let i=0; i<(width===1 ? 24 : 8); ++i) {
        for (const limit of ((i+offset)%2===0 ? [1,8] : [8,1])) {
          tally = {};
          const sample = await wave(f,limit,width);
          waves.push({...sample,http:tally});
          tally = null;
        }
      }
    }
  } finally { client.request = prev; }
  return waves;
}

async function trace(f) {
  const port=Number(process.env.POCKET_IC_MEMORY_ACCESS_VIEWER_PORT);
  assert.ok(Number.isInteger(port) && port>0 && port<65536);
  const api='http://127.0.0.1:'+port+'/api'+f.pic.client.instancePath+'/canisters/'+f.id.toText();
  const viewer=async (path,body)=>{
    const res=await fetch(api+path,{redirect:'error',...(body ? {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})});
    assert.ok(res.ok,path+' HTTP '+res.status);
    return res.json();
  };
  const waves=[];
  assert.equal((await viewer('/profile',{max_executions:20})).tracing,true);
  try {
    for (const limit of [1,8]) waves.push(await wave(f,limit,1));
  } finally { await viewer('/stop',{}); }
  const summary=await viewer('/summary?top=20');
  await save('summary.json',JSON.stringify(summary));
  console.log('TRACED',summary.executions,summary.recorded_bytes,summary.truncated);
  const raw=await f.pic.client.post('/read/get_memory_access_trace',{
    canister_id: Buffer.from(bytes(f.id)).toString('base64'),
  });
  await save('trace.json.gz',gzipSync(JSON.stringify(raw)));
  return waves;
}

function checkEvents(view, depth, bob, base) {
  assert.deepEqual([view.status,view.window,view.complete,view.revision,view.entries.length],
    ['ready',16,depth===16,BigInt(depth),16]);
  for (const [i,e] of view.entries.entries()) {
    assert.equal(e.index,BigInt(depth-count+i));
    if (depth===16) continue;
    const issue=i%2===0;
    const offset=depth-32+i;
    assert.deepEqual([e.tag,e.owner,e.request,e.ticket,e.amount,e.link,e.phase,e.state,e.ledgerBlock],
      [issue?'issue':'return',bytes(bob),BigInt(offset+2),BigInt(base+offset+1),3n,
       issue?null:BigInt(base+offset),'admission',issue?'returned':'done',null]);
  }
  if (depth===16) {
    assert.deepEqual(view.entries.map(e=>e.tag),[
      'configure','token','token','policy','pull','pull','issue','policy',
      'return','withdraw','withdraw','withdraw','withdraw','stage','stage','policy']);
    assert.deepEqual(view.entries.filter(e=>e.phase==='refused').map(e=>e.tag),['withdraw']);
    assert.deepEqual(view.entries.filter(e=>e.phase==='confirmed').map(e=>e.tag),['pull','withdraw','stage']);
  }
}

export async function seed(ctx) {
  const {baseline,pic,canisterId:id} = ctx;
  const wire=baseline.wire.manager_log;
  assert.deepEqual([wire.methodName,wire.mode],['manager_log','query']);
  const {gov,govern,bank,b,bob,x,y}=await wallet(ctx);
  const scope={registry:bytes(id),ledger:bytes(bank.id),governance:bytes(gov),signer:async()=>bytes(gov)};
  const report={wasm:baseline.wasmSha256,ledger:bank.hash,registry:id.toText(),capture,
    host:{platform:platform(),arch:arch(),cpu:cpus()[0]?.model,cpus:availableParallelism(),node:process.version},
    groups:[]};
  const base=(await govern('metadata')).admissions;
  assert.equal((await govern('growth_capacity')).records,16n);
  assert.equal((await b('manager_log',{some:count},null,8)).err.tag,'Unauthorized');
  const held=await bank.balance(id);
  assert.equal(held,8n);
  let current=16, request=1n, previous;
  for (const depth of depths) {
    const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
    while (current<depth) {
      const grant=await b('issue',++request,x,y,3000,3n,expires);
      assert.deepEqual([grant.state,grant.ticket],[4,BigInt(base+current-16+1)]);
      const returned=await b('return_code',++request,grant.ticket,expires);
      assert.deepEqual([returned.state,returned.link,returned.amount],[2,grant.ticket,3n]);
      current+=2;
    }
    if (previous) assert.equal((await govern('manager_log',{some:count},previous,referenceLimit)).err.tag,'Stale');
    previous=(await govern('manager_log',{some:count},null,referenceLimit)).ok.next;
    assert.ok(previous);
    if (capture && depth!==capture) continue;
    const reference=await reviewLog({...scope,call:govern,count,limit:referenceLimit});
    checkEvents(reference,depth,bob,base);
    const f={id,pic,gov,wire,scope,reference};
    const before=await pic.getCyclesBalance(id);
    const waves=capture ? await trace(f) : await ordinary(f,depths.indexOf(depth));
    const after=await pic.getCyclesBalance(id);
    assert.ok(Number.isSafeInteger(before) && Number.isSafeInteger(after));
    assert.deepEqual((await govern('growth_capacity')).records,BigInt(depth));
    assert.equal((await b('wallet')).available,8n);
    assert.equal(await bank.balance(id),held);
    const tags=reference.entries.map(e=>e.tag);
    const tip=Buffer.from(reference.tip).toString('hex');
    report.groups.push({depth,tags,tip,before,after,waves});
    console.log('CHECKED',depth,waves.length,tags.join(','));
    if (capture) break;
  }
  await save('observations.json',JSON.stringify(report));
}
