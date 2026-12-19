// Wrap the canonical 32,768-row KEEP scenario. Private exchange frames live
// only in the launcher's temporary directory, never in the evidence report.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {verify as upgrade} from '../../test/continued-indexed.mjs';
import {alice,named} from '../../test/rehearse.mjs';
import {certifiedTip,decoder,pageVerifier} from '../backup/verify.mjs';
import {pocket} from '../upgrades/pocket.mjs';
export {seed,args} from '../continued-audit/scenario.mjs';

const batch=32, boundary=32768, count=boundary+90;
const owners=Array.from({length:batch},(_,i)=>i ? named('continued-'+i) : alice);
const image11='020c8a347d0551c04c840f77039cd00b4f2064a0798f37c6f9f84aaf300f5ba5';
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
    position:encode(response('position')),status:encode(response('operation')),
    tick:encode(response('tick_infos').item), range:encode(response('range_positions').item),
    word:encode(response('tick_bitmaps').item)};
}

const middle=boundary+51;
async function projection(ctx,expanded) {
  const {current,state}=ctx;
  const encode=codecs(current);
  const admin=(...args)=>ctx.call(current,...args);
  const meta=await admin('metadata');
  assert.equal(meta.records,BigInt(expanded?count:middle));
  const result=[encode.meta(meta)];
  const health=await admin('operator_health');
  const extra=expanded?47:12;
  assert.deepEqual([health.admissions,health.pending_operations,health.users],[boundary+extra,0,batch]);
  for(const [i,owner] of owners.entries()) {
    const actor=(...args)=>ctx.callAs(owner,current,...args);
    const balance=await actor('balances');
    result.push(owner.toUint8Array(),encode.balance(balance));
    const ids=i ? [balance.high] : [1n,2n,...Array.from({length:extra},(_,n)=>BigInt(state.last+n+1))];
    assert.equal(ids.at(-1),balance.high);
    for(const id of ids) {
      const row=await actor('operation',id);
      assert.equal(row.id,id);
      assert.equal(row.settled,true);
      result.push(encode.status(row));
    }
    const owned=[];
    for(;;) {
      const next=await actor('positions',owner.toUint8Array(),owned.at(-1)??0n,32);
      if(!next.length) break;
      assert.ok(next[0]>(owned.at(-1)??0n) && next.length<=32 && owned.length+next.length<=34);
      owned.push(...next);
    }
    const expected=expanded && !i ? [1n,...Array.from({length:33},(_,n)=>BigInt(n+33))] : [BigInt(i+1)];
    assert.deepEqual(owned,expected);
    for(const id of owned) {
      const p=await actor('position',id);
      assert.equal(p.id,id);
      assert.deepEqual(p.owner,owner.toUint8Array());
      result.push(encode.position(p));
    }
  }
  async function collect(name,codec,after,cursor,expected) {
    let n=0;
    for(;;) {
      const rows=await admin(name,after,32);
      if(!rows.length) break;
      assert.ok(rows.length<=32 && n+rows.length<=expected);
      for(const row of rows) result.push(codec(row));
      n+=rows.length;
      after=cursor(rows.at(-1));
    }
    assert.equal(n,expected);
  }
  await collect('range_positions',encode.range,null,r=>({some:[r.lower,r.upper]}),expanded?34:1);
  await collect('tick_infos',encode.tick,-887273,t=>t.id,expanded?68:2);
  const words=await admin('tick_bitmaps');
  assert.equal(words.length,2);
  result.push(...words.map(encode.word));
  return result;
}

export async function verify(ctx) {
  const {pic,current,canisterId,state}=ctx;
  assert.equal(ctx.baseline.wasmSha256,image9);
  assert.equal(current.wasmSha256,ctx.step===1 ? image10 : image11);
  const verified=await upgrade(ctx);
  const {raw,decode,anchor}=reader(ctx,current);
  if(ctx.step===1) {
    assert.equal(state.fence.saved.meta.mode,2);
    const local=pocket(ctx), target=canisterId.toText();
    await local.pause(target,false);
    try {
      await pic.advanceTime(1001);
      await pic.tick(8);
    } finally {
      assert.equal(await local.pause(target,true),true);
    }
    state.middleTip=await anchor(middle);
    state.checkpoint=await projection(ctx,false);
    return verified+' Retained the certified middle tip and migrated projection inputs.';
  }
  assert.equal(ctx.step,2);
  assert.equal(ctx.previous.wasmSha256,image10);
  await pic.advanceTime(1001);
  await pic.tick(6);
  const tip=await anchor(count);
  const final=await projection(ctx,true);
  const check=pageVerifier(current,canisterId,decode);
  const encode=codecs(current);
  const records=Array(count);
  let pages=0,expected=Buffer.from(tip,'hex');
  const started=performance.now();
  const anchors=[{revision:boundary+8,tip:state.prefix},{revision:middle,tip:state.middleTip}];
  let verifiedAnchors=0;
  for(let end=count;end>0;) {
    const start=Math.max(end-8,0);
    const rawPage=await raw('history_page',BigInt(start),end-start);
    const point=anchors.find(a=>start<a.revision && a.revision<=end);
    expected=check(rawPage,count,start,end,expected,point);
    if(point) ++verifiedAnchors;
    const rows=decode('history_page',rawPage).ok.blocks;
    rows.forEach((r,i)=>{records[start+i]=encode.block(r.block);});
    end=start;
    ++pages;
    if(pages%512===0 || end===0) console.error('audit progress',pages,count-end,
      Math.round((performance.now()-started)/1000));
  }
  assert.equal(verifiedAnchors,2);
  assert.equal(expected,null);
  assert.equal(pages,Math.ceil(count/8));
  assert.equal((await ctx.call(current,'metadata')).records,BigInt(count));
  assert.equal(await anchor(count),tip);
  const frames=[canisterId.toUint8Array(),Buffer.from(tip,'hex'),
    ...anchors.map(a=>Buffer.from(a.tip,'hex')), ...records.slice(0,middle), ...state.checkpoint,
    ...records.slice(middle),...final];
  const stream=[];
  for(const frame of frames) {
    assert.ok(frame.length>0 && frame.length<=32768);
    const length=Buffer.alloc(4);
    length.writeUInt32LE(frame.length);
    stream.push(length,frame);
  }
  await writeFile(join(process.env.RANGESWAP_AUDIT_DIR,'records.bin'),Buffer.concat(stream),
    {flag:'wx',mode:0o600});
  return verified+' Verified 32,858 source records with both certified prefixes and 4,108 complete history pages. Native projection checked separately.';
}
