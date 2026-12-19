// Local arithmetic cross-check only. Use the reviewed SDK codec against
// descriptors, never install or evaluate a canister or a peer-supplied script.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const old = '../../services/fees-v3/target/exact/build/fees';
const current = '../../services/fees-v4/target/exact/build/fees';
const registry = '../../target/reg13-strict/final/build/registry';

async function read(path,sha) {
  const bytes = await readFile(new URL(path,import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),sha,path);
  return bytes;
}
await read(old+'.wire.runtime.mjs','1403a98d4f9ccaee0b8a353e77eb1416343243d8383b86d4a190b15041459167');
await read(old+'.wire.codec.mjs','d117747ff6eebe864e7e14cbd02391b803451bbaf760d90081000afbecff33b7');
const {createMethodCodec} = await import(new URL(old+'.wire.runtime.mjs',import.meta.url));
const predecessor = JSON.parse(await read(old+'.wire.json',
  'dbe6f7b7f90d03967d12d855432b8a243f28f2570e8cb20f46ee8f2a1f7f5acf'));
const receiver = JSON.parse(await read(current+'.wire.json',
  '319b0cd6b93f57ba34ee6c3f37d5d9a2993a0ed24d23ec7bc73f9cd786628974'));
const reg = JSON.parse(await read(registry+'.wire.json',
  '1baed589c7880f5d7dbbeb108229a088a7326ad943de20c58a09b8008390c55e'));

const largest = (1n<<64n)-1n;
const field = (types,s) => s.k==='ref' ? types[s.name] : s;
const method = (schema,name)=>schema.methods.find(m=>m.name===name);
assert.deepEqual({...receiver,methods:receiver.methods.filter(m=>m.name!=='route_cursor')},predecessor);
assert.equal(receiver.methods.length,predecessor.methods.length+1);
const offset = method(receiver,'route_cursor');
assert.equal(offset.mode,'query');
assert.deepEqual(offset.response.items,[{bits:16,k:'u'}]);
const cursor = createMethodCodec(offset,receiver.types);
for(let i=0;i<=256;i++) {
  const bytes = cursor.encodeResponse(i);
  assert.equal(bytes.length,i<128?2:3);
  assert.equal(cursor.decodeResponse(bytes),i);
}
console.log('All predecessor methods preserved. New route_cursor round-tripped 0 through 256.');
const countPrefix = n => n<128 ? 1 : 2;
const principal = id => {
  const p = new Uint8Array(29);
  new DataView(p.buffer).setUint32(0,id);
  p[28] = 1;
  return p;
};
let serial = 0;
// Upper envelopes charge every integer at the largest width of its type,
// except the bounded fee_ppm. Such rows need not be reachable economic states.
function item(types,shape) {
  const s = field(types,shape);
  switch(s.k) {
    case 'u': return s.bits===64 ? largest : 2**s.bits-1;
    case 'i': assert.equal(s.bits,32); return 2147483647;
    case 'bool': return true;
    case 'principal': return principal(++serial);
    case 'option': return {some:item(types,s.item)};
    case 'record': return Object.fromEntries(s.fields.map(f=>[
      f.name, f.name==='fee_ppm' ? 999999 :
        f.name==='hash' ? Array(32).fill(255) : item(types,f.value),
    ]));
    default: throw Error('Unsupported shape '+s.k);
  }
}
function page(schema,name,max,width) {
  const def = method(schema,name);
  assert.equal(def.responseBytes,2097152);
  const api = createMethodCodec(def,schema.types);
  const shape = def.response.items[0].item;
  const rows = Array.from({length:max},()=>item(schema.types,shape));
  const lengths = [];
  for(let n=0;n<=max;n++) {
    const encoded = api.encodeResponse(rows.slice(0,n));
    assert.equal(encoded.length,1+countPrefix(n)+n*width);
    assert.deepEqual(api.encodeResponse(api.decodeResponse(encoded)),encoded);
    lengths.push(encoded.length);
  }
  const cap = lengths.at(-1);
  const short = createMethodCodec({...def,responseBytes:cap-1},schema.types);
  assert.throws(()=>short.encodeResponse(rows),{code:'limit'});
  assert.throws(()=>short.decodeResponse(api.encodeResponse(rows)),{code:'limit'});
  console.log(name,max+1,'counts, maximum bytes',cap,'one byte short refused both ways');
  return {api,rows,lengths};
}

function scalar(schema,name,size) {
  const def = method(schema,name);
  const api = createMethodCodec(def,schema.types);
  const sample = item(schema.types,def.response.items[0]);
  const payload = api.encodeResponse(sample);
  assert.equal(payload.length,size);
  assert.deepEqual(api.encodeResponse(api.decodeResponse(payload)),payload);
  console.log(name,'maximum bytes',size);
}

const routes = page(receiver,'routes',128,137);
const tokens = page(receiver,'tokens',256,30);
assert.equal(tokens.lengths[128],3843);
assert.equal(new Set(tokens.rows.map(x=>Buffer.from(x).toString('hex'))).size,256);
assert.equal(routes.lengths[128],17539);
page(receiver,'logs',32,289);
page(receiver,'events',32,289);
scalar(receiver,'route_capacity',19);
scalar(reg,'growth_capacity',57);
const pools = page(reg,'pools',32,174);
const validTiers = pools.rows.map((r,i)=>({...r,phase:3,creation:largest-BigInt(31-i),tier:10000,spacing:200}));
assert.equal(pools.api.encodeResponse(validTiers).length,5378);
const request = pools.api.encodeRequest([3,largest,32]);
assert.equal(request.length,13);
const capped = createMethodCodec({...method(reg,'pools'),responseBytes:16384,responseNodes:8192},reg.types);
assert.equal(capped.encodeResponse(validTiers).length,5378);
assert.throws(()=>capped.encodeResponse(Array(4).fill(validTiers).flat()),{code:'limit'});
console.log('Full registry page at tier 10000 and spacing 200 occupies 5378 bytes. 128 rows refused.');
