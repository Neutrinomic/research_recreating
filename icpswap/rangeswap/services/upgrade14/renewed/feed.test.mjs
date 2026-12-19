import assert from 'node:assert/strict';
import test from 'node:test';
import {ownerFeed} from './feed.mjs';

const max=(1n<<64n)-1n;
const identity={
  owner:Uint8Array.of(9),pool:Uint8Array.of(8),registry:Uint8Array.of(7),creation:1n,
  ledger0:Uint8Array.of(6),ledger1:Uint8Array.of(5),records:140n,mode:2,can_exit:false,
  paused:true,retired:false,balances:{high:max,reserved0:40n},
};
function entry(transaction,id,route=5,zero_for_one=true,settled=true) {
  const output={gross:40n,fee:2n,block:settled ? {some:0n} : null};
  return {transaction,operation:{created:5n,status:{id,route,zero_for_one,settled,output}}};
}

// Independent oracle. Slice the original physical history directly. Fixtures
// supply each inclusive cursor explicitly, without using the merge algorithm.
async function check(history,cursors,alter=()=>{}) {
  const original=structuredClone(history);
  const ordinary=history.filter(r=>r.operation.status.route!==7);
  const renewals=history.filter(r=>r.operation.status.route===7);
  let calls=0;
  async function read(name,through,limit,pending) {
    const index=Math.floor(calls/2);
    assert.deepEqual([name,through,limit,pending],
      ['owner_activity',index ? cursors[index-1] : [],32,calls%2===1]);
    const end=history.length-32*index;
    const batch=history.slice(Math.max(0,end-32),end).reverse();
    const rows=pending ? batch.filter(r=>!r.operation.status.settled) : batch;
    const reply=structuredClone({some:{...identity,pending_funding:0,examined:batch.length,
      next:cursors[index],rows}});
    alter(reply,calls++);
    return reply;
  }
  await ownerFeed(read,identity,ordinary,renewals,assert.deepEqual);
  assert.equal(calls,2*cursors.length);
  assert.deepEqual(history,original);
}

function mixed() {
  return [
    entry(1,1n,5,true,false),entry(3,1n,7),entry(4,1n,7,false),entry(10,max),
    ...Array.from({length:30},(_,i)=>entry(11+i,BigInt(i+2),7)),
    ...Array.from({length:33},(_,i)=>entry(45+i,BigInt(i+2),7,false)),
  ];
}
const pages=[[max,31n,2n],[1n,1n,1n],[]];

test('equal IDs remain distinct and two empty pending pages lead to an older fee hold',async()=>{
  await check(mixed(),pages);
});

test('empty, exact page, sparse ordinary IDs and zero heads for exhausted lanes',async()=>{
  await check([],[[]]);
  const ordinary=Array.from({length:32},(_,i)=>entry(100+i,BigInt(i+42)));
  await check(ordinary,[[]]);
  await check([entry(1,1n),...ordinary,entry(200,max)],[[42n,0n,0n],[]]);
  const renewals=Array.from({length:33},(_,i)=>entry(110+i,BigInt(i+1),7,false));
  await check(renewals,[[0n,0n,1n],[]]);
});

test('rejects premature end, repeated, incomplete and malformed cursors on either projection',async()=>{
  for(const [index,cursor] of [[0,[]],[1,[max,2n,31n]],[2,pages[0]],[3,[1n,1n]],
    [4,[0n,0n,0n]],[5,null],[0,[String(max),31n,2n]]]) {
    await assert.rejects(check(mixed(),pages,(reply,i)=>{
      if(i===index) reply.some.next=cursor;
    }),/owner activity cursor/);
  }
});

test('rejects an incomplete, mixed or altered owner projection without retrying',async()=>{
  for(const [index,alter] of [
    [0,r=>r.some.rows.pop()],[1,r=>r.some.examined=0],[2,r=>r.some.rows.reverse()],
    [3,r=>r.some.records++],[4,r=>r.some.owner[0]++],[5,r=>r.some.rows=[]],
    [1,r=>r.some.rows=[entry(77,34n,7,false)]],[2,r=>r.some.pending_funding=1],
    [4,r=>r.some.rows[0].operation.status.zero_for_one=true],
    [4,r=>r.some.rows[0].operation.status.output.block.some++],
    [0,r=>r.some.rows[1]=r.some.rows[0]],[3,r=>r.some=null],
  ]) {
    let calls=0;
    await assert.rejects(check(mixed(),pages,(reply,i)=>{
      calls++;
      if(index===i) alter(reply);
    }),/owner activity/);
    assert.equal(calls,index+1);
  }
});

test('rejects invalid source slots, direction, ID sequence and open renewals',async()=>{
  for(const [ordinary,renewals] of [
    [[entry(0,1n)],[]],[[entry(2,1n),entry(1,2n)],[]],[[entry(2,1n)],[entry(2,1n,7)]],
    [[entry(1,1n),entry(2,1n)],[]],[[entry(1,max+1n)],[]],[[entry(1,0n)],[]],
    [[entry(1,1n,7)],[]],[[],[entry(1,1n)]],[[],[entry(1,1n,7,1)]],
    [[],[entry(1,2n,7)]],[[],[entry(1,1n,7),entry(2,1n,7)]],
    [[],[entry(1,1n,7,true,false)]],
  ]) {
    await assert.rejects(ownerFeed(()=>assert.fail('unexpected read'),identity,
      ordinary,renewals,assert.deepEqual),/owner activity/);
  }
});

test('transport failure on a pending page propagates once',async()=>{
  let calls=0;
  await assert.rejects(check(mixed(),pages,(_,i)=>{
    calls++;
    if(i===1) throw Error('query interrupted');
  }),/query interrupted/);
  assert.equal(calls,2);
});
