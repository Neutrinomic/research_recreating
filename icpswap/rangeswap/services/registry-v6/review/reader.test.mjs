// Local fixtures use the V6 Wire shapes. The transport is a closed sequence
// of expected queries. No wallet action, cross-service read or fallback.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewLog} from './reader.mjs';

const id = n => Uint8Array.of(n,1);
const registry = id(1), ledger = id(2), governance = id(3);
const alice = id(9), bob = id(8), recipient = id(7);
const some = value => ({some:value});
const hash = n => Array.from({length:32},(_,i)=>(n >>> (8*(i%4))) & 255);
const pair = {ledger0:some(id(5)), ledger1:some(id(6)), tier:some(3000)};
const payment = {amount:some(22n),fee:some(2n)};
function event(tag,owner,request,ticket,state,terms={}) {
  return {tag,owner:some(owner),request:some(request),ticket:ticket===null ? null : some(ticket),
    state_at_revision:some(state),...terms};
}
const deposit = event('stage',alice,1n,1n,2,payment);
const activation = event('create',alice,3n,4n,2,{
  ...pair,link:some(3n),amount:some(3n),pool:some(id(13)),creation:some(4n),
});
const exit = event('exit',bob,1n,1n,3,payment);
const spend = event('treasury',governance,1n,null,2,{...payment,recipient:some(recipient)});
const fields = [
  {tag:'configure'}, deposit, {...deposit,reply:some(true),ledger_block:some(0n)},
  event('pull',bob,1n,2n,1,payment),
  event('issue',alice,2n,3n,6,{...pair,amount:some(3n)}),
  activation, {...activation,reply:some(true)},
  exit, {...exit,reply:some(false)},
  spend, {...spend,reply:some(true),ledger_block:some(9n)},
  event('issue',alice,4n,5n,7,{...pair,amount:some(5n)}),
  event('return',alice,5n,6n,2,{...pair,amount:some(5n),link:some(5n)}),
  event('withdraw',alice,6n,7n,1,payment),
  {tag:'batch_reply'}, {tag:'retired_reply'},
];
function row(i,values) {
  return {index:BigInt(i),committed_at_ns:BigInt(100+i),hash:hash(i+1),parent:i?some(hash(i)):null,
    owner:null,request:null,ticket:null,link:null,amount:null,fee:null,ledger0:null,ledger1:null,
    tier:null,pool:null,creation:null,recipient:null,reply:null,ledger_block:null,state_at_revision:null,
    ...values};
}

// Page offsets are relative to the suffix, indices to the whole history.
function fixture({count=null,limit=3,total=fields.length,items=fields,edit=()=>{}}={}) {
  const calls = [];
  const window = Math.min(count??5000,total), start = total-window;
  const header = {registry,revision:BigInt(total),window};
  const link = offset => ({...header,tip:hash(total),offset,previous:hash(start+offset)});
  const call = async (...args) => {
    const page = calls.length, offset = page*limit, stop = Math.min(offset+limit,window);
    calls.push(structuredClone(args));
    if (page && offset>=window) throw Error('Unexpected extra request');
    const entries = Array.from({length:stop-offset},(_,j)=>{
      const i = start+offset+j;
      return row(i,items[i]??{tag:'policy'});
    });
    const data = structuredClone({...header,ledger,tip:total?some(hash(total)):null,entries,
      next:stop<window?some(link(stop)):null});
    return await edit(page,data) ?? {ok:data};
  };
  const args = {registry,ledger,governance,signer:async()=>governance,call,count,limit};
  function verifyQueries(n) {
    assert.equal(calls.length,n);
    for(const [i,args] of calls.entries()) {
      assert.deepEqual(args,['manager_log',count===null?null:some(count),i?some(link(i*limit)):null,limit]);
    }
  }
  return {args,calls,verifyQueries};
}

function failed(result,status) {
  assert.equal(result.status,status);
  assert.deepEqual(Object.keys(result).sort(),['message','status']);
  assert.ok(typeof result.message==='string' && result.message.trim().length);
}

test('complete log distinguishes an admission from its outcome at the selected revision',async()=>{
  const {args,verifyQueries} = fixture();
  const r = await reviewLog(args);
  assert.deepEqual([r.status,r.complete,r.revision,r.window],['ready',true,16n,16]);
  verifyQueries(6);
  assert.equal(r.entries.length,fields.length);
  for(const [i,e] of r.entries.entries()) {
    const f = fields[i];
    assert.deepEqual([e.index,e.tag,e.ledgerBlock],[BigInt(i),f.tag,f.ledger_block?.some??null]);
    for(const key of ['owner','request','ticket','link','amount','fee','recipient']) {
      assert.deepEqual(e[key],f[key]?.some??null);
    }
    assert.ok(typeof e.message==='string' && e.message.trim().length);
  }
  assert.deepEqual(r.entries.map(e=>[e.phase,e.state]),[
    ['administrative',null],['admission','done'],['confirmed','done'],['admission','pending'],
    ['admission','spent'],['admission','done'],['confirmed','done'],['admission','refused'],
    ['refused','refused'],['admission','done'],['confirmed','done'],['admission','returned'],
    ['admission','done'],['admission','pending'],['administrative',null],['administrative',null],
  ]);
  assert.equal(r.entries[2].ledgerBlock,0n);
  assert.equal(r.entries[6].ledgerBlock,null);
});

test('local issuance and existing pool do not invent a payment reply',async()=>{
  const items = [4,5].map(state=>event('issue',bob,1n,1n,state,{...pair,amount:some(3n)}));
  items.push({...activation,state_at_revision:some(8)});
  for(const [i,item] of items.entries()) {
    const {args} = fixture({total:2,count:1,items:[{tag:"configure"},item]});
    const result = await reviewLog(args);
    assert.equal(result.status,'ready');
    const [e] = result.entries;
    assert.deepEqual([e.phase,e.state,e.ledgerBlock],['admission',['ready','held','exists'][i],null]);
  }
});

test('default tail, zero count, empty log, last-page edges and exact-cap requests',async()=>{
  for(const [total,count,limit] of [[0,null,8],[9,0,1],[9,1,1],[9,8,8],[9,9,8],
    [16,131072,1],[131072,17,8],[5001,null,8]]) {
    const {args,verifyQueries} = fixture({total,count,limit,items:[]});
    if (count===null) delete args.count;
    if (limit===8) delete args.limit;
    const r = await reviewLog(args);
    const window = Math.min(count??5000,total);
    assert.deepEqual([r.status,r.complete,r.revision,r.window],['ready',window===total,BigInt(total),window]);
    assert.deepEqual(r.entries.map(e=>e.index),Array.from({length:window},(_,i)=>BigInt(total-window+i)));
    verifyQueries(Math.max(1,Math.ceil(window/limit)));
  }
});

test('a late reply may start a suffix without its earlier admission',async()=>{
  const {args,verifyQueries} = fixture({total:3,count:1});
  const result = await reviewLog(args);
  assert.deepEqual([result.status,result.complete,result.entries[0].phase,result.entries[0].ledgerBlock],
    ['ready',false,'confirmed',0n]);
  verifyQueries(1);
});

for (const [tag,status] of Object.entries({
  Unauthorized:'unauthorized',InvalidPage:'invalid',Stale:'stale',Unavailable:'unavailable',Other:'unavailable',
})) test('discard the prefix and stop on '+tag,async()=>{
  const {args,verifyQueries} = fixture({edit:page=>page===1?{err:{tag}}:undefined});
  failed(await reviewLog(args),status);
  verifyQueries(2);
});

test('a transport error cannot publish any earlier entries or trigger an automatic retry',async()=>{
  const {args,verifyQueries} = fixture({edit:page=>{if(page===2) throw Error('private transport data');}});
  const r = await reviewLog(args);
  failed(r,'unavailable');
  assert.doesNotMatch(r.message,/private transport data/);
  verifyQueries(3);
});

test('invalid scope, counts and limits do not reach the registry',async()=>{
  for (const bad of [
    ...[-1,1.5,131073,2n].map(count=>({count})),
    ...[0,9,1.5,'1'].map(limit=>({limit})),
    ...['registry','ledger','governance'].flatMap(key=>[
      {[key]:new Uint8Array()},{[key]:Uint8Array.of(4)},{[key]:new Uint8Array(30)},
    ]),
  ]) {
    const {args,verifyQueries} = fixture();
    failed(await reviewLog({...args,...bad}),'invalid');
    verifyQueries(0);
  }
});

test('signer is checked before requesting and after receiving even the last page',async()=>{
  for(const switchAt of [-1,0,1]) {
    const {args,calls,verifyQueries} = fixture({total:6});
    args.signer = async()=>calls.length>switchAt?alice:governance;
    failed(await reviewLog(args),'changed');
    verifyQueries(switchAt+1);
  }
});

test('cancel before or during a request without exposing earlier rows',async()=>{
  for(const cancelAt of [-1,1]) {
    const controller = new AbortController();
    const {args,verifyQueries} = fixture({edit:page=>{if(page===cancelAt)controller.abort();}});
    if(cancelAt===-1) controller.abort();
    failed(await reviewLog({...args,signal:controller.signal}),'cancelled');
    verifyQueries(cancelAt+1);
  }
});

for(const [label,page,mutate] of [
  ['wrong registry',0,p=>p.registry=id(19)],
  ['wrong ledger after progress',1,p=>p.ledger=id(29)],
  ['new revision',1,p=>p.revision++],
  ['missing tip',0,p=>p.tip=null],
  ['different tip',1,p=>p.tip=some(hash(99))],
  ['wrong window',0,p=>p.window--],
  ['out of order',0,p=>p.entries.reverse()],
  ['skipped index',1,p=>p.entries[0].index++],
  ['truncated page',1,p=>p.entries.pop()],
  ['too many entries',1,p=>p.entries.push(p.entries.at(-1))],
  ['genesis with parent',0,p=>p.entries[0].parent=some(hash(0))],
  ['missing parent',1,p=>p.entries[0].parent=null],
  ['bad link between entries',1,p=>p.entries[1].parent=some(hash(100))],
  ['bad link across pages',1,p=>p.entries[0].parent=some(hash(100))],
  ['short hash',0,p=>p.entries[0].hash.pop()],
  ['non-byte hash',0,p=>p.entries[1].hash[0]=256],
  ['early terminal',1,p=>p.next=null],
  ['extra continuation',5,p=>p.next=some({})],
  ['terminal hash mismatch',5,p=>p.entries.at(-1).hash=hash(77)],
  ...Object.entries({registry:id(9),revision:88n,tip:hash(1),window:18,offset:1,previous:hash(0)})
    .map(([k,v])=>['continuation '+k,1,p=>p.next.some[k]=v]),
]) test('reject '+label,async()=>{
  const {args,verifyQueries} = fixture({edit:(i,p)=>{if(i===page)mutate(p);}});
  failed(await reviewLog(args),'unavailable');
  verifyQueries(page+1);
});

for (const [label,i,patch] of [
  ['unknown action',0,{tag:'other'}],
  ['negative commit time',0,{committed_at_ns:-1n}],
  ['administrative payment',0,{ledger_block:some(1n)}],
  ['administrative state',0,{state_at_revision:some(2)}],
  ['administrative financial reply',14,{reply:some(true)}],
  ['absent owner',1,{owner:null}],
  ['invalid owner',1,{owner:some(Uint8Array.of(4))}],
  ['absent request',1,{request:null}],
  ['zero ticket',1,{ticket:some(0n)}],
  ['absent fee',1,{fee:null}],
  ['oversized amount',1,{amount:some(1n<<64n)}],
  ['admission with payment block',1,{ledger_block:some(0n)}],
  ['confirmed payment without a block',2,{ledger_block:null}],
  ['negative block',2,{ledger_block:some(-1n)}],
  ['accepted reply with pending state',2,{state_at_revision:some(1)}],
  ['invalid reply type',2,{reply:some(1)}],
  ['wrong monetary state',3,{state_at_revision:some(5)}],
  ['missing state',3,{state_at_revision:null}],
  ['price without pair',4,{ledger1:null}],
  ['issue with outcome',4,{reply:some(true)}],
  ['issue with fee',4,{fee:some(1n)}],
  ['creation missing pool',5,{pool:null}],
  ['creation missing link',5,{link:null}],
  ['activation with payment block zero',6,{ledger_block:some(0n)}],
  ['existing pool with confirmation',6,{state_at_revision:some(8)}],
  ['refusal with a payment block',8,{ledger_block:some(88n)}],
  ['treasury unrelated owner',9,{owner:some(bob)}],
  ['treasury missing recipient',9,{recipient:null}],
  ['treasury with ordinary ticket',9,{ticket:some(1n)}],
  ['return without issue link',12,{link:null}],
  ['return with payment recipient',12,{recipient:some(bob)}],
]) test('discard malformed event with '+label,async()=>{
  const {args,verifyQueries} = fixture({edit:(_,p)=>{
    const target = p.entries.find(e=>e.index===BigInt(i));
    if(target) Object.assign(target,patch);
  }});
  failed(await reviewLog(args),'unavailable');
  verifyQueries(1+Math.floor(i/3));
});

test('reject conflicting admission and reply across the page boundary',async()=>{
  for (const patch of [
    {owner:some(bob)}, {request:some(10n)}, {amount:some(23n)}, {fee:some(1n)},
    {tag:'withdraw'}, {reply:some(false),ledger_block:null,state_at_revision:some(3)},
  ]) {
    const {args,verifyQueries} = fixture({limit:2,edit:(i,p)=>{
      if (i===1) Object.assign(p.entries[0],patch);
    }});
    failed(await reviewLog(args),'unavailable');
    verifyQueries(2);
  }
});

test('reject orphan replies in a complete log, missing terminal outcomes and duplicate events',async()=>{
  for(const items of [
    [fields[2]], [deposit], [activation], [deposit,deposit,fields[2]],
    [deposit,fields[2],fields[2]], [fields[4],fields[2]],
  ]) {
    const {args,verifyQueries} = fixture({total:items.length,items});
    failed(await reviewLog(args),'unavailable');
    verifyQueries(1);
  }
});

test('a later admission can be pending even if a different owner used the same request ID',async()=>{
  const {args,verifyQueries} = fixture({total:4,limit:2});
  const result = await reviewLog(args);
  assert.equal(result.status,'ready');
  const [,first,paid,pending] = result.entries;
  assert.equal(first.request,pending.request);
  assert.notDeepEqual(first.owner,pending.owner);
  assert.deepEqual([paid.phase,paid.ledgerBlock,pending.phase,pending.state,pending.ledgerBlock],
    ['confirmed',0n,'admission','pending',null]);
  assert.match(pending.message,/unknown|pending|unresolved/i);
  assert.match(paid.message,/\b0\b/);
  verifyQueries(2);
});

test('linking a right checks the original creator, price, pair and state across pages',async()=>{
  for (const patch of [
    {link:some(1n)}, {link:some(4n)}, {amount:some(7n)}, {owner:some(bob)},
    {ledger0:some(id(7))}, {tier:some(500)},
  ]) {
    const {args} = fixture({limit:1,items:[fields[4],{...activation,...patch},{...fields[6],...patch}],total:3});
    failed(await reviewLog(args),'unavailable');
  }
  for(const items of [
    [fields[12]], [fields[11],{...fields[12],amount:some(4n)}],
    [{...fields[11],state_at_revision:some(6)},fields[12]],
    [{...fields[4],state_at_revision:some(4)},activation,fields[6]],
  ]) {
    const {args} = fixture({limit:1,total:items.length,items});
    failed(await reviewLog(args),'unavailable');
  }
});
