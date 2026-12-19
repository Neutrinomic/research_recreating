// Disposable local evidence only. Keep the fixture root, time and digest
// with the run receipt. A directory provided by a third party is untrusted.
import assert from 'node:assert/strict';
import {mkdir,readFile,realpath,stat,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {decoder,pageVerifier,sha} from '../backup/verify.mjs';
import {certifiedTip} from '../renewal-audit/tip.mjs';
import {pocket} from '../upgrades/pocket.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const c14 = resolve(here,'../../target/candidate14');
const hex = b => Buffer.from(b).toString('hex');
const bytes = s => Buffer.from(s,'hex');
const u64 = n => {const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b;};
const magic = Buffer.from('local-claims-v1');
const cap = 262144; // Limit this disposable in-memory exchange, not the pool.

// Always decode both sides with the old client. Only the C15 reducer knows
// about the index, but every byte needed to reconstruct it existed in C14.
async function predecessor() {
  const file = suffix => join(c14,'rangeswap.'+suffix);
  const manifest = await readFile(file('manifest.json'));
  assert.equal(sha(manifest),'98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a');
  const {outputs} = JSON.parse(manifest);
  for (const suffix of ['wire.json','wire.ts','wire.runtime.mjs','wire.codec.mjs']) {
    const path = file(suffix);
    assert.equal(await realpath(path),path);
    const body = await readFile(path);
    assert.deepEqual(outputs.find(o=>o.path===path),{path,sha256:sha(body),bytes:body.length});
  }
  const wire = await import(pathToFileURL(file('wire.ts')));
  const {createPayloadCodec} = await import(pathToFileURL(file('wire.runtime.mjs')));
  return {wire,createPayloadCodec,descriptor:JSON.parse(await readFile(file('wire.json')))};
}

function frame(value) {
  assert.ok(value.length>0 && value.length<=32768);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(value.length);
  return Buffer.concat([len,Buffer.from(value)]);
}

function round({index,hash,receiver,committed_at_ns,amount0,amount1,before,after}) {
  assert.equal(before.meta.records,index);
  assert.equal(after.meta.records,index+1n);
  const prior = [before.receiver.available0,before.receiver.available1,
    before.meta.inventory0,before.meta.inventory1];
  assert.deepEqual([after.receiver.available0,after.receiver.available1,
    after.meta.inventory0,after.meta.inventory1],
    [prior[0]+amount0,prior[1]+amount1,prior[2]-amount0,prior[3]-amount1]);
  return [u64(index),hash,receiver,...[committed_at_ns,amount0,amount1,...prior].map(u64)];
}

async function verify(image,data,before) {
  const decode = decoder(image);
  let pos = 0;
  const take = size => {
    const length = data.readUInt32LE(pos);
    pos += 4;
    assert.ok(length>0 && length<=32768 && pos+length<=data.length && (!size || length===size));
    pos += length;
    return data.subarray(pos-length,pos);
  };
  assert.ok(take().equals(magic));
  const source = Principal.fromUint8Array(take());
  const wasm = hex(take(32)), tip = hex(take(32)), rootKey = Uint8Array.from(take());
  const proof = take(), at = Number(take(8).readBigUInt64LE());
  const certified = await certifiedTip({rootKey,source,decode},Uint8Array.from(proof),at);
  const {revision} = certified;
  assert.equal(certified.tip,tip);
  assert.ok(revision<=cap);
  const metadata = take();
  assert.equal(decode('metadata',Uint8Array.from(metadata)).records,BigInt(revision));
  const claims = Number(take(8).readBigUInt64LE());
  assert.ok(claims<=revision);
  const start = pos;
  for (let i=0;i<claims;i++) {
    take(8); take(32); take();
    for (let j=0;j<7;j++) take(8);
  }
  const rounds = data.subarray(start,pos);
  if (before) {
    assert.equal(source.toText(),before.source);
    assert.deepEqual(rootKey,before.rootKey);
    assert.ok(before.revision<=revision && before.at<=at);
    assert.ok(rounds.subarray(0,before.rounds.length).equals(before.rounds),'changed prior observation');
  }
  const pages = Array.from({length:Math.ceil(revision/8)},()=>take());
  assert.equal(pos,data.length);
  const check = pageVerifier(image,source,decode);
  let expected = bytes(tip);
  for (let i=pages.length-1;i>=0;i--)
    expected = check(Uint8Array.from(pages[i]),revision,i*8,Math.min(i*8+8,revision),expected,before);
  assert.equal(expected,null);
  const receipt = {source:source.toText(),wasm,revision,tip,pages:pages.length,claims,sha256:sha(data)};
  return {...receipt,receipt,rounds,rootKey,at};
}

export async function capture(m,wire,hash,path) {
  const {pic,gov:sender,id:canisterId} = m;
  const local = pocket({pic,sender}); // reject non-loopback transports before any call
  const source = canisterId.toText(), wasm = hex(hash);
  // The shared Reactor can defer tip publication by one second. Give it
  // that local time before taking the cut. Reject any remaining lag.
  await pic.advanceTime(1001);
  await pic.tick(8);
  const installed = await local.status(source);
  assert.ok(installed.controllers.includes(sender.toText()));
  assert.equal(installed.digest,wasm);
  assert.equal(installed.state,'running');
  const image = await predecessor(), decode = decoder(image);
  async function raw(name,...args) {
    const method = wire[name];
    assert.equal(method.methodName,name);
    assert.equal(method.mode,'query');
    const arg = method.encodeRequest(args);
    assert.deepEqual(arg,image.wire[name].encodeRequest(args));
    const response = await pic.queryCall({sender,canisterId,method:name,arg});
    const value = decode(name,response);
    assert.ok(Buffer.from(method.encodeResponse(value)).equals(Buffer.from(response)));
    return response;
  }
  async function anchor() {
    const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(canisterId)));
    const proof = await raw('certified_tip'), at = Math.floor(await pic.getTime());
    const end = await certifiedTip({rootKey,source:canisterId,decode},proof,at);
    const meta = await raw('metadata');
    assert.equal(decode('metadata',meta).records,BigInt(end.revision));
    assert.ok(end.revision<=cap);
    return {rootKey,proof,at,end,meta};
  }
  const {rootKey,proof,at,end,meta} = await anchor();
  const chunks = [magic,canisterId.toUint8Array(),hash,bytes(end.tip),rootKey,proof,u64(at),
    meta,u64(m.rounds.length),...m.rounds.flatMap(round)].map(frame);
  for (let i=0;i<end.revision;i+=8)
    chunks.push(frame(await raw('history_page',BigInt(i),Math.min(8,end.revision-i))));
  const last = await anchor();
  assert.deepEqual(last.end,end);
  assert.deepEqual(last.rootKey,rootKey);
  assert.deepEqual(last.meta,meta);
  assert.deepEqual(await local.status(source),installed);
  const data = Buffer.concat(chunks);
  const {receipt} = await verify(image,data);
  path = resolve(path);
  assert.equal(await realpath(dirname(path)),dirname(path));
  await mkdir(path,{mode:0o700});
  const options = {flag:'wx',mode:0o600};
  await writeFile(join(path,'history.bin'),data,options);
  await writeFile(join(path,'anchor.json'),JSON.stringify(receipt)+'\n',options);
  return receipt;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  assert.equal(process.argv[2],'verify');
  assert.ok(process.argv.length>3);
  const image = await predecessor();
  let prior;
  for (const path of process.argv.slice(3)) {
    const file = join(path,'history.bin');
    assert.ok((await stat(file)).size<=256*1024*1024);
    prior = await verify(image,await readFile(file),prior);
    assert.deepEqual(prior.receipt,JSON.parse(await readFile(join(path,'anchor.json'))));
    console.log(JSON.stringify(prior.receipt));
  }
}
