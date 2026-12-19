import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {hashValue} from '@icp-sdk/core/agent';
import {Principal} from '@icp-sdk/core/principal';
import * as registryWire from '../../../target/reg14-strict/final/build/registry.wire.ts';
import {exitClient} from '../exit12/client.mjs';
import {exitJournal} from './journal.mjs';

const MAX = (1n<<64n)-1n, SECOND = 1_000_000_000n, now = MAX-120n*SECOND;
const canister = byte=>Principal.fromUint8Array(Uint8Array.of(byte,1));
const registry = canister(11), manager = canister(12);
const owner = Principal.selfAuthenticating(Uint8Array.of(13));
const rootKey = new TextEncoder().encode('local-exit-journal-network');
const scope = {registry,owner,manager,rootKey,registryWire};
const key = n=>[registry.toText(),owner.toText(),'withdraw-exit',n].join('/');
const open = (file,create=false)=>exitJournal({...scope,file,create});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'creator-exit-'));
  const file = join(dir,'exit.db'), handles = [];
  function connect(create=false) {
    const journal = open(file,create);
    handles.push(journal);
    return journal;
  }
  t.after(()=>{
    handles.forEach(h=>h.close());
    rmSync(dir,{recursive:true,force:true});
  });
  return {dir,file,connect,journal:connect(true)};
}

function empty(code) {
  const anonymous = Principal.anonymous().toUint8Array();
  return {code,owner:anonymous,ledger:anonymous,sequence:0,gross:0n,fee:0n,revision:0,
    anchor:0n,created:0n,expires:0n,resolved:0n,block:null,state:0};
}

// Use the original client with the generated V5 codec and a scripted local
// registry. The very last ordinary ID exceeds SQLite's signed integer range.
function wallet(journal,sequence=1,overrides={}) {
  const delay = seq=>SECOND*(seq===1 ? 60n : seq<=16 ? 900n : 86400n);
  const time = overrides.time ?? now, anchor = time-delay(sequence);
  const reserved = Math.max(17-sequence,0), shared = Math.min(5600,5617-sequence);
  const terms = {owner:owner.toUint8Array(),ledger:manager.toUint8Array(),code:0,
    anchor,fee:3n,revision:65535};
  const status = {...terms,available:MAX,high:MAX,pending:0,rights:0,remaining:0,next_sequence:sequence,
    protected:reserved,shared,allowance:reserved+shared,retry_after:time,now:time};
  const row = {...terms,gross:MAX,sequence,created:time,expires:time+120n*SECOND,state:1,resolved:0n,block:null};
  const previous = overrides.previous ?? {...row,sequence:sequence-1,state:3,created:anchor,anchor:anchor-delay(sequence-1),
    expires:anchor+SECOND,resolved:anchor};
  const calls = [];
  const client = exitClient({...scope,journal,connected:()=>owner,now:async()=>time,
    ledger:()=>({icrc1_fee:async()=>overrides.fee??3n}),
    registryCall:()=>async(method,...args)=>{
      if (method==='exit_status') return {some:status};
      if (method==='operation') return {id:MAX,kind:3,created:anchor,code:0,
        state:3,amount:MAX,block:null};
      if (method==='exit_receipt') return args[0]===sequence-1 ? previous : overrides.receipt??empty(8);
      calls.push([method,...args]);
      if (overrides.submit) return overrides.submit(row);
      throw Error('Lost exit response');
    },
  });
  return {client,calls,row,review:(expires=row.expires)=>client.review({action:'withdraw',expires})};
}

if (workerData?.exitWriter) {
  const {file,plan} = workerData;
  const store = open(file);
  parentPort.postMessage('ready');
  parentPort.once('message',()=>{
    parentPort.postMessage(store.insert(key(plan.sequence),plan));
    // Both workers exit without sending. The winning intent must survive.
  });
} else {

for (const sequence of [1,16,17,5616]) {
  test('lost withdrawal for sequence '+sequence+' survives restart without another send',async t=>{
    const {journal,connect} = setup(t);
    const fresh = wallet(journal,sequence);
    const plan = await fresh.review();
    assert.deepEqual([plan.high,plan.gross,plan.net,plan.expires],[MAX,MAX,MAX-3n,MAX]);
    assert.equal((await fresh.client.confirm(plan)).status,'unknown');
    assert.equal(fresh.calls.length,1);
    assert.deepEqual([...registryWire.withdraw_exit.encodeRequest(fresh.calls[0].slice(1))],plan.arg);
    journal.close();
    const other = connect(), restored = other.intent(sequence);
    assert.deepEqual(restored,plan);
    assert.deepEqual(other.read(key(sequence)),plan);
    assert.ok([restored,restored.quota,restored.arg].every(Object.isFrozen));
    assert.equal(other.discard(key(sequence),plan),false);
    const options = {}, reopened = wallet(other,sequence,options);
    assert.equal((await reopened.client.resume(sequence)).status,'unknown');
    await assert.rejects(reopened.review(),/Unresolved submission/);
    await assert.rejects(reopened.client.confirm(restored),/unmodified approval/);
    options.receipt = {...fresh.row,gross:MAX-1n};
    await assert.rejects(reopened.client.resume(sequence),/terms conflict/);
    options.receipt = fresh.row;
    const proof = await reopened.client.review({action:'reconcile',sequence,block:0n});
    options.submit = ()=>{
      options.receipt = {...fresh.row,state:2,resolved:now+1n,block:{some:0n}};
      return true;
    };
    const settled = await reopened.client.confirm(proof);
    assert.deepEqual([settled.status,settled.block,settled.evidenceAccepted],['paid',0n,true]);
    assert.deepEqual(reopened.calls,[['reconcile_exit',sequence,{some:0n}]]);
    assert.deepEqual(other.intent(sequence),plan);
  });
}

test('only pre-send cancellation or a definitive empty rejection frees the sequence',async t=>{
  const {journal,connect} = setup(t);
  const options = {};
  const stale = wallet({...journal,insert(k,p) {
    const ok = journal.insert(k,p);
    options.fee = 4n;
    return ok;
  }},1,options);
  await assert.rejects(stale.client.confirm(await stale.review()),/fee changed/);
  assert.deepEqual(stale.calls,[]);
  assert.equal(connect().intent(1),null);
  options.fee = 3n;
  options.submit = ()=>empty(2);
  const fresh = wallet(journal,1,options);
  assert.equal((await fresh.client.confirm(await fresh.review())).status,'rejected');
  assert.equal(connect().intent(1),null);
  options.submit = ()=>({...empty(2),sequence:1});
  const plan = await fresh.review();
  await assert.rejects(fresh.client.confirm(plan),/Inconsistent/);
  assert.deepEqual(connect().intent(1),plan);
});

test('admitted refusal remains an independent intent on the next protected attempt',async t=>{
  const {journal,connect} = setup(t);
  const first = wallet(journal,1,{time:now-900n*SECOND,submit:row=>({...row,state:3,resolved:row.created})});
  const plan = await first.review();
  assert.equal((await first.client.confirm(plan)).status,'refused');
  const next = wallet(connect(),2,{previous:{...first.row,state:3,resolved:first.row.created}});
  const later = await next.review();
  assert.equal((await next.client.confirm(later)).status,'unknown');
  assert.deepEqual([journal.intent(1),journal.intent(2)],[plan,later]);
});

test('competing prompts from separate connections submit once',async t=>{
  const {journal,connect} = setup(t);
  const a = wallet(journal), b = wallet(connect());
  const [x,y] = await Promise.all([a.review(),b.review(MAX-1n)]);
  const results = await Promise.allSettled([a.client.confirm(x),b.client.confirm(y)]);
  assert.equal(results.filter(r=>r.value?.status==='unknown').length,1);
  assert.match(results.find(r=>r.status==='rejected').reason.message,/already submitted/);
  assert.equal(a.calls.length+b.calls.length,1);
  assert.deepEqual(connect().intent(1),a.calls.length ? x : y);
});

test('independent writers serialize creation and keep the interrupted winner',async t=>{
  const {file,journal,connect} = setup(t);
  const plans = await Promise.all([wallet(journal).review(),wallet(journal).review(MAX-1n)]);
  journal.close();
  const workers = plans.map(plan=>new Worker(new URL(import.meta.url),{workerData:{exitWriter:true,file,plan}}));
  t.after(()=>Promise.all(workers.map(w=>w.terminate())));
  const exits = workers.map(w=>once(w,'exit'));
  assert.deepEqual(await Promise.all(workers.map(w=>once(w,'message'))),[['ready'],['ready']]);
  const replies = workers.map(w=>once(w,'message'));
  workers.forEach(w=>w.postMessage('start'));
  const wins = (await Promise.all(replies)).flat();
  assert.equal(wins.filter(Boolean).length,1);
  assert.deepEqual(await Promise.all(exits),[[0],[0]]);
  assert.deepEqual(connect().intent(1),plans[wins.indexOf(true)]);
});

test('an earlier writer cannot discard an identical later prompt',async t=>{
  const {journal,connect} = setup(t);
  const a = await wallet(journal).review(), b = structuredClone(a);
  const other = connect();
  assert.equal(journal.insert(key(1),a),true);
  assert.equal(other.discard(key(1),a),false);
  assert.equal(journal.discard(key(1),b),false);
  assert.equal(journal.discard(key(2),a),false);
  assert.equal(journal.discard(key(1),a),true);
  assert.equal(journal.insert(key(1),a),false);
  assert.equal(other.insert(key(1),b),true);
  assert.equal(journal.discard(key(1),a),false);
  b.arg[0] ^= 1;
  assert.equal(other.discard(key(1),b),false);
  assert.deepEqual(journal.intent(1),a);
});

test('ordinary keys, changed bytes, contradictory displays and unknown fields cannot be saved',async t=>{
  const {journal} = setup(t);
  const plan = await wallet(journal,17).review();
  const ordinary = [registry.toText(),owner.toText(),17].join('/');
  for (const k of [ordinary,key(0),key(5617),key('017'),key('17.0'),key('17 '),key('1/7')]) {
    assert.throws(()=>journal.read(k));
    assert.throws(()=>journal.insert(k,plan));
  }
  for (const n of [0,5617,1n,'1',1.5]) assert.throws(()=>journal.intent(n));
  const args = registryWire.withdraw_exit.decodeRequest(Uint8Array.from(plan.arg));
  const changed = (i,value)=>[...registryWire.withdraw_exit.encodeRequest(args.with(i,value))];
  for (const patch of [
    {owner:manager.toText()},{registry:manager.toText()},{ledger:owner.toText()},
    {method:'reconcile_exit'},{destination:manager.toText()},{sequence:18},{high:0n},{high:MAX+1n},
    {gross:MAX-1n},{net:MAX-2n},{fee:4n},{revision:0},{anchor:13n},{retryAfter:now-1n},{expires:MAX-1n},
    {quota:{protected:1,shared:5600,remaining:5601}},{quota:{protected:0,shared:0,remaining:0}},
    {arg:[]},{arg:plan.arg.slice(1)},{arg:[...plan.arg,0]},{arg:changed(0,manager.toUint8Array())},
    {arg:changed(1,18)},{arg:changed(2,owner.toUint8Array())},{arg:changed(3,3n)},
    {arg:changed(4,4n)},{arg:changed(5,0)},{arg:changed(7,now)},{unexpected:'do not persist'},
  ]) assert.throws(()=>journal.insert(key(17),{...plan,...patch}));
  assert.equal(journal.intent(17),null);
});

test('a private journal binds the network and original identities across reconnects',t=>{
  const {file,dir,journal} = setup(t);
  assert.deepEqual(journal.scope,{owner:owner.toText(),manager:manager.toText(),registry:registry.toText(),
    network:Buffer.from(hashValue(rootKey)).toString('hex')});
  assert.ok(Object.isFrozen(journal.scope));
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(readFileSync(file).includes(rootKey),false);
  for (const patch of [{owner:canister(1)},{manager:canister(2)},{registry:canister(3)},
    {rootKey:Uint8Array.of(2)},{registryWire:{withdraw_exit:registryWire.reconcile_exit}},
    {rootKey:null},{owner:Principal.anonymous()},{registry:manager}]) {
    assert.throws(()=>exitJournal({...scope,file,...patch}));
  }
  assert.throws(()=>open(file,true),{code:'EEXIST'});
  assert.throws(()=>open(file+'.absent'),{code:'ENOENT'});
  chmodSync(dir,0o755);
  assert.throws(()=>journal.intent(1),/private/);
  chmodSync(dir,0o700);
  symlinkSync(file,file+'.alias');
  assert.throws(()=>open(file+'.alias'),/private/);
  symlinkSync(file,file+'-journal');
  assert.throws(()=>journal.intent(1),/side file/);
  rmSync(file+'-journal');
  linkSync(file,file+'.link');
  assert.throws(()=>open(file),/private/);
  rmSync(file+'.link');
  chmodSync(file,0o640);
  assert.throws(()=>open(file),/private/);
  journal.close();
  assert.throws(()=>journal.intent(1),/closed/);
});

test('an interrupted database transaction restores both the record and entry count',async t=>{
  const {journal,file,connect} = setup(t);
  const plan = await wallet(journal).review();
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON exit_profile BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    assert.throws(()=>journal.insert(key(1),plan),/interrupted/);
    assert.equal(connect().intent(1),null);
    db.exec('DROP TRIGGER interrupt');
    assert.equal(journal.insert(key(1),plan),true);
    db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON exit_profile BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    assert.throws(()=>journal.discard(key(1),plan),/interrupted/);
    assert.deepEqual(connect().intent(1),plan);
  } finally {db.close();}
});

test('damaged or missing rows cannot appear as a fresh review after restart',async t=>{
  const {journal,file,connect} = setup(t);
  const plan = await wallet(journal).review();
  assert.equal(journal.insert(key(1),plan),true);
  const db = new DatabaseSync(file);
  try {
    db.exec('UPDATE exit_intents SET arg=zeroblob(4)');
    assert.throws(()=>connect().intent(1),/Damaged/);
    assert.throws(()=>journal.discard(key(1),plan),/Damaged/);
    db.exec('DELETE FROM exit_intents');
    assert.throws(()=>journal.intent(1),/Incomplete/);
    assert.throws(()=>connect(),/Incomplete/);
  } finally {db.close();}
});

}
