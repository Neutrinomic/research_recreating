// Read the actual pending rows and intentionally interrupt the client at
// each boundary. No negative-case signing adapter is connected to PocketIC.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {revenueRecovery} from './recovery.mjs';

export async function controls(config,block) {
  const {kind,rootKey,query,file,authority,reader,ledger,wire} = config;
  const treasury = kind==='treasury';
  const base = {...config,file:file+'-test'};
  const wallet = patch=>revenueRecovery({...base,...patch});
  const change = mutate => (service,actor)=>{
    const read = query(service,actor);
    return async (name,...args)=>mutate(name,await read(name,...args));
  };
  const yes = async()=>true;
  const other = Principal.anonymous();
  let calls = 0;
  const signer = {rootKey,getPrincipal:async()=>authority,
    async update(){++calls;throw Error('Local send interrupted');}};
  const current = wallet();
  await assert.rejects(current.start(),/before a payment/);
  const review = await current.review();
  assert.deepEqual([review.action,review.block],['reconcile',block]);
  const before = await readFile(base.file,'utf8');
  assert.throws(()=>wallet({authority:other}),/identity/);
  assert.throws(()=>wallet({service:ledger}),/identities/);
  assert.throws(()=>wallet({gross:3n}),/command or amount/);
  const opposite = treasury ? 'confirm_transfer' : 'reconcile_surplus';
  assert.throws(()=>wallet({wire:{...wire,[review.method]:{...wire[review.method],methodName:opposite}}}),
    /evidence codec/);
  await assert.rejects(wallet({id:2n}).review(),/checkpoint/);
  await assert.rejects(wallet({rootKey:Uint8Array.of(42)}).review(),/checkpoint/);
  await assert.rejects(wallet({file:file+'-gross',gross:config.gross+1n}).review(),
    /Wrong treasury payment|Wrong receiver transfer/);
  await assert.rejects(wallet({file:file+'-tip',reader:{...reader,tip:async()=>[]}}).review(),/certified/);
  await assert.rejects(wallet({file:file+'-short',maxBlocks:1}).review(),/budget/);
  const missing = {...reader,blocks:async (peer,range)=>{
    const response = await reader.blocks(peer,range);
    return peer.toText() === ledger.toText() ? response : {...response,blocks:[]};
  }};
  await assert.rejects(wallet({file:file+'-archive',reader:missing}).review(),/archive/);
  const changedTime = change((name,r)=>{
    if (name==='treasury_status') r.some.time++;
    if (name==='status') r.active.sent_at++;
    return r;
  });
  const held = await wallet({file:file+'-different',query:changedTime}).review();
  assert.deepEqual([held.action,held.block,held.method],['wait',null,null]);
  await assert.rejects(wallet({query:changedTime}).review(),/Original transfer changed/);
  const denied = change((name,r)=>{
    if (name==='metadata') r.governance=other.toUint8Array();
    if (name==='info') r.controller=false;
    return r;
  });
  await assert.rejects(wallet({query:denied}).review(),/governance|controller/);
  assert.equal(await readFile(base.file,'utf8'),before);

  await assert.rejects(current.confirm({...review},signer,yes), /current revenue/);
  assert.equal(await current.confirm(review,signer,async()=>1),null);
  await assert.rejects(current.confirm(review,signer,yes), /current revenue/);
  await assert.rejects(current.confirm(await current.review(),signer,async copy=>{
    copy.arg[0] ^= 1; return true;
  }), /Changed revenue approval/);
  await assert.rejects(current.confirm(await current.review(),{...signer,rootKey:Uint8Array.of(7)},yes),
    /signing network/);
  await assert.rejects(current.confirm(await current.review(),{...signer,getPrincipal:async()=>other},yes),
    /signing authority/);
  let actor = authority;
  const switched = wallet({connected:()=>actor});
  await assert.rejects(switched.confirm(await switched.review(),signer,async()=>{
    actor = other; return true;
  }), /session changed/);
  let allowed = true;
  const revoked = wallet({query:(...args)=>(...call)=>(allowed?query:denied)(...args)(...call)});
  await assert.rejects(revoked.confirm(await revoked.review(),signer,async()=>{
    allowed = false; return true;
  }),/governance|controller/);
  assert.equal(calls,0);
  // Two sessions share the same file. A lost send consumes its review.
  const second = wallet(), stale = await second.review();
  const waiting = await current.confirm(await current.review(),signer,yes);
  assert.deepEqual([waiting.accepted,waiting.status,waiting.reply],[false,'pending',null]);
  await assert.rejects(second.confirm(stale,signer,yes), /review changed/);
  assert.equal(calls,1);
  const retry = await second.review();
  assert.equal(retry.revision,1);
  const positive = {...signer,async update(){
    return {reply:wire[review.method].encodeResponse(true)};
  }};
  const pending = await second.confirm(retry,positive,yes);
  assert.deepEqual([pending.accepted,pending.status,pending.reply],[false,'pending',true]);

  let paid = false, original;
  const inconsistent = wallet({query:change((name,r)=>{
    if (name==='status') {
      original = r.active;
      if (paid) r.completed=1n;
    }
    if (paid && name==='logs') return [{...original,stage:6,wallet_ok:true,wallet_block:0n,
      paid:original.sent_amount,completed:original.sent_at,code:0}];
    if (paid && name==='treasury_status') {
      r.some.state=2;
      r.some.block={some:0n};
    }
    return r;
  })});
  const mismatch = await inconsistent.confirm(await inconsistent.review(),{...signer,async update(){
    paid=true; return positive.update();
  }},yes);
  assert.deepEqual([mismatch.accepted,mismatch.status,mismatch.block],[false,'uncertain',null]);
  const reopened = await inconsistent.review();
  assert.deepEqual([reopened.action,reopened.block,reopened.method],['uncertain',null,null]);
}
