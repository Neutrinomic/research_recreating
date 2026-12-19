// Controller-only PocketIC recording. The offline reader receives a sealed
// fixture vault plus separately held anchors, with no live peer or clock.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fixtureKey,fixtureVault} from '../backup/fixture.mjs';
import {decoder,pageVerifier,sha} from '../backup/verify.mjs';
import {certifiedTip} from '../renewal-audit/tip.mjs';
import {pocket} from '../upgrades/pocket.mjs';

export const raw = async ({pic,canisterId,sender},image,name,...args)=>{
  const m = image.wire[name];
  const request = {sender,canisterId,method:m.methodName,arg:m.encodeRequest(args)};
  assert.ok(m.mode==='query' || name==='read_transactions');
  return m.mode==='query' ? pic.queryCall(request) : pic.updateCall(request);
};

export function blockCodec(image) {
  const {methods,types} = image.descriptor;
  const page = methods.find(m=>m.name==='history_page').response.items[0].ok;
  const field = (ref,name)=>types[ref.name].fields.find(f=>f.name===name).value;
  const block = field(field(page,'blocks').item,'block');
  const schema = {k:'extension-tuple',items:[block],extensions:[]};
  const codec = image.createPayloadCodec({schema,bytes:32768,depth:32,nodes:32768},types);
  return value=>codec.encode([value]);
}

export async function anchor(ctx,image) {
  const {pic,canisterId:source} = ctx;
  const installed = await pocket(ctx).status(source.toText());
  assert.equal(installed.digest,image.wasmSha256);
  assert.equal(sha(image.wasm),image.wasmSha256);
  assert.ok(installed.controllers.includes(ctx.sender.toText()));
  const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(source)));
  const decode = decoder(image);
  const proof = await raw(ctx,image,'certified_tip');
  const at = Math.floor(await pic.getTime());
  const {revision,tip} = await certifiedTip({rootKey,source,decode},proof,at);
  const meta = decode('metadata',await raw(ctx,image,'metadata'));
  assert.equal(meta.records,BigInt(revision),'certified tip lags committed book');
  assert.ok(revision>0 && revision<=65536,'workload bound');
  return Object.freeze({image,source,proof,rootKey,at,revision,tip});
}

function verifyCut(checkpoint,before) {
  assert.equal(checkpoint.height,BigInt(before?.revision??0),'different cutoff height');
  assert.deepEqual(Buffer.from(checkpoint.hash),before ? Buffer.from(before.tip,'hex') : Buffer.alloc(32),
    'different cutoff hash');
}

async function offline(vault,last,before,checkpoint) {
  const seal = await vault.get('complete');
  assert.ok(seal instanceof Uint8Array && Buffer.from(seal).equals(Buffer.from(last.tip,'hex')));
  for(const [name,pin] of [['current',last],['previous',before]]) {
    if(!pin) continue;
    const saved = await vault.get(name);
    assert.ok(saved instanceof Uint8Array && Buffer.from(saved).equals(Buffer.from(pin.proof)));
    const tip = await certifiedTip({...pin,decode:decoder(pin.image)},saved,pin.at);
    assert.deepEqual(tip,{revision:pin.revision,tip:pin.tip});
  }
  verifyCut(checkpoint,before);
  const decode = decoder(last.image), encode = blockCodec(last.image);
  const check = pageVerifier(last.image,last.source,decode);
  const records = Array(last.revision);
  let expected = Buffer.from(last.tip,'hex'), matched = 0;
  for(let end=last.revision;end>0;) {
    const start = Math.max(end-8,0);
    const bytes = await vault.get('page/'+start);
    assert.ok(bytes instanceof Uint8Array,'missing archived block range');
    expected = check(bytes,last.revision,start,end,expected,before);
    const page = decode('history_page',bytes).ok;
    if(before) {
      assert.deepEqual(decoder(before.image)('history_page',bytes).ok,page);
      if(start<before.revision && before.revision<=end) matched++;
    }
    for(const {id,block} of page.blocks) records[Number(id)] = encode(block);
    end = start;
  }
  assert.equal(expected,null);
  assert.equal(matched,Number(!!before));
  return records;
}

export async function history(ctx,image,before,checkpoint) {
  const last = await anchor(ctx,image);
  verifyCut(checkpoint,before);
  if(before) {
    assert.equal(before.source.toText(),last.source.toText());
    assert.deepEqual(before.rootKey,last.rootKey);
    assert.notEqual(before.image.wasmSha256,last.image.wasmSha256);
    assert.ok(before.revision<last.revision);
  }
  const bad = Uint8Array.from(checkpoint.hash);
  bad[0] ^= 1;
  assert.throws(()=>verifyCut({...checkpoint,hash:bad},before),/different cutoff hash/);
  assert.throws(()=>verifyCut({...checkpoint,height:checkpoint.height+1n},before),/different cutoff height/);
  const path = join(process.env.RANGESWAP_AUDIT_DIR,before?'keep-history':'fresh-history');
  await mkdir(path,{mode:0o700});
  const secret = await fixtureKey();
  const vault = fixtureVault(path,secret);
  await vault.create('current',last.proof);
  if(before) await vault.create('previous',before.proof);
  const check = pageVerifier(image,last.source,decoder(image));
  let expected = Buffer.from(last.tip,'hex');
  for(let end=last.revision;end>0;) {
    const start = Math.max(end-8,0);
    const bytes = await raw(ctx,image,'history_page',BigInt(start),end-start);
    expected = check(bytes,last.revision,start,end,expected,before);
    await vault.create('page/'+start,bytes);
    end = start;
  }
  assert.equal(expected,null);
  const current = await anchor(ctx,image);
  assert.equal(current.tip,last.tip);
  assert.equal(current.revision,last.revision);
  assert.deepEqual(current.rootKey,last.rootKey);
  await vault.create('complete',Buffer.from(last.tip,'hex'));
  const stored = fixtureVault(path,secret);
  await assert.rejects(offline({get:p=>p==='page/0' ? null : stored.get(p)},last,before,checkpoint),
    /missing archived block range/);
  const records = await offline(stored,last,before,checkpoint);
  return {records,tip:last.tip};
}
