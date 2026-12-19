// Run with Node 24 and the absolute path to a verified local pool build.
// Synthetic width bound. Real operations cannot populate every option together.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const dir=process.argv[2] ?? process.env.RANGESWAP_POOL_DIR;
assert.ok(dir && isAbsolute(dir),'Pass an absolute pool artifact directory');
const file=ext=>join(dir,'rangeswap.'+ext);
const manifest=JSON.parse(await readFile(file('manifest.json'),'utf8'));
async function checked(ext,pinned) {
  const blob=await readFile(file(ext));
  const row=manifest.outputs.find(o=>o.path===file(ext));
  assert.equal(row?.bytes,blob.length,ext);
  const digest=createHash('sha256').update(blob).digest('hex');
  assert.equal(row.sha256,digest,ext);
  if(pinned) assert.equal(digest,pinned,'Review changed artifact before proceeding with '+ext);
  return blob;
}
assert.match(manifest.wasmSha256,/^[a-f0-9]{64}$/);
await checked('wasm',manifest.wasmSha256);
const descriptor=JSON.parse(await checked('wire.json'));
const method=descriptor.methods.find(m=>m.name==='owner_activity');
assert.equal(method?.mode,'query','Build must expose owner_activity as a query');
assert.equal(descriptor.encoding,'postcard');
await checked('wire.runtime.mjs','a9d280008d29cc112736198821c324538d4b178359a8eab1cc2d59c9110448bd');
await checked('wire.codec.mjs','d117747ff6eebe864e7e14cbd02391b803451bbaf760d90081000afbecff33b7');
const {createMethodCodec}=await import(pathToFileURL(file('wire.runtime.mjs')));
const wire=createMethodCodec(method,descriptor.types);

const U8=255,U16=65535,U32=2**32-1,U64=2n**64n-1n,I32=2**31;
const principal=tag=>new Uint8Array(29).fill(tag);
const through=[U64,U64,U64];
const leg=()=>({state:U8,gross:U64,fee:U64,block:{some:U64},execution:{some:U64}});
const rows=Array.from({length:32},(_,i)=>({
  transaction:U32-i,
  operation:{
    created:U64,op:U8,position:U64,order:U64,order_state:U8,automatic:true,
    other:{some:principal(10+i)},limit:{some:I32-1},
    status:{
      id:U64-BigInt(i),route:U8,zero_for_one:true,requested:U64,partial:true,expires:U64,
      subaccount:Array(32).fill(U8),minimum:U64,decision:U8,used:U64,gross:U64,fee:U64,
      tick:-I32,settled:false,funding:leg(),output:leg(),refund:leg(),
    },
  },
}));
const page={
  owner:principal(1),pool:principal(2),registry:principal(3),creation:U64,
  ledger0:principal(4),ledger1:principal(5),records:U64,mode:U8,can_exit:true,paused:true,retired:true,
  balances:{available0:U64,available1:U64,reserved0:U64,reserved1:U64,high:U64},
  pending_funding:U16,examined:32,next:through,rows,
};

// IC Wire encodes the tuple's empty extension list in one byte. A vector
// length below 128 costs one byte. u64, u32/i32 and u16 use up to 10, 5 and 3.
const legWidth=1+2*10+2*(1+10);
const statusWidth=7*10+5+(1+32)+5+3*legWidth;
const rowWidth=5+statusWidth+3*10+3+(1+30)+(1+5);
const fixedWidth=1+1+5*30+2*10+4+5*10+3+1+(1+3*10)+1;
function reply(value,expected) {
  const data=wire.encodeResponse(value);
  assert.equal(data.byteLength,expected);
  // Generated record objects have a null prototype.
  const decoded=wire.decodeResponse(data);
  assert.deepEqual(structuredClone(decoded),value);
  assert.deepEqual(wire.encodeResponse(decoded),data);
  return data;
}
reply(null,2);
reply({some:{...page,rows:[],next:[]}},fixedWidth-30);
const full={some:page};
const encoded=reply(full,fixedWidth+32*rowWidth);
assert.ok(encoded.length<=method.responseBytes && encoded.length<=2**21);
const exact=createMethodCodec({...method,responseBytes:encoded.length},descriptor.types);
assert.deepEqual(exact.encodeResponse(full),encoded);
assert.deepEqual(structuredClone(exact.decodeResponse(encoded)),full);
const short=createMethodCodec({...method,responseBytes:encoded.length-1},descriptor.types);
assert.throws(()=>short.encodeResponse(full),{code:'limit'});
assert.throws(()=>short.decodeResponse(encoded),{code:'limit'});
assert.throws(()=>wire.encodeResponse({some:{...page,owner:new Uint8Array(30)}}),{code:'value'});
assert.throws(()=>wire.decodeResponse(encoded.slice(0,-1)),{code:'malformed'});

// Wire checks field types. Rust's bounds() checks cursor shape and the
// application limit. Exercise both supported cursor shapes across all limits.
assert.deepEqual(method.request.items,[{k:'list',item:{k:'u',bits:64}},{k:'u',bits:8},{k:'bool'}]);
let requestBytes=0;
for(const cursor of [[],[0n,0n,0n],[0n,1n,U64],through]){
  for(let limit=1;limit<=32;limit++) for(const pending of [false,true]){
    const args=[cursor,limit,pending];
    const bytes=wire.encodeRequest(args);
    assert.deepEqual(wire.decodeRequest(bytes),args);
    requestBytes=Math.max(requestBytes,bytes.byteLength);
  }
}
assert.equal(requestBytes,1+3*10+1+1+1);
assert.ok(requestBytes<=method.requestBytes);
for(const args of [[[],256,true],[[],-1,false],[[0n,0n,U64+1n],1,true],[[0n,-1n,0n],32,false]]){
  assert.throws(()=>wire.encodeRequest(args),{code:'limit'});
}
assert.throws(()=>wire.encodeRequest([[],32,1]),{code:'value'});
// These inputs are valid Wire. The installed collision scenario checks null replies.
for(const [cursor,limit] of [[[],0],[[],33],[[],255],[[1n],1],[[1n,1n],1],[[1n,1n,1n,1n],32]]){
  const args=[cursor,limit,false];
  assert.deepEqual(wire.decodeRequest(wire.encodeRequest(args)),args);
}
console.log('OWNER_ACTIVITY_WIDTH',JSON.stringify({wasm:manifest.wasmSha256,rows:page.rows.length,
  requestBytes,rowWidth,replyBytes:encoded.byteLength,responseLimit:method.responseBytes}));
