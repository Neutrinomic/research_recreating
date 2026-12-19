// Populate real C11, archive C12 through genesis, query both namespaces.
// Controller reads are private and available only in the temporary exchange.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {seed as terminal,verify as recover} from '../../test/renewal/recovery.mjs';
import {alice,named} from '../../test/rehearse.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {prefix,retain} from './archive.mjs';
export {args} from '../../test/renewal/recovery.mjs';

const MAX = (1n<<64n)-1n;
const previous = '688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0';
const oldRecords = 32842, ordinaryCount = 32784;
const owners = Array.from({length:32},(_,i)=>i ? named('continued-'+i) : alice);

function codecs(image) {
  const {methods,types} = image.descriptor;
  const response = name=>methods.find(m=>m.name===name).response.items[0];
  const field = (ref,name)=>types[ref.name].fields.find(f=>f.name===name).value;
  const block = field(field(response('history_page').ok,'blocks').item,'block');
  const encode = item=>{
    const schema = {k:'extension-tuple',items:[item],extensions:[]};
    const codec = image.createPayloadCodec({schema,bytes:32768,depth:32,nodes:32768},types);
    return v=>codec.encode([v]);
  };
  return {block:encode(block),meta:encode(response('metadata')),balance:encode(response('balances')),
    position:encode(response('position')),status:encode(response('operation'))};
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,previous);
  const state = await terminal(ctx);
  assert.equal(state.saved.book.high,MAX);
  assert.equal(state.saved.meta.records,BigInt(oldRecords));
  assert.equal(state.saved.room.admissions,ordinaryCount);
  assert.equal(state.saved.meta.mode,2);
  // A fresh certificate can lag the last committed record while dispatch is
  // paused. Publish the closed and drained prefix, then restore the fence.
  const local = pocket(ctx), target = ctx.canisterId.toText();
  await local.pause(target,false);
  try {
    await ctx.pic.advanceTime(1001);
    await ctx.pic.tick(8);
  } finally {
    assert.equal(await local.pause(target,true),true);
  }
  const archive = await prefix(ctx);
  assert.equal(archive.before.revision,oldRecords);
  return {...state,archive};
}

async function ordinary(ctx,encode,meta) {
  const result = [];
  let checked = 0;
  for(const [i,owner] of owners.entries()) {
    const old = (...args)=>ctx.callAs(owner,ctx.baseline,...args);
    const next = (...args)=>ctx.callAs(owner,ctx.current,...args);
    const b = await old('balances');
    assert.deepEqual(b,await next('balances'));
    assert.equal(b.high===MAX,!i);
    result.push(owner.toUint8Array(),encode.balance(b));
    let after=0n;
    for(;;) {
      // Walk the complete ordinary namespace using the C11 client. In
      // particular, it must never continue into a renewal row at MAX.
      const page = await old('operation_page',after,32);
      assert.deepEqual(page.owner,owner.toUint8Array());
      assert.deepEqual(page.pool,ctx.canisterId.toUint8Array());
      assert.deepEqual([page.high,page.ledger0,page.ledger1],[b.high,meta.ledger0,meta.ledger1]);
      assert.ok(page.rows.length>0 && page.rows.length<=32);
      for(const row of page.rows) {
        const s = row.status;
        assert.ok(s.id>after && s.id<=b.high && s.route!==7 && s.settled);
        after = s.id;
        result.push(encode.status(s));
        assert.ok(++checked<=ordinaryCount);
      }
      if(!page.next) break;
      assert.equal(page.next.some,after);
    }
    assert.equal(after,b.high);
    assert.deepEqual((await next('operation_page',after,32)).rows,[]);
    const expected = i===0 ? [] : i===1 ? [1n,2n] : [BigInt(i+1)];
    assert.deepEqual(await next('positions',owner.toUint8Array(),0n,32),expected);
    for(const id of expected) result.push(encode.position(await next('position',id)));
    if(i) {
      for(const zero of [true,false]) assert.equal((await next('renewal_status',zero,1n)).id,0n);
    }
  }
  assert.equal(checked,ordinaryCount);
  return result;
}

async function renewals(ctx,encode) {
  const next = (...args)=>ctx.callAs(alice,ctx.current,...args);
  const initial = await next('operation',1n);
  assert.equal(initial.id,1n);
  assert.equal(initial.route,4);
  const final = await next('operation',MAX);
  assert.equal(final.route,5);
  assert.equal(final.output.state,5);
  const result = [];
  for(const [zero,count] of [[true,10],[false,1]]) {
    const capacity = await next('renewal_capacity',zero);
    assert.deepEqual([capacity.next,capacity.attempts,capacity.pending,capacity.available,capacity.reserved],
      [BigInt(count+1),0,0,0n,0n]);
    assert.equal(capacity.protected_remaining,Math.max(0,8-count));
    assert.equal(capacity.shared_remaining,65534);
    for(let i=1;i<=count;i++) {
      const row = await next('renewal_status',zero,BigInt(i));
      assert.deepEqual([row.id,row.route,row.zero_for_one,row.settled,row.output.state,row.output.gross],
        [BigInt(i),7,zero,true,i===count?4:5,4000n]);
      result.push(encode.status(row));
    }
    assert.equal((await next('renewal_status',zero,capacity.next)).id,0n);
    assert.equal((await next('renewal_status',zero,MAX)).id,0n);
  }
  return result;
}

export async function verify(ctx) {
  const {pic,current,canisterId,state} = ctx;
  assert.equal(ctx.step,1);
  assert.equal(current.wasmSha256,process.env.RANGESWAP_NEW_WASM);
  await recover(ctx);
  await pic.advanceTime(1001);
  await pic.tick(8);
  const meta = await ctx.call(current,'metadata');
  assert.ok(meta.records>BigInt(oldRecords) && meta.records<33000n);
  const health = await ctx.call(current,'operator_health');
  assert.deepEqual([health.admissions,health.pending_operations,health.users],
    [ordinaryCount+11,0,owners.length]);
  const encode = codecs(current);
  const rows = await ordinary(ctx,encode,meta);
  const extra = await renewals(ctx,encode);
  const {records,pages,renewals:tags,tip} = await retain(ctx,state.archive,encode.block);
  assert.equal(records.length,Number(meta.records));
  assert.equal(tags,extra.length);
  assert.equal(tags,11);
  const frames = [canisterId.toUint8Array(),Buffer.from(tip,'hex'),Buffer.from(state.archive.before.tip,'hex'),
    alice.toUint8Array(),encode.meta(meta),...records,...rows,...extra];
  const stream = [];
  for(const frame of frames) {
    assert.ok(frame.length>0 && frame.length<=32768);
    const length=Buffer.alloc(4);
    length.writeUInt32LE(frame.length);
    stream.push(length,frame);
  }
  await writeFile(join(process.env.RANGESWAP_AUDIT_DIR,'records.bin'),Buffer.concat(stream),
    {flag:'wx',mode:0o600});
  return 'Archived and reopened '+pages+' encrypted pages, verified all '+records.length+
    ' records through the 32842-record certified prefix. Compared 32784 ordinary and 11 renewal statuses across 32 owners. Native replay checked separately.';
}
