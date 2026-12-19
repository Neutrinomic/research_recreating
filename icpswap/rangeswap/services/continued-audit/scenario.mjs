// Wrap the canonical 32,768-row KEEP scenario. Private exchange frames live
// only in the launcher's temporary directory, never in the evidence report.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {seed as fill, verify as extend} from '../../test/continued.mjs';
import {alice,named} from '../../test/rehearse.mjs';
import {certifiedTip,decoder,pageVerifier} from '../backup/verify.mjs';
import {pocket} from '../upgrades/pocket.mjs';
export {args} from '../../test/continued.mjs';

const batch=32, boundary=32768, count=boundary+50;
const owners=Array.from({length:batch},(_,i)=>i ? named('continued-'+i) : alice);
const image9='b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b';
const image10='c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588';

function reader({pic,canisterId,sender},image) {
  const decode=decoder(image);
  const raw=async(name,...args)=>{
    const m=image.wire[name];
    assert.equal(m.mode,'query');
    return pic.queryCall({sender,canisterId,method:m.methodName,arg:m.encodeRequest(args)});
  };
  return {raw,decode,async anchor(expected) {
    const rootKey=Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId)));
    const tip=await certifiedTip({rootKey,source:canisterId,decode},await raw('certified_tip'),
      Math.floor(await pic.getTime()));
    assert.equal(tip.revision,expected);
    return tip.tip;
  }};
}

function codecs(image) {
  const {methods,types}=image.descriptor;
  const response=name=>methods.find(m=>m.name===name).response.items[0];
  const row=types[response('history_page').ok.name].fields.find(f=>f.name==='blocks').value.item;
  const block=types[row.name].fields.find(f=>f.name==='block').value;
  const encode=item=>{
    const schema={k:'extension-tuple',items:[item],extensions:[]};
    const codec=image.createPayloadCodec({schema,bytes:32768,depth:32,nodes:32768},types);
    return v=>codec.encode([v]);
  };
  return {block:encode(block),meta:encode(response('metadata')),balance:encode(response('balances')),
    position:encode(response('position')),status:encode(response('operation'))};
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,image9);
  assert.equal(Number(process.env.RANGESWAP_CONTINUED_ROWS),boundary);
  const state=await fill(ctx);
  assert.equal(state.before.meta.records,BigInt(boundary+8));
  // The canonical seed pauses Reactor before the latest tip is published.
  // With the market closed and all calls drained, permit maintenance and
  // restore the pause before handing the canister to KEEP.
  const local=pocket(ctx), target=ctx.canisterId.toText();
  assert.equal(state.before.meta.mode,2);
  await local.pause(target,false);
  try {
    await ctx.pic.advanceTime(1001);
    await ctx.pic.tick(8);
  } finally {
    assert.equal(await local.pause(target,true),true);
  }
  const old=reader(ctx,ctx.baseline);
  return {...state,prefix:await old.anchor(boundary+8)};
}

export async function verify(ctx) {
  assert.equal(ctx.current.wasmSha256,image10);
  await extend(ctx);
  const {pic,current,canisterId}=ctx;
  await pic.advanceTime(1001);
  await pic.tick(6);
  const {raw,decode,anchor}=reader(ctx,current);
  const read=async(name,...args)=>decode(name,await raw(name,...args));
  const encode=codecs(current);
  const meta=await read('metadata');
  assert.equal(meta.records,BigInt(count));
  const health=await read('operator_health');
  assert.deepEqual([health.admissions,health.pending_operations,health.users],[boundary+12,0,batch]);
  const finalTip=await anchor(count);
  const frames=[canisterId.toUint8Array(),Buffer.from(finalTip,'hex'),
    Buffer.from(ctx.state.prefix,'hex'),encode.meta(meta)];
  for (const [i,owner] of owners.entries()) {
    const actor=(name,...args)=>ctx.callAs(owner,current,name,...args);
    const balance=await actor('balances');
    frames.push(owner.toUint8Array(),encode.balance(balance),encode.position(await actor('position',BigInt(i+1))));
    // Compare every post-KEEP admission, both initial deposits and each other owner's newest row.
    const ids=i ? [balance.high] : [1n,2n,...Array.from({length:12},(_,n)=>BigInt(ctx.state.last+n+1))];
    assert.equal(ids.at(-1),balance.high);
    for(const id of ids) {
      const row=await actor('operation',id);
      assert.equal(row.id,id);
      assert.equal(row.settled,true);
      frames.push(encode.status(row));
    }
  }

  const check=pageVerifier(current,canisterId,decode);
  const records=Array(count);
  let pages=0, expected=Buffer.from(finalTip,'hex');
  const startTime=performance.now();
  for(let end=count; end>0;) {
    const start=Math.max(end-8,0);
    const bytes=await raw('history_page',BigInt(start),end-start);
    expected=check(bytes,count,start,end,expected,{revision:boundary+8,tip:ctx.state.prefix});
    const rows=decode('history_page',bytes).ok.blocks;
    rows.forEach((item,i)=>{records[start+i]=encode.block(item.block);});
    end=start;
    ++pages;
    if (pages%512===0 || end===0) console.error('audit progress',pages,count-end,
      Math.round((performance.now()-startTime)/1000));
  }
  assert.equal(expected,null);
  assert.equal(pages,Math.ceil(count/8));
  assert.equal((await read('metadata')).records,meta.records);
  assert.equal(await anchor(count),finalTip);
  const stream=[];
  for(const frame of [...frames,...records]) {
    assert.ok(frame.length>0 && frame.length<=32768);
    const length=Buffer.alloc(4);
    length.writeUInt32LE(frame.length);
    stream.push(length,frame);
  }
  await writeFile(join(process.env.RANGESWAP_AUDIT_DIR,'records.bin'),Buffer.concat(stream),
    {flag:'wx',mode:0o600});
  return 'Verified 32,818 source records through the certified tip, including the 32,776-record certified pre-KEEP prefix. Compared 4,103 complete history pages. Native projection checked separately.';
}
