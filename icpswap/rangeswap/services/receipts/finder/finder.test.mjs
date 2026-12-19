import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod, link, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {appendMatches, checkpoint, encode} from './checkpoint.mjs';
import {bind, observe} from './observe.mjs';
import {receiptFinder} from './finder.mjs';

const canister = n => Principal.fromUint8Array(Uint8Array.of(n,1));
const [ledger0,ledger1] = [canister(1),canister(2)].sort((a,b) => a.toText().localeCompare(b.toText()));
const owner = Principal.selfAuthenticating(Uint8Array.of(7,8));
const raw = x => x.toUint8Array();
const args = {ledger0,ledger1,pool:canister(3),registry:canister(4),owner,ledger:ledger0,
  kind:'renewal',id:1n,creation:9n,rootKey:Uint8Array.of(5)};
const scope = bind(args);
async function privateFile(t) {
  const dir = await mkdtemp(join(tmpdir(),'receipt-file-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  return join(dir,'lookup');
}
const record = () => ({terms:encode({gross:10n,fee:2n,expires:5n,transaction:1n}),
  tip:{ledger:scope.ledger,root:scope.network,index:'8',time:'1520',hash:'af'.repeat(32)},
  hints:['0'],revision:1,intent:{action:'verify',block:'0'}});
const read = file => checkpoint(file,scope,async prior=>({result:prior}));
const save = (file,r=record()) => checkpoint(file,scope,async()=>({record:r}));

test('block zero and ambiguity survive incremental scans', () => {
  let retained = appendMatches([],[0n]);
  assert.deepEqual(retained,['0']);
  assert.deepEqual(appendMatches(retained,[]),retained);
  retained = appendMatches(retained,[6n,4n]);
  assert.deepEqual(retained,['0','4']);
  assert.deepEqual(appendMatches(retained,[17n]),retained);
  assert.deepEqual(appendMatches([],[17n,6n,4n,0n]),retained);
});

test('a concurrent writer or interrupted scan cannot replace the last complete prefix', async t => {
  const file = await privateFile(t);
  await save(file);
  assert.equal((await stat(file)).mode & 0o777,0o600);
  const bytes = await readFile(file);
  await assert.rejects(checkpoint(file,scope,async () => {
    await assert.rejects(save(file),{code:'EEXIST'});
    throw Error('interrupted');
  }),/interrupted/);
  assert.deepEqual(await readFile(file),bytes);
  assert.equal((await read(file)).intent.block,'0');
});

test('indices, revisions and journal actions are checked before commit', async t => {
  const file = await privateFile(t);
  await save(file);
  for (const change of [{hints:['8','0']},{hints:['0','0']},{hints:['0','9']},{hints:['00']},
    {hints:['0','4','7']},{revision:0},{terms:null},{intent:{action:'verify',block:'2'}},
    {intent:{action:'submit',block:'0'}},{hints:['18446744073709551616']}]) {
    await assert.rejects(save(file,{...record(),...change}));
  }
  assert.deepEqual((await read(file)).hints,['0']);
});

test('checkpoint rejects shared, linked, oversized and noncanonical files', async t => {
  const file = await privateFile(t);
  await save(file);
  const body = await readFile(file,'utf8');
  await chmod(file,0o644);
  await assert.rejects(read(file), /private/);
  await chmod(file,0o600);
  await symlink(file,file+'-sym');
  await assert.rejects(read(file+'-sym'));
  await link(file,file+'-hard');
  await assert.rejects(read(file), /private/);
  await rm(file+'-hard');
  await writeFile(file,body.replace('{','{"version":1,'));
  await assert.rejects(read(file), /Malformed/);
  await writeFile(file,' '.repeat(4097));
  await assert.rejects(read(file), /private/);
});

test('recovery scope excludes anonymous owners, swapped ledgers and aliasing lanes', () => {
  for (const change of [{owner:Principal.anonymous()},{id:0n},{creation:0n},{kind:'ordinary'},
    {ledger:canister(7)},{ledger0:ledger1,ledger1:ledger0},{ledger:args.pool,kind:'foreign'},
    {kind:'foreign'},{owner:ledger1},{rootKey:new Uint8Array()}]) {
    assert.throws(()=>bind({...args,...change}));
  }
  assert.equal(bind({...args,kind:'foreign',ledger:canister(7)}).kind,'foreign');
});

const empty = {gross:0n,fee:0n,execution:null,block:null,state:0};
function fixture({asset=0,id=1n,state=3,block=null}={}) {
  const output = {...empty,state,block,gross:10n,fee:2n,execution:state===3?{some:0n}:null};
  const op = {route:7,decision:6,zero_for_one:asset===0,id,requested:10n,minimum:0n,partial:false,
    subaccount:[],expires:5n,gross:0n,used:0n,fee:0n,funding:empty,output,refund:empty,settled:state===4};
  const operation = {op:0,automatic:false,limit:null,other:null,order_state:0,order:0n,position:0n,
    status:structuredClone(op),created:1n};
  const terms = {creation:9n,registry:raw(args.registry),epoch:1n,retired:false,can_exit:true};
  const page = {...terms,pool:raw(args.pool),owner:raw(owner),ledger0:raw(ledger0),ledger1:raw(ledger1),
    rows:[{operation,transaction:65537}],examined:1,records:65537n,mode:1,paused:false};
  const query = async (method,...params) => {
    if (method === 'owner_activity') {
      assert.deepEqual(params, [asset?[0n,0n,1n]:[0n,1n,0n],1,false]);
      return {some:page};
    }
    if (method === 'pool_terms') return terms;
    assert.equal(method,'renewal_status');
    assert.deepEqual(params,[asset===0,1n]);
    return op;
  };
  return {query,op,page,terms};
}

test('renewal history reads the selected lane and keeps the full physical slot', async () => {
  for (const asset of [0,1]) {
    const {query} = fixture({asset});
    const selected = bind({...args,ledger:asset?ledger1:ledger0});
    const row = await observe(selected,query);
    assert.deepEqual([row.transaction,row.gross,row.fee,row.state],[65537n,10n,2n,'unknown']);
  }
});

test('wrong creation, unrelated owner or conflicting request cannot supply a renewal', async () => {
  for (const alter of [
    f=>{f.page.creation++;},f=>{f.page.owner = raw(canister(6));},f=>{f.page.rows[0].transaction = 0;},
    f=>{f.op.output.fee = 3n;},f=>{f.page.rows[0].operation.status.route = 5;},
    f=>{f.page.rows[0].operation.status.zero_for_one = false;},f=>{f.terms.can_exit = false;},
    f=>{f.page.rows[0].operation.status.id = 2n;},f=>{f.op.output.execution=null;f.page.rows[0].operation.status=f.op;},
  ]) {
    const f = fixture();
    alter(f);
    await assert.rejects(observe(scope,f.query));
  }
});

test('a paid row at block zero needs no connected ledger reader and cannot be signed', async t => {
  const {query} = fixture({state:4,block:{some:0n}});
  const wire = Object.fromEntries(['owner_activity','pool_terms','renewal_status']
    .map(methodName=>[methodName,{methodName,mode:'query'}]));
  const wallet = receiptFinder({...args,query,wire,file:await privateFile(t)});
  const plan = await wallet.review();
  assert.deepEqual([plan.action,plan.block,plan.method,plan.net],['paid',0n,null,8n]);
  await assert.rejects(wallet.confirm(plan,null,async () => true),/current evidence/);
});
