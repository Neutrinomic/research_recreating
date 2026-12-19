import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {once} from 'node:events';
import {hashValue} from '@icp-sdk/core/agent';
import {Principal} from '@icp-sdk/core/principal';
import {creatorClient} from '../pricing/client.mjs';
import {creatorJournal} from './journal.mjs';

const MAX = (1n << 64n) - 1n, BIG = 1n << 140n;
const canister = byte => Principal.fromUint8Array(Uint8Array.of(byte,1));
const owner = Principal.selfAuthenticating(Uint8Array.of(9));
const registry = canister(2), manager = canister(3);
const rootKey = new TextEncoder().encode('private-test-network-material');
const scope = {owner,registry,manager,rootKey};
const [quote,base] = [manager,canister(4)].sort((a,b)=>a.toText()<b.toText()?-1:1);
const key = id => [registry.toText(),owner.toText(),id].join('/');
const open = (file,create=false) => creatorJournal({...scope,file,create});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'creator-journal-'));
  const file = join(dir,'creator.db');
  const handles = [];
  function connect(create=false) {
    const handle = open(file,create);
    handles.push(handle);
    return handle;
  }
  t.after(()=>{
    for (const handle of handles) handle.close();
    rmSync(dir,{recursive:true,force:true});
  });
  return {file,dir,connect,journal:connect(true)};
}

// Exercise the same frozen plans inserted by the guarded pricing client.
// A lost response deliberately leaves both the registry and ledger unread.
function wallet(journal,action,options={}) {
  const matching = ['return','create'].includes(action) || !!options.matching;
  const high = options.high ?? (matching ? 1n : 0n);
  const available = options.balance ?? (action === 'fund' ? 0n : 12n);
  const expires = MAX;
  const sub = new Uint8Array(32);
  sub[0] = owner.toUint8Array().length;
  sub.set(owner.toUint8Array(),1);
  const methods = ['metadata','wallet','operation','operations','get_pool','pool_by_creation',
    'token_fee','growth_capacity','growth_review','passcodes','creations'];
  const registryWire = Object.fromEntries(methods.map(m=>[m,{mode:'query'}]));
  const calls = [];
  const client = creatorClient({
    owner,registry,manager,journal,registryWire,
    base:{ledger:base,decimals:8},quote:{ledger:quote,decimals:8},
    feePpm:3000,quotePerBase:'0.25',poolHash:'01'.repeat(32),
    connected:()=>owner,now:async()=>MAX-1000n,
    registryCall:()=>async(method,...args)=>{
      switch (method) {
        case 'metadata':return {ledger:manager.toUint8Array(),price:12n,fee:2n,ready:true,enabled:true,
          available:1,admissions:1,changes:2,hash:Array(32).fill(1)};
        case 'wallet':return {high,available,subaccount:sub};
        case 'growth_review':return {some:{records:5n,admissions:1,high,matching,rights:Number(matching),
          pending:0,funding:false}};
        case 'growth_capacity':return {records:5n,owners:1,row_limit:100,owner_limit:12,pool_limit:12,
          rights_limit:12,ordinary_limit:80,ordinary_remaining:options.terminal ? 0 : 79,
          rights:Number(matching),exit_limit:4,exit_attempts:options.terminal ? 1 : 4};
        case 'get_pool':return null;
        case 'token_fee':return {some:2n};
        case 'operation':return matching && args[0]===1n
          ? {id:1n,ticket:101n,kind:4,amount:6n,code:0,state:4,tier:3000,fee:0n,sqrt:[0n,0n,0n],
            ledger0:quote.toUint8Array(),ledger1:base.toUint8Array()}
          : {code:8};
        default:
          calls.push([method,...args]);
          if (options.submit) return options.submit();
          throw Error('Lost registry response');
      }
    },
    ledger:()=>({
      icrc1_decimals:async()=>options.decimals??8,icrc1_fee:async()=>2n,
      icrc1_balance_of:async()=>BIG,icrc2_allowance:async()=>({allowance:BIG+1n,expires_at:[MAX]}),
    }),
  });
  const review = ()=>client.review({action,expires,via:options.via??'pull',gross:available,issuance:1n});
  return {client,review,calls};
}

if (workerData?.creatorWriter) {
  const {file,plan} = workerData;
  const journal = open(file);
  parentPort.postMessage('ready');
  parentPort.once('message',()=>{
    parentPort.postMessage(journal.insert(key(plan.id),plan));
    // The durable insert must survive a writer exiting before submission.
  });
} else {

for (const [action,via,kind] of [
  ['fund','stage',1],['fund','pull',2],['withdraw',null,3],['issue',null,4],
  ['return',null,5],['create',null,6],
]) {
  test((via ?? action)+' exact V5 intent survives restart without automatic submission', async t=>{
    const {journal,connect} = setup(t);
    const first = wallet(journal,action,{via});
    const plan = await first.review();
    assert.equal(plan.kind,kind);
    if (kind <= 2) {
      assert.deepEqual([plan.gross,plan.net,plan.amount],[14n,12n,kind===1?14n:12n]);
      assert.equal(plan.target.existing ?? plan.target.balance,BIG);
    }
    if (kind >= 5) assert.deepEqual([plan.currentPrice,plan.originalPrice,plan.link],[12n,6n,101n]);
    assert.equal((await first.client.confirm(plan)).status,'unknown');
    assert.equal(first.calls.length,1);
    journal.close();
    const next = connect();
    const restored = next.intent(plan.id);
    assert.deepEqual(restored,plan);
    assert.ok(Object.isFrozen(restored) && Object.isFrozen(restored.ownerReview));
    assert.deepEqual(next.read(key(plan.id)),plan);
    assert.equal(next.discard(key(plan.id),plan),false);
    const reopened = wallet(next,action,{via});
    assert.equal((await reopened.client.resume(plan.id)).status,'unknown');
    await assert.rejects(reopened.review(),/unresolved/);
    await assert.rejects(reopened.client.confirm(restored),/unmodified review/);
    assert.deepEqual(reopened.calls,[]);
  });
}

test('rejected and cancelled reviews release only the original local insertion',async t=>{
  const {journal,connect} = setup(t);
  const options = {submit:()=>({code:2,id:0n,ticket:0n,state:0,kind:0})};
  const guarded = wallet(journal,'issue',options);
  assert.equal((await guarded.client.confirm(await guarded.review())).status,'rejected');
  assert.equal(connect().intent(1n),null);
  const injected = {...journal,insert(k,plan){
    const ok = journal.insert(k,plan);
    options.decimals = 6;
    return ok;
  }};
  const stale = wallet(injected,'issue',options);
  await assert.rejects(stale.client.confirm(await stale.review()),/decimals changed/);
  assert.deepEqual(stale.calls,[]);
  assert.equal(connect().intent(1n),null);
  // A nonempty or malformed registry refusal is ambiguous.
  options.decimals = 8;
  options.submit = ()=>({code:2,id:1n,ticket:0n,state:0,kind:0});
  assert.equal((await guarded.client.confirm(await guarded.review())).status,'unknown');
  assert.equal(connect().intent(1n).action,'issue');
});

test('same request across owner prompts has only one actual submission',async t=>{
  const {journal,connect} = setup(t);
  const a = wallet(journal,'fund',{via:'stage'}), b = wallet(connect(),'fund');
  const plans = await Promise.all([a.review(),b.review()]);
  const results = await Promise.allSettled([a.client.confirm(plans[0]),b.client.confirm(plans[1])]);
  assert.equal(results.filter(r=>r.value?.status === 'unknown').length,1);
  assert.match(results.find(r=>r.status === 'rejected').reason.message,/already submitted/);
  assert.equal(a.calls.length+b.calls.length,1);
  assert.deepEqual(connect().intent(1n),plans[a.calls.length?0:1]);
});

test('independent writers serialize inserts and leave the winning intent after exit',async t=>{
  const {file,journal,connect} = setup(t);
  const plans = await Promise.all([wallet(journal,'issue').review(),wallet(journal,'withdraw').review()]);
  journal.close();
  const writers = plans.map(plan=>new Worker(new URL(import.meta.url),{workerData:{creatorWriter:true,file,plan}}));
  t.after(()=>Promise.all(writers.map(w=>w.terminate())));
  const exits = writers.map(w=>once(w,'exit'));
  assert.deepEqual(await Promise.all(writers.map(w=>once(w,'message'))),[['ready'],['ready']]);
  const replies = writers.map(w=>once(w,'message'));
  writers.forEach(w=>w.postMessage('start'));
  const wins = (await Promise.all(replies)).flat();
  assert.equal(wins.filter(Boolean).length,1);
  assert.deepEqual(await Promise.all(exits),[[0],[0]]);
  assert.deepEqual(connect().intent(1n),plans[wins.indexOf(true)]);
});

test('stale cleanup cannot delete an identical later review',async t=>{
  const {journal,connect} = setup(t);
  const a = await wallet(journal,'issue').review(), b = structuredClone(a);
  const other = connect();
  assert.equal(journal.insert(key(1n),a),true);
  assert.equal(other.discard(key(1n),a),false);
  assert.equal(journal.discard(key(1n),b),false);
  assert.equal(journal.discard(key(1n),a),true);
  assert.equal(journal.insert(key(1n),a),false);
  assert.equal(other.insert(key(1n),b),true);
  assert.equal(journal.discard(key(1n),a),false);
  b.hash = 'ab'.repeat(32);
  assert.equal(other.discard(key(1n),b),false);
  assert.deepEqual(journal.intent(1n),a);
});

test('maximum request number and withdrawal stay exact across bounded history pages',async t=>{
  const {journal,connect} = setup(t);
  for (const id of [MAX,9n,101n,10n]) {
    const plan = await wallet(journal,'withdraw',{high:id-1n,balance:MAX,terminal:true}).review();
    assert.equal(journal.insert(key(id),plan),true);
  }
  const store = connect();
  const first = store.page({limit:2});
  assert.deepEqual(first.items.map(i=>i.id),[9n,10n]);
  assert.equal(first.next,10n);
  assert.ok(Object.isFrozen(first.items));
  const second = store.page({after:first.next,limit:2});
  assert.deepEqual(second.items.map(i=>i.id),[101n,MAX]);
  assert.equal(second.next,null);
  assert.equal(second.items.at(-1).net,MAX-2n);
  assert.deepEqual(store.page({after:MAX}),{items:[],next:null});
  for (const opts of [{after:1},{limit:33},{limit:0},{after:MAX+1n}]) assert.throws(()=>store.page(opts));
  // An ordinary withdrawal may leave a pending passcode in a different flow.
  const ordinary = await wallet(journal,'withdraw',{matching:true}).review();
  assert.equal(journal.insert(key(2n),ordinary),true);
});

test('journal pins network and original identities without storing the root key', t=>{
  const {file,journal} = setup(t);
  assert.deepEqual(journal.scope,{owner:owner.toText(),registry:registry.toText(),
    manager:manager.toText(),network:Buffer.from(hashValue(rootKey)).toString('hex')});
  assert.ok(Object.isFrozen(journal.scope));
  assert.equal(statSync(file).mode&0o777,0o600);
  journal.close();
  assert.equal(readFileSync(file).includes(rootKey),false);
  for (const change of [{owner:canister(8)},{manager:canister(9)},{registry:canister(10)},
                        {rootKey:Uint8Array.of(7)},{rootKey:null},{owner:Principal.anonymous()}]) {
    assert.throws(()=>creatorJournal({file,...scope,...change}));
  }
  assert.throws(()=>open(file,true),{code:'EEXIST'});
  assert.throws(()=>open(file+'.absent'),{code:'ENOENT'});
  assert.throws(()=>journal.intent(1n),/closed/);
});

test('path, directory and side files remain private and unaliased', t=>{
  const {file,dir,journal} = setup(t);
  chmodSync(dir,0o755);
  assert.throws(()=>journal.intent(1n),/private/);
  chmodSync(dir,0o700);
  symlinkSync(file,file+'.alias');
  assert.throws(()=>open(file+'.alias'),/private/);
  symlinkSync(dir,join(dir,'redirect'));
  assert.throws(()=>open(join(dir,'redirect','creator.db')), /canonical/);
  symlinkSync(file,file+'-journal');
  assert.throws(()=>journal.page(),/side file/);
  rmSync(file+'-journal');
  linkSync(file,file+'.link');
  assert.throws(()=>open(file),/private/);
  rmSync(file+'.link');
  chmodSync(file,0o640);
  assert.throws(()=>open(file),/private/);
  chmodSync(file,0o600);
  assert.equal(journal.intent(1n),null);
  writeFileSync(file+'.empty','',{mode:0o600});
  assert.throws(()=>open(file+'.empty'));
});

test('noncanonical keys, incorrect economics and arbitrary extra fields never become intents',async t=>{
  const {journal} = setup(t);
  const plan = await wallet(journal,'fund').review();
  for (const k of [key(0n),key(MAX+1n),key('01'),key('1.0'),key('1/2'),key('1 '),'wrong']) {
    assert.throws(()=>journal.read(k));
  }
  for (const change of [
    {id:2n},{key:'another'},{owner:manager.toText()},{kind:1},{action:'withdraw'},{amount:12},
    {net:11n},{gross:MAX+1n},{fee:4n},{expires:0n},{ownerReview:{...plan.ownerReview,high:1n}},
    {status:'ledger-required'},{target:{...plan.target,expectedAllowance:1n}},
    {initial:{...plan.initial,sqrt:[0n,0n,0n]}},{tokenFees:[1n]},{credential:'unexpected'},
  ]) assert.throws(()=>journal.insert(key(1n),{...plan,...change}));
  assert.equal(journal.intent(1n),null);
});

test('a failed transaction rolls back its insertion and count together', async t=>{
  const {journal,file,connect} = setup(t);
  const plan = await wallet(journal,'issue').review();
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON profile BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    assert.throws(()=>journal.insert(key(1n),plan),/interrupted/);
    db.exec('DROP TRIGGER interrupt');
    assert.equal(connect().intent(1n),null);
    assert.equal(journal.insert(key(1n),plan),true);
  } finally {db.close();}
});

test('a damaged or deleted row cannot appear as a fresh review after restart',async t=>{
  const {file,journal,connect} = setup(t);
  const plan = await wallet(journal,'issue').review();
  assert.equal(journal.insert(key(1n),plan),true);
  journal.close();
  const db = new DatabaseSync(file);
  try {
    db.exec('UPDATE intents SET body=zeroblob(4)');
    const damaged = connect();
    assert.throws(()=>damaged.intent(1n),/Damaged/);
    assert.throws(()=>damaged.page(),/Damaged/);
    damaged.close();
    db.exec('DELETE FROM intents');
    assert.throws(()=>connect(),/Incomplete/);
  } finally { db.close(); }
});

}
