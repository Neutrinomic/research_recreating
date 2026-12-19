// Run against the same pending registry row before its real reconciliation.
// Only the disposable negative cases use separate private checkpoint files.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {creatorJournal} from './journal.mjs';
import {creatorRecovery} from './recovery.mjs';

export async function checkRecovery(config) {
  const {manager,registry,owner,registryCall,journal,reader,rootKey,id,file} = config;
  const before = await readFile(file,'utf8');
  const original = journal.intent(id);
  const read = registryCall(registry,owner);
  const pending = await read('operation',id);
  assert.equal(pending.state,1);
  const other = Principal.anonymous();
  let sends = 0;
  const signer = {rootKey,getPrincipal:async()=>owner,update:async()=>{++sends;}};
  const yes = async () => true;
  const changed = patch => creatorRecovery({...config,...patch});
  const change = mutate => (service,who) => {
    const query = registryCall(service,who);
    return async (name,...args)=>mutate(name,await query(name,...args));
  };
  assert.throws(()=>changed({rootKey:Uint8Array.of(7)}), /journal/);
  assert.throws(()=>changed({owner:other}), /identities/);
  assert.throws(()=>changed({manager:registry,registry:manager}), /journal/);
  await assert.rejects(changed({id:id+1n}).review(), /checkpoint/);
  await assert.rejects(changed({file:file+'-late'}).start(), /next unused/);
  await assert.rejects(changed({reader:{...reader,tip:async()=>[]}}).review(), /certified/);
  await assert.rejects(changed({maxBlocks:1}).review(), /budget/);
  const missing = {...reader,blocks:async (peer,range)=>{
    const page = await reader.blocks(peer,range);
    return peer.toText() === manager.toText() ? page : {...page,blocks:[]};
  }};
  await assert.rejects(changed({reader:missing}).review(),/archive/);
  const changedFee = change((name,r)=>name === 'operation' ? {...r,fee:r.fee+1n} : r);
  await assert.rejects(changed({registryCall:changedFee}).review(), /conflict/);
  const changedTicket = change((name,r)=>name === 'operation' ? {...r,ticket:r.ticket+1n} : r);
  const absent = await changed({file:file+'-ticket',registryCall:changedTicket}).review();
  assert.deepEqual([absent.action,absent.block,absent.method],['wait',null,null]);

  // A legacy user with no local record can recover an admitted request.
  // Such a wallet must inspect to genesis and may never anchor after sending.
  const legacy = creatorJournal({file:file+'-legacy.db',manager,owner,registry,rootKey,create:true});
  try {
    const finder = changed({journal:legacy,file:file+'-legacy'});
    await assert.rejects(finder.start(), /next unused/);
    const recovered = await finder.review();
    assert.deepEqual([recovered.saved,recovered.action,recovered.ticket,recovered.block],
      [false,'reconcile',pending.ticket,5n]);
    assert.deepEqual(legacy.page(),{items:[],next:null});
  } finally { legacy.close(); }

  const fresh = {...config,file:file+'-genesis'};
  const wallet = creatorRecovery(fresh);
  const plan = await wallet.review();
  assert.deepEqual([plan.action,plan.block],['reconcile',5n]);
  await assert.rejects(wallet.confirm({...plan},signer,yes), /current creator review/);
  assert.equal(await wallet.confirm(plan,signer,async()=>null),null);
  await assert.rejects(wallet.confirm(plan,signer,yes), /current creator review/);
  await assert.rejects(wallet.confirm(await wallet.review(),signer,async copy=>{
    copy.block = 0n; return true;
  }), /Changed creator approval/);
  await assert.rejects(wallet.confirm(await wallet.review(),{...signer,rootKey:Uint8Array.of(0)},yes),
    /signing network/);
  let connected = owner;
  const swapped = creatorRecovery({...fresh,connected:()=>connected});
  await assert.rejects(swapped.confirm(await swapped.review(),signer,async()=>{
    connected = other; return true;
  }), /session changed/);
  const interrupt = await wallet.review();
  await assert.rejects(wallet.confirm(interrupt,signer,async()=>{
    wallet.invalidate(); return true;
  }), /session changed/);
  let stale = false;
  const switched = creatorRecovery({...fresh,registryCall:change((name,r)=>
    stale && name === 'operation' ? {...r,ticket:r.ticket+1n} : r)});
  await assert.rejects(switched.confirm(await switched.review(),signer,async()=>{
    stale = true; return true;
  }), /receipt changed/);
  assert.equal(sends,0);
  // One wallet transport drops the call before delivering it to the registry.
  // It cannot know whether the request ran until it rereads the owner state.
  let attempts = 0;
  const lost = {...signer,async update() { ++attempts; throw Error('Transport stopped'); }};
  const pendingPlan = await wallet.review();
  const waiting = await wallet.confirm(pendingPlan,lost,yes);
  assert.deepEqual([waiting.state,waiting.accepted,waiting.block,waiting.reply],
    ['pending',false,null,null]);
  await assert.rejects(wallet.confirm(pendingPlan,lost,yes), /current creator review/);
  const retry = await creatorRecovery(fresh).review();
  assert.equal(retry.revision,1);
  assert.equal(retry.block,5n);
  assert.equal(attempts,1);
  assert.equal(await readFile(file,'utf8'),before);
  assert.deepEqual(journal.intent(id),original);
  assert.deepEqual(await read('operation',id),pending);
}
