import assert from 'node:assert/strict';
import {deflateSync,crc32} from 'node:zlib';
import {launch} from './sns-rewards.mjs';
import {checkClosedHistories} from './cert/history.mjs';
import {asPatch,verifyReview,commitment} from '../examples/metadata.mjs';
import {DAY} from './harness.mjs';
export {args} from './harness.mjs';

const be=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b};
const chunk=(kind,body)=>{
  const raw=Buffer.concat([Buffer.from(kind),body]);
  return Buffer.concat([be(body.length),raw,be(crc32(raw))]);
};
export function logo(size=256){
  const prefix='data:image/png;base64,';
  const first=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([be(1),be(1),Buffer.from([8,2,0,0,0])]))]);
  const last=Buffer.concat([chunk('IDAT',deflateSync(Buffer.from([0,5,50,12]))),chunk('IEND',Buffer.alloc(0))]);
  const data=Buffer.alloc(size-first.length-last.length-12,65);
  return prefix+Buffer.concat([first,chunk('vpAg',data),last]).toString('base64');
}

export async function compete(env,image,requests){
  const {config:c,pic,outsider}=env;
  const m=image.wire.execute_metadata;
  const tickets=[];
  const senders=[outsider,...env.buyers];
  for(const [id,digest] of requests){
    tickets.push(await pic.client.submitCall({canisterId:c.governance,sender:senders[tickets.length],
      method:m.methodName,payload:m.encodeRequest([id,digest])}));
  }
  await pic.tick(2);
  // PocketIC serializes ticks. All three tickets were already submitted.
  const results=[];
  for(const t of tickets)results.push(m.decodeResponse(new Uint8Array((await pic.client.awaitCall(t)).body)));
  return results;
}

export async function seed(ctx){
  const image=ctx.baseline;
  assert.ok(image.wire.get_metadata && !image.wire.seed_neurons);
  const env=await launch(ctx,{count:4});
  const {read,id,buyers:[a,b,c,d],outsider,as,advance,supply,pic,config}=env;
  const startSupply=await supply();
  const current=()=>read('get_metadata');
  const decision=async n=>(await read('decision',n)).some;
  const details=async n=>(await read('metadata_patch',n)).some;
  const history=async()=>(await read('history_capacity',1)).some;
  const event=async(index,kind,n)=>{
    const row=(await read('history_page',1,index,1)).blocks[0];
    const payload=Buffer.from(row.block.disclosure.value.payload);
    assert.equal(payload.length,50);
    assert.equal(payload[5],kind);
    assert.equal(payload.readBigUInt64BE(6),n);
    return payload;
  };
  const propose=(who,p,title='Update public profile')=>as(who,'propose_metadata',id(who),title,p);
  const cast=(who,n,seen,yes=true)=>as(who,'vote_metadata',n,id(who),seen,yes);
  const original=await current();
  assert.equal(original.name.some,'Civic');
  assert.equal(original.revision,0n);
  assert.equal(original.logo,null);
  const foreign=await read('metadata_patch',999n);
  assert.equal(foreign,null);
  const key=await as(d,'set_motion_key',0n,{some:outsider});
  const h=await history();
  const good=asPatch(0n,{name:'Civic Garden',description:'Member-run public garden'});
  await assert.rejects(as(outsider,'propose_metadata',id(a),'Forged',good),/owner/);
  await assert.rejects(propose(a,{...good,name:null,description:null}),/at least one/);
  await assert.rejects(propose(a,{...good,revision:1n}),/changed/);
  for(const bad of [{name:'abc'},{name:'name\u202e'},{name:'界'.repeat(86)},{description:'short'},
      {description:'x'.repeat(2001)},{url:'http://example.org'},{url:'https://x@y.org'},
      {url:'https:///empty'},{url:'https://example.org/path/https://a'},
      {logo:'data:image/png;base64,YWJj'},{logo:'data:image/png;base64,'},
      {logo:logo(255985)},{logo:logo().slice(0,-10)+'AAAA'}]){
    await assert.rejects(propose(a,asPatch(0n,bad)),/name|description|PNG|HTTPS/);
  }
  assert.deepEqual(await history(),h);
  assert.deepEqual(await current(),original);
  assert.equal((await read('get_neuron',id(a))).some.held,0n);

  const first=await propose(a,good);
  const digest=commitment(first,good);
  assert.equal(first,1n);
  await event(h.written,29,first);
  await read('continue_roll',first,0n);
  assert.equal(await read('proposal',first),null);
  const p=await decision(first);
  assert.equal(p.action.tag,'ManageSnsMetadata');
  const patch=await details(first);
  assert.deepEqual(verifyReview(first,p,patch),digest);
  assert.throws(()=>verifyReview(first,p,{patch:{...good,name:{some:'Replaced'}}}),/commitment/);
  assert.equal(p.supporters,1n);
  assert.equal(p.deadline-p.opened,5n*DAY);
  const before=await history();
  await assert.rejects(as(b,'vote',first,true),/digest/);
  await assert.rejects(as(b,'vote_neuron',first,id(b),true),/digest/);
  await assert.rejects(as(outsider,'vote_motion',first,id(d),key,true),/motion/i);
  await assert.rejects(as(outsider,'vote_metadata',first,id(b),digest,true),/owner/);
  await assert.rejects(cast(b,first,Array(32).fill(0)),/digest/);
  await assert.rejects(read('execute_metadata',first,digest),/authority/);
  assert.deepEqual(await history(),before);
  await cast(b,first,digest);
  await event(before.written,38,first);
  assert.equal((await decision(first)).supporters,2n);
  const secondPatch=asPatch(0n,{url:'https://garden.example/',logo:logo()});
  const second=await propose(b,secondPatch);
  const secondHash=commitment(second,secondPatch);
  await read('continue_roll',second,0n);
  await cast(a,second,secondHash);
  const thirdPatch=asPatch(0n,{name:'Other Name',url:'https://other.example/'});
  const third=await propose(c,thirdPatch);
  const thirdHash=commitment(third,thirdPatch);
  await read('continue_roll',third,0n);
  await cast(d,third,thirdHash);
  const rejected=await propose(d,asPatch(0n,{name:'One owner'}));
  await read('continue_roll',rejected,0n);
  assert.deepEqual(await read('proposals',0n,128),[]);
  assert.deepEqual((await read('decisions',0n,128)).map(p=>p.id),[first,second,third,rejected]);
  await advance(6n*DAY);
  for(const n of [first,second,third,rejected])assert.equal(await read('finalize',n),n===rejected?'Rejected':'Adopted');
  await assert.rejects(read('execute_metadata',second,secondHash),/timelock/);
  await advance(DAY);
  await assert.rejects(read('execute_fee',first),/fee proposal/);
  await assert.rejects(read('execute_metadata',rejected,commitment(rejected,asPatch(0n,{name:'One owner'}))),/authority/);
  await assert.rejects(read('execute_metadata',first,thirdHash),/digest/);
  const ready=await history();
  const results=await compete(env,image,[[second,secondHash],[first,digest],[first,digest]]);
  assert.equal(results.filter(r=>'ok' in r).length,2,JSON.stringify(results));
  assert.equal(results.filter(r=>r.err?.includes('already executed')).length,1);
  assert.equal((await history()).written,ready.written+2n);
  const seen=new Set();
  for(let offset=0n;offset<2n;offset++){
    const row=(await read('history_page',1,ready.written+offset,1)).blocks[0];
    const payload=Buffer.from(row.block.disclosure.value.payload);
    assert.equal(payload[5],37);
    assert.equal(payload.readInt32BE(14),-1);
    seen.add(payload.readBigUInt64BE(6));
  }
  assert.deepEqual(seen,new Set([first,second]));
  assert.equal((await details(third)).conflict,true);
  await assert.rejects(read('execute_metadata',third,thirdHash),/changed/);
  await assert.rejects(propose(a,good),/changed/);
  const after=await current();
  assert.equal(after.revision,2n);
  assert.equal(after.name.some,'Civic Garden');
  assert.equal(after.description.some,'Member-run public garden');
  assert.equal(after.url.some,'https://garden.example/');
  assert.equal(after.logo.some,logo());
  assert.equal((await read('stats')).revision,0n);
  await advance(8n*DAY);
  await pic.tick(12);
  await assert.rejects(read('execute_metadata',third,thirdHash),/expired/);
  // Only the signer-revocation slot may survive mandate expiry.
  assert.equal((await history()).reserved,1n);
  await as(d,"set_motion_key",key,null);
  assert.equal((await history()).reserved,0n);
  assert.deepEqual(await current(),after);

  const huge=asPatch(2n,{name:'x'.repeat(255),description:'x'.repeat(2000),
    url:'https://ab/'+'x'.repeat(501),logo:logo(255984)});
  assert.equal(huge.logo.some.length,341334);
  const title='x'.repeat(256);
  const request=image.wire.propose_metadata.encodeRequest([id(a),title,huge]);
  const max=await propose(a,huge,title);
  const maxHash=commitment(max,huge);
  await read('continue_roll',max,0n);
  const review=await details(max);
  assert.deepEqual(verifyReview(max,await decision(max),review),maxHash);
  await cast(b,max,maxHash);
  await advance(6n*DAY);
  await read('finalize',max);
  await advance(DAY);
  await read('execute_metadata',max,maxHash);
  const latest=await current();
  for(const k of ['name','url','description','logo'])assert.equal(latest[k].some,huge[k].some);
  const reply=async(name,args)=>{
    const m=image.wire[name];
    const payload=await pic.queryCall({canisterId:config.governance,sender:outsider,method:m.methodName,arg:m.encodeRequest(args)});
    m.decodeResponse(payload);
    return payload.length;
  };
  const measurements={request:request.length,patch:await reply('metadata_patch',[max]),current:await reply('get_metadata',[]),list:await reply('decisions',[0n,128])};
  assert.ok(measurements.request<384*1024 && measurements.patch<384*1024 && measurements.current<384*1024 && measurements.list<4096);
  assert.equal((await history()).reserved,0n);
  assert.equal(await supply(),startSupply);
  assert.equal((await read('history_capacity',3)).some.written,0n);
  await checkClosedHistories(env,image,[['governance',1]]);
  console.log('Profile limits',JSON.stringify(measurements));
  console.log('Profile verified two concurrent non-overlapping edits, one duplicate, one conflict, one rejection, expiry and maximum logo.');
  return measurements;
}
