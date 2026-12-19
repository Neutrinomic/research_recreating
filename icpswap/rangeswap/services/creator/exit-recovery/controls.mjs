// Deliberate interruptions on private test paths. No negative-case signer
// below is connected to PocketIC. Registry and ledger reads are real.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {exitJournal} from './journal.mjs';
import {exitRecovery} from './recovery.mjs';

const yes = async () => true;
const other = Principal.anonymous();
function control(config) {
  const {rootKey,owner,registryCall} = config;
  const calls = [];
  const signer = {rootKey,getPrincipal:async()=>owner,
    async update(_peer,tx) { calls.push(tx.methodName); throw Error('Transport stopped'); }};
  const change = mutate => (peer,who) => {
    const query = registryCall(peer,who);
    return async (name,...args)=>mutate(name,await query(name,...args));
  };
  return {calls,signer,change};
}

export async function beforePayment(config,expires) {
  const {sequence,journal,owner,registry,manager,rootKey,registryWire,file} = config;
  const {calls,signer,change} = control(config);
  const wallet = exitRecovery(config);
  const review = ()=>wallet.reviewWithdrawal(expires);
  await assert.rejects(wallet.start(),/exists/);
  const different = {...config,sequence:sequence+1};
  await assert.rejects(exitRecovery(different).reviewWithdrawal(expires),/sequence/);
  await assert.rejects(wallet.confirm({...await review()},signer,yes), /current exit review/);
  const decline = await review();
  assert.equal(await wallet.confirm(decline,signer,async()=>1),null);
  await assert.rejects(wallet.confirm(decline,signer,yes), /current exit review/);
  await assert.rejects(wallet.confirm(await review(),signer,async copy=>{
    copy.arg[0] ^= 1; return true;
  }), /Changed exit approval/);
  await assert.rejects(wallet.confirm(await review(),{...signer,getPrincipal:async()=>other},yes),
    /signing owner/);
  let live = 3n;
  const drift = exitRecovery({...config,ledger:()=>({icrc1_fee:async()=>live})});
  await assert.rejects(drift.confirm(await drift.reviewWithdrawal(expires),signer,async()=>{
    live = 4n; return true;
  }), /Ledger fee changed/);
  let changed = false;
  const stale = exitRecovery({...config,registryCall:change((method,row)=>{
    if (method === 'exit_status' && changed) ++row.some.revision;
    return row;
  })});
  await assert.rejects(stale.confirm(await stale.reviewWithdrawal(expires),signer,async()=>{
    changed = true; return true;
  }), /terms changed/);
  let tips = 0;
  const enrolled = exitRecovery({...config,file:file+'-race',reader:{...config.reader,
    tip:async id=>{++tips;return config.reader.tip(id);}},
    registryCall:change((method,row)=>{
      if (method === 'exit_status' && tips) ++row.some.next_sequence;
      return row;
    })});
  await assert.rejects(enrolled.start(),/next unused/);
  assert.equal(tips,1);
  assert.deepEqual(calls,[]);
  assert.equal(journal.intent(sequence),null);

  // A lost submission with no visible receipt cannot be silently retried,
  // even when a new tab sees the same sequence advertised as available.
  const path = file+'-lost.db';
  const open = create=>exitJournal({owner,registry,manager,rootKey,registryWire,file:path,create});
  const first = open(true);
  try {
    const lost = exitRecovery({...config,journal:first});
    const result = await lost.confirm(await lost.reviewWithdrawal(expires),signer,yes);
    assert.equal(result.status,'unknown');
    assert.ok(first.intent(sequence));
  } finally { first.close(); }
  const again = open(false);
  try {
    const resumed = exitRecovery({...config,journal:again});
    const status = await resumed.inspect();
    assert.deepEqual([status.status,status.sequence,status.action],['unknown',sequence,'check-receipt']);
    const unknown = await resumed.review();
    assert.deepEqual([unknown.action,unknown.saved,unknown.method],['unknown',true,null]);
    await assert.rejects(resumed.reviewWithdrawal(expires), /Unresolved submission/);
    await assert.rejects(resumed.start(),/exists/);
  } finally { again.close(); }
  assert.deepEqual(calls,['withdraw_exit']);
}

export async function beforeEvidence(config) {
  const {manager,registry,owner,journal,reader,rootKey,sequence,file,registryWire} = config;
  const before = await readFile(file,'utf8');
  const original = journal.intent(sequence);
  const {calls,signer,change} = control(config);
  const changed = patch=>exitRecovery({...config,...patch});
  assert.throws(()=>changed({rootKey:Uint8Array.of(7)}), /journal/);
  assert.throws(()=>changed({owner:other}), /identities/);
  assert.throws(()=>changed({manager:registry,registry:manager}), /journal/);
  await assert.rejects(changed({sequence:sequence+1}).review(), /checkpoint/);
  await assert.rejects(changed({file:file+'-late'}).start(), /next unused/);
  await assert.rejects(changed({reader:{...reader,tip:async()=>[]}}).review(), /certified/);
  await assert.rejects(changed({maxBlocks:1}).review(), /budget/);
  const missing = {...reader,blocks:async (peer,range)=>{
    const page = await reader.blocks(peer,range);
    return peer.toText() === manager.toText() ? page : {...page,blocks:[]};
  }};
  await assert.rejects(changed({reader:missing}).review(),/archive/);
  const fee = change((name,r)=>name === 'exit_receipt' ? {...r,fee:r.fee+1n} : r);
  await assert.rejects(changed({registryCall:fee}).review(), /conflict/);
  const balance = change((name,r)=>name === 'exit_status' ?
    {some:{...r.some,available:12n}} : r);
  await assert.rejects(changed({registryCall:balance}).review(), /reservation/);
  const noMatch = change((name,r)=>name === 'exit_receipt' ? {...r,created:r.created+1n} : r);
  const absent = await changed({file:file+'-absent',registryCall:noMatch}).review();
  assert.deepEqual([absent.action,absent.block,absent.method],['wait',null,null]);

  const legacy = exitJournal({file:file+'-legacy.db',manager,owner,registry,rootKey,registryWire,create:true});
  try {
    const finder = changed({journal:legacy,file:file+'-legacy'});
    await assert.rejects(finder.start(), /next unused/);
    const recovered = await finder.review();
    assert.deepEqual([recovered.saved,recovered.action,recovered.sequence,recovered.block],
      [false,'reconcile',sequence,5n]);
    assert.equal(legacy.intent(sequence),null);
  } finally { legacy.close(); }

  const fresh = {...config,file:file+'-genesis'};
  const wallet = exitRecovery(fresh);
  const plan = await wallet.review();
  assert.deepEqual([plan.action,plan.block],['reconcile',5n]);
  await assert.rejects(wallet.confirm({...plan},signer,yes), /current exit review/);
  assert.equal(await wallet.confirm(plan,signer,async()=>null),null);
  await assert.rejects(wallet.confirm(plan,signer,yes), /current exit review/);
  await assert.rejects(wallet.confirm(await wallet.review(),signer,async copy=>{
    copy.block = 0n; return true;
  }), /Changed exit approval/);
  await assert.rejects(wallet.confirm(await wallet.review(),{...signer,rootKey:Uint8Array.of(0)},yes),
    /signing network/);
  let connected = owner;
  const swapped = exitRecovery({...fresh,connected:()=>connected});
  await assert.rejects(swapped.confirm(await swapped.review(),signer,async()=>{
    connected = other; return true;
  }), /session changed/);
  await assert.rejects(wallet.confirm(await wallet.review(),signer,async()=>{
    wallet.invalidate(); return true;
  }), /session changed/);
  let stale = false;
  const switched = exitRecovery({...fresh,registryCall:change((name,r)=>
    stale && name === 'exit_receipt' ? {...r,created:r.created+1n} : r)});
  await assert.rejects(switched.confirm(await switched.review(),signer,async()=>{
    stale = true; return true;
  }), /receipt changed/);
  assert.deepEqual(calls,[]);

  // Both sessions approved revision zero. The first call can disappear,
  // but the second prompt must expire before attempting an update.
  const second = exitRecovery(fresh), earlier = await second.review();
  const waiting = await wallet.confirm(await wallet.review(),signer,yes);
  assert.deepEqual([waiting.status,waiting.accepted,waiting.reply],['pending',false,null]);
  await assert.rejects(second.confirm(earlier,signer,yes), /review changed/);
  const retry = await second.review();
  assert.equal(retry.evidenceRevision,1);
  assert.deepEqual(calls,['reconcile_exit']);

  // A positive RPC return cannot stand in for the actual paid receipt.
  const positive = {...signer,async update(){
    return {reply:registryWire.reconcile_exit.encodeResponse(true)};
  }};
  const held = await second.confirm(retry,positive,yes);
  assert.deepEqual([held.status,held.accepted,held.reply],['pending',false,true]);
  let wrong = false;
  const mismatch = exitRecovery({...fresh,registryCall:change((name,r)=>
    wrong && name === 'exit_receipt' ? {...r,state:2,resolved:r.created,block:{some:0n}} : r)});
  const bad = await mismatch.confirm(await mismatch.review(),{...positive,async update(){
    wrong = true;
    return positive.update();
  }},yes);
  assert.deepEqual([bad.status,bad.accepted,bad.block],['uncertain',false,null]);
  const reopened = await mismatch.review();
  assert.deepEqual([reopened.action,reopened.receipt,reopened.block],['uncertain',null,null]);
  assert.equal(await readFile(file,'utf8'),before);
  assert.deepEqual(journal.intent(sequence),original);
}
