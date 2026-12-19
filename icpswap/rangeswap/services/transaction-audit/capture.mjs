// Retain actual private replies, including the final empty continuation.
// Only the disposable native test can see the mode-0600 exchange.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixtureKey,fixtureVault} from '../backup/fixture.mjs';
import {history,raw} from './history.mjs';
import {ownerViews,checkVaults} from './business.mjs';
import {alice} from '../../test/rehearse.mjs';

const width = 3, limit = {some:width};
const u32 = n=>{
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(n);
  return buf;
};

function observations(image,admitted,completed) {
  const {methods,types} = image.descriptor;
  const reply = name=>methods.find(m=>m.name===name).response.items[0];
  const field = (ref,name)=>types[ref.name].fields.find(f=>f.name===name).value;
  const txn = field(reply('transaction_archive'),'rows').item;
  const market = field(field(txn,'record'),'market').item;
  const schema = {k:'extension-tuple',items:[market],extensions:[]};
  const codec = image.createPayloadCodec({schema,bytes:1024,depth:32,nodes:1024},types);
  const position = p=>p?.id ? image.wire.position.encodeResponse(p) : Uint8Array.of(0);
  const frames = [];
  for(const [i,row] of admitted.entries()) {
    assert.equal(row.transaction,i+1);
    assert.equal(row.status.settled,true);
    frames.push(row.owner,codec.encode([row.after.market]),
      position(row.prior),position(row.position));
  }
  frames.push(...completed.map(row=>u32(row.transaction)));
  return frames;
}

async function archivePages(ctx,image,state,expected,frames) {
  const read = async(after)=>{
    const method = after===null?'get_pending_sync_data':'transaction_archive';
    const page = await raw(ctx,image,method,...(after===null?[limit]:[after,limit]));
    const replicatedCall = await raw(ctx,image,'read_transactions',after===null?null:{some:after},limit);
    assert.ok(Buffer.from(page).equals(Buffer.from(replicatedCall)),'query and replicated read differ');
    const decoded = image.wire[method].decodeResponse(page);
    assert.deepEqual(decoded.state,state);
    assert.equal(decoded.rows.length<=width,true);
    frames.push(page);
    return decoded;
  };
  const rows = [];
  let first;
  for(;;) {
    const page = await read(rows.length);
    if(!rows.length) first=frames.at(-1);
    assert.equal(page.rows.length,Math.min(width,expected.length-rows.length));
    if(!page.rows.length) break;
    for(const entry of page.rows) {
      assert.equal(entry.sequence,rows.length+1);
      assert.equal(entry.transaction,expected[rows.length]);
      const old = entry.transaction<=state.legacy_end;
      assert.equal(entry.record.market===null,old);
      if(entry.record.liquidity) assert.equal(entry.record.liquidity.some.commit===null,old);
      rows.push(entry);
    }
  }
  const pending = await read(null);
  assert.deepEqual(pending.rows,rows.filter(r=>!state.acknowledged || ![1,3].includes(r.sequence)).slice(0,width));
  return {rows,first};
}

export async function capture(ctx,image,observed) {
  const {pic,canisterId} = ctx;
  const {before,admitted,completed} = observed;
  const retained = !!before;
  const label = retained?'keep':'fresh';
  const directory = process.env.RANGESWAP_AUDIT_DIR;
  const admin = (...args)=>ctx.call(image,...args);
  const total = admitted.length;
  assert.equal(total,retained?31:29);
  assert.equal(total,completed.length);
  assert.equal(new Set(completed.map(r=>r.transaction)).size,total);
  const expected = completed.map(r=>r.transaction);
  assert.notDeepEqual(expected,admitted.map(r=>r.transaction));
  if(retained) {
    assert.deepEqual(expected.slice(-2),[31,30]);
    expected.splice(0,29,...Array.from({length:29},(_,i)=>i+1));
  }
  const state = await admin('get_swap_record_state');
  const legacy = retained?30:0, settled = retained?29:0;
  assert.deepEqual([state.legacy_end,state.legacy_total,state.scanned,state.completed,state.visible,
    state.pending,state.acknowledged,state.paused],[legacy,settled,legacy,total,total,total,0,false]);
  assert.deepEqual(state.pool,canisterId.toUint8Array());
  for(const [method,args] of [['transaction_archive',[0,limit]],['transaction_checkpoint',[]],
    ['read_transactions',[{some:0},limit]]]) {
    await assert.rejects(ctx.callAs(alice,image,method,...args),/controller required/);
  }
  const checkpointFrame = await raw(ctx,image,'transaction_checkpoint');
  const checkpoint = image.wire.transaction_checkpoint.decodeResponse(checkpointFrame);
  const meta = await raw(ctx,image,'metadata');
  const frames = [];
  const pre = await archivePages(ctx,image,state,expected,frames);
  // Acknowledge a noncontiguous subset only after storing and reopening
  // the exact private page. ACK state is external to the financial chain.
  const sink = join(directory,label+'-sink');
  await mkdir(sink,{mode:0o700});
  const secret = await fixtureKey();
  await fixtureVault(sink,secret).create('first',pre.first);
  const saved = await fixtureVault(sink,secret).get('first');
  assert.ok(Buffer.from(pre.first).equals(Buffer.from(saved)));
  const copy = image.wire.transaction_archive.decodeResponse(saved);
  const ack = [copy.rows[2],copy.rows[0]];
  for(let i=0;i<2;++i) assert.equal(await admin('delete_synced_data',copy.state.pool,copy.state.creation,ack),true);
  const next = await admin('get_swap_record_state');
  assert.deepEqual({...next},{...state,acknowledged:2,pending:total-2});
  const post = await archivePages(ctx,image,next,expected,frames);
  assert.deepEqual(post.rows,pre.rows);
  assert.ok(Buffer.from(meta).equals(Buffer.from(await raw(ctx,image,'metadata'))));
  assert.deepEqual(await admin('transaction_checkpoint'),checkpoint);
  await pic.advanceTime(1001);
  await pic.tick(8);
  const final = await ownerViews(ctx,image,admitted);
  await checkVaults(ctx,observed.market.ledgers,final);
  assert.ok(Buffer.from(meta).equals(Buffer.from(final.frames[0])));
  const {records,tip} = await history(ctx,image,before,checkpoint);
  assert.equal(image.wire.metadata.decodeResponse(meta).records,BigInt(records.length));
  const all = [canisterId.toUint8Array(),Buffer.from(tip,'hex'),before ? Buffer.from(before.tip,'hex') :
    Buffer.alloc(32),checkpointFrame,meta,u32(total),...records,
    ...(retained?observed.cut.frames:[]),...final.frames,...observations(image,admitted,completed),...frames];
  const bytes = Buffer.concat(all.flatMap(frame=>{
    assert.ok(frame.length>0 && frame.length<=32768);
    return [u32(frame.length),frame];
  }));
  await writeFile(join(directory,label+'.bin'),bytes,{mode:0o600,flag:'wx'});
  return label+' '+records.length+' certified records, '+checkpoint.height+' cutoff, '+total+
    ' settled transactions, '+frames.length+' private pages matched across query and replicated reads.';
}
