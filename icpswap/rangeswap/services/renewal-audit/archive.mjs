// Disposable encrypted archive for the C11 → C12 local KEEP exercise.
// Each release has its own certificate bound to the same pool and network.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fixtureKey,fixtureVault} from '../backup/fixture.mjs';
import {certifiedTip as priorTip,decoder,pageVerifier,sha} from '../backup/verify.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {certifiedTip,maxRecords} from './tip.mjs';

const width = 8;
const key = (pin,name) => 'rangeswap/renewal-audit/v1/'+pin.scope+'/'+name;
const stamp = ({source,rootKey,image,at,proof,revision,tip}) =>
  sha(JSON.stringify([source.toText(),sha(rootKey),image.wasmSha256,at,sha(proof),revision,tip]));

function reader({pic,canisterId,sender},image) {
  return async(name,...args)=>{
    const wire = image.wire[name];
    assert.equal(wire.mode,'query');
    return pic.queryCall({sender,canisterId,method:wire.methodName,arg:wire.encodeRequest(args)});
  };
}

async function live(ctx,image,verify) {
  const {pic,canisterId:source} = ctx;
  const observed = await pocket(ctx).status(source.toText());
  assert.equal(observed.digest,image.wasmSha256);
  assert.equal(observed.digest,sha(image.wasm));
  const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(source)));
  const query = reader(ctx,image), decode = decoder(image);
  const proof = await query('certified_tip');
  const at = Math.floor(await pic.getTime());
  const {revision,tip} = await verify({source,rootKey,decode},proof,at);
  const meta = decode('metadata',await query('metadata'));
  assert.equal(meta.records,BigInt(revision));
  const scope = stamp({source,rootKey,image,at,proof,revision,tip});
  return {pin:Object.freeze({source,rootKey,image,at,revision,tip,scope}),proof};
}

async function checkCertificate(vault,pin,verify) {
  const proof = await vault.get(key(pin,'certificate'));
  assert.ok(proof instanceof Uint8Array);
  assert.equal(stamp({...pin,proof}),pin.scope);
  const tip = await verify({...pin,decode:decoder(pin.image)},proof,pin.at);
  assert.deepEqual(tip,{revision:pin.revision,tip:pin.tip});
}

export async function prefix(ctx) {
  const directory = join(process.env.RANGESWAP_AUDIT_DIR,'archive');
  await mkdir(directory,{mode:0o700});
  const secret = await fixtureKey();
  const vault = fixtureVault(directory,secret);
  const {pin,proof} = await live(ctx,ctx.baseline,priorTip);
  await vault.create(key(pin,'certificate'),proof);
  return {directory,secret,before:pin};
}

async function capture(ctx,{directory,secret,before}) {
  const {current:image} = ctx;
  const {pin,proof} = await live(ctx,image,certifiedTip);
  assert.equal(pin.source.toText(),before.source.toText());
  assert.deepEqual(pin.rootKey,before.rootKey);
  assert.notEqual(image.wasmSha256,before.image.wasmSha256);
  assert.ok(pin.revision>before.revision && pin.revision<=maxRecords);
  const vault = fixtureVault(directory,secret);
  await vault.create(key(pin,'certificate'),proof);
  const query = reader(ctx,image), decode = decoder(image);
  const check = pageVerifier(image,pin.source,decode);
  let expected = Buffer.from(pin.tip,'hex'), pages = 0;
  let prefixChecked = false;
  const pending = [];
  const started = performance.now();
  for(let end=pin.revision; end>0;) {
    const start = Math.max(end-width,0);
    const raw = await query('history_page',BigInt(start),end-start);
    expected = check(raw,pin.revision,start,end,expected,before);
    if(start<before.revision && end>=before.revision) prefixChecked = true;
    pending.push([key(pin,'page/'+start),raw]);
    end = start;
    if(pending.length===32 || end===0) {
      // Independent files may share a sync barrier. Every file and directory
      // sync must complete before the archive can receive a completion seal.
      const saved = await Promise.allSettled(pending.map(([name,bytes])=>vault.create(name,bytes)));
      assert.ok(saved.every(entry=>entry.status==='fulfilled'),'encrypted archive write failed');
      pending.length = 0;
    }
    if(++pages%512===0 || end===0) console.error('archive progress',pages,pin.revision-end,
      Math.round((performance.now()-started)/1000));
  }
  assert.equal(prefixChecked,true);
  assert.equal(expected,null);
  const final = await live(ctx,image,certifiedTip);
  assert.deepEqual(final.pin.rootKey,pin.rootKey);
  assert.equal(final.pin.revision,pin.revision);
  assert.equal(final.pin.tip,pin.tip);
  assert.equal(pages,Math.ceil(pin.revision/width));
  await vault.create(key(pin,'complete'),Buffer.from(pin.scope,'hex'));
  return pin;
}

// No IC adapter, clock or actor is available to this function. Reopen each
// certificate and page at the pinned observation time. No partial result is
// returned to the native replay if even the very oldest block is missing.
async function offline(vault,before,pin,encode) {
  assert.equal(before.source.toText(),pin.source.toText());
  assert.deepEqual(before.rootKey,pin.rootKey);
  assert.ok(before.revision<pin.revision && pin.revision<=maxRecords);
  assert.notEqual(before.image.wasmSha256,pin.image.wasmSha256);
  await checkCertificate(vault,before,priorTip);
  await checkCertificate(vault,pin,certifiedTip);
  const seal = await vault.get(key(pin,'complete'));
  assert.ok(seal instanceof Uint8Array && Buffer.from(seal).equals(Buffer.from(pin.scope,'hex')));
  const decode = decoder(pin.image), old = decoder(before.image);
  const verify = pageVerifier(pin.image,pin.source,decode);
  const records = Array(pin.revision);
  let expected = Buffer.from(pin.tip,'hex'), pages = 0, renewals = 0, overlap = 0;
  for(let end=pin.revision; end>0;) {
    const start = Math.max(end-width,0);
    const raw = await vault.get(key(pin,'page/'+start));
    assert.ok(raw instanceof Uint8Array,'missing archived page');
    if(start<before.revision && end>=before.revision) {
      // A valid but different anchor must fail at the exact old height.
      const bad = Buffer.from(before.tip,'hex');
      bad[0] ^= 1;
      assert.throws(()=>verify(raw,pin.revision,start,end,expected,
        {...before,tip:bad.toString('hex')}),/not an extension/);
      overlap++;
    }
    expected = verify(raw,pin.revision,start,end,expected,before);
    const page = decode('history_page',raw).ok;
    // The old generated client can still carry opaque actions. Its wire
    // envelope must decode identically on every mixed and all-renewal page.
    if(end>before.revision) assert.deepEqual(old('history_page',raw).ok,page);
    for(const {id,block} of page.blocks) {
      if(block.disclosure.value.payload[0]===15) {
        assert.ok(id>=BigInt(before.revision));
        renewals++;
      }
      records[Number(id)]=encode(block);
    }
    end = start;
    ++pages;
  }
  assert.equal(overlap,1);
  assert.equal(expected,null);
  assert.equal(pages,Math.ceil(pin.revision/width));
  return {records,pages,renewals};
}

export async function retain(ctx,archive,encode) {
  const {directory,secret,before} = archive;
  const pin = await capture(ctx,archive);
  const vault = fixtureVault(directory,secret);
  const missing = key(pin,'page/'+Math.max(0,pin.revision-width));
  await assert.rejects(offline({get:name=>name===missing ? null : vault.get(name)},
    before,pin,encode),/missing archived page/);
  const adjacent = key(pin,'page/'+(pin.revision-2*width));
  await assert.rejects(offline({get:name=>vault.get(name===missing ? adjacent : name)},
    before,pin,encode),/wrong block index/);
  const result = await offline(vault,before,pin,encode);
  return {...result,tip:pin.tip};
}
