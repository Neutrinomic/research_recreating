// Fresh local canisters. No records, certificates or private accounts written to disk.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {market, pulse, started} from './automation.mjs';
import {bob, intent, named, waitFor} from './rehearse.mjs';
import {certifiedTip, decoder, pageVerifier} from '../services/backup/verify.mjs';
export {args} from './chunked.mjs';

const some = value => ({some:value});
const bytes = value => Buffer.from(value);
const hex = value => bytes(value).toString('hex');

async function audit(ctx, entries, tip) {
  const {pic, canisterId:source, baseline:image, sender} = ctx;
  const raw = async (name,...args) => {
    const m=image.wire[name];
    assert.equal(m.mode,'query');
    return pic.queryCall({sender,canisterId:source,method:m.methodName,arg:m.encodeRequest(args)});
  };
  const rootKey=Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(source)));
  const decode=decoder(image);
  const proof=await certifiedTip({rootKey,source,decode},await raw('certified_tip'),Math.floor(await pic.getTime()));
  assert.equal(proof.revision,entries.length);
  assert.equal(proof.tip,hex(tip));
  const check=pageVerifier(image,source,decode);
  let parent=bytes(tip);
  for(let i=entries.length-1;i>=0;i--) {
    const e=entries[i];
    assert.equal(e.index,BigInt(i));
    assert.equal(hex(e.hash),hex(parent));
    const page=await raw('history_page',e.index,1);
    const c=decode('history_page',page).ok.blocks[0].block.header.context;
    assert.equal(e.committed_at_ns,c.committed_at_ns);
    parent=check(page,entries.length,i,i+1,parent);
  }
  assert.equal(parent,null);
}

export async function seed(ctx) {
  const {pic,sender,canisterId,baseline}=ctx;
  const call=(who,...args)=>ctx.callAs(who,baseline,'debug_log',...args);
  const read=(...args)=>call(sender,...args);
  const empty=(await read(null,null,8)).ok;
  assert.equal(empty.revision,0n);
  assert.deepEqual(empty.entries,[]);
  assert.equal(empty.next,null);
  for (const limit of [0,9,255]) assert.equal((await read(null,null,limit)).err.tag,'InvalidPage');
  const f=await market(ctx,false);
  await started(f);
  await pulse(pic);
  await waitFor(pic,f.desk,4n);
  // A refused ledger call is a committed diagnostic event. An invalid
  // request rejected before admission must leave no invented event.
  const {admin,taker,left,right,expires}=f;
  await right.mint(bob,100n+2n*right.fee);
  await right.approve(bob,100n+right.fee);
  await right.fault(1);
  const request=intent(3,4,100n,{expires,zero_for_one:false,fee0:left.fee,fee1:right.fee});
  assert.equal(await taker('submit',request),0);
  assert.equal((await waitFor(pic,taker,3n)).funding.state,5);
  const before=(await admin('metadata')).records;
  assert.notEqual(await taker('submit',{...request,id:4n,amount:0n}),0);
  assert.equal((await admin('metadata')).records,before);

  const auditor=named('diagnostic-auditor');
  assert.equal(await admin('set_access',auditor.toUint8Array(),3),true);
  for(const who of [Principal.anonymous(),bob,auditor])
    await assert.rejects(call(who,null,null,8),/controller required/);
  const members=controllers=>pic.updateCanisterSettings({sender,canisterId,controllers});
  let cursor;
  await members([sender,auditor]);
  try { cursor=(await call(auditor,null,null,1)).ok.next; }
  finally { await members([sender]); }
  assert.ok(cursor.some);
  await assert.rejects(call(auditor,null,cursor,1),/controller required/);
  assert.equal((await read(null,some({...cursor.some,offset:0}),8)).err.tag,'InvalidPage');
  assert.equal((await read(null,some({...cursor.some,offset:65535}),8)).err.tag,'InvalidPage');
  assert.equal((await read(some(1),cursor,8)).err.tag,'InvalidPage');
  const badHash=Array(32).fill(0);
  assert.equal((await read(null,some({...cursor.some,tip:badHash}),8)).err.tag,'Stale');
  assert.equal((await read(null,some({...cursor.some,previous:badHash}),8)).err.tag,'Unavailable');
  assert.equal(await admin('set_mode',1),true);
  assert.equal((await read(null,cursor,8)).err.tag,'Stale');
  await pulse(pic);

  const meta=await admin('metadata');
  const first=(await read(null,null,8)).ok;
  assert.equal(first.entries.length,8);
  assert.equal(first.revision,meta.records);
  assert.equal(first.window,Number(meta.records));
  assert.equal(hex(first.pool),hex(canisterId.toUint8Array()));
  const entries=[...first.entries];
  for(let next=first.next;next;) {
    assert.equal(next.some.offset,entries.length);
    const page=(await read(null,next,3)).ok;
    assert.equal(page.revision,first.revision);
    assert.deepEqual(page.tip,first.tip);
    assert.ok(page.entries.length>0 && page.entries.length<=3);
    entries.push(...page.entries);
    assert.ok(entries.length<=first.window);
    next=page.next;
  }
  assert.equal(entries.length,first.window);
  assert.deepEqual((await read(some(65535),null,8)).ok,first);
  assert.deepEqual((await read(some(0),null,8)).ok.entries,[]);
  assert.deepEqual((await read(some(3),null,8)).ok.entries,entries.slice(-3));
  assert.equal(entries.at(-1).tag,'mode');
  assert.ok(entries.some(e=>e.tag==='order_started'));
  assert.ok(entries.some(e=>e.tag==='order_executed' && e.position?.some===1n && e.order?.some===1n));
  assert.ok(entries.some(e=>e.tag==='receipt_recorded' && e.leg?.some===2 &&
    e.request?.some===4n && e.ledger_block && e.leg_state_at_revision?.some===4));
  const refusal=entries.find(e=>e.tag==='transfer_refused');
  assert.equal(refusal.request.some,3n);
  assert.equal(refusal.leg.some,0);
  assert.equal(refusal.decision_at_revision.some,4);
  assert.equal(refusal.leg_state_at_revision.some,5);
  assert.equal(refusal.ledger_block,null);
  assert.ok(entries.some(e=>e.tag==='send_recorded' && e.slot?.some===refusal.slot.some));
  for (const row of entries) {
    for(const key of ['owner','subaccount','args','memo','payload','actor','receiver','amount'])
      assert.equal(Object.hasOwn(row,key),false);
  }
  await audit(ctx,entries,first.tip.some);
  assert.deepEqual(await admin('metadata'),meta);
  return 'Controller diagnostics matched every original record through the certified tip, with refusal, payout, order execution, revocation and stale-cursor checks.';
}
