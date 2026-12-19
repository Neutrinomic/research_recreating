import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyFills} from './connect-history.mjs';

const pool=Uint8Array.of(17,1);
const some=value=>({some:value});
const high=1n<<62n;
const empty=asset=>({asset,state:0,gross:0n,fee:0n,net:0n,kept:0n,block:null});
const paid=(asset,gross,fee,block)=>({asset,state:4,gross,fee,net:gross-fee,kept:0n,block:some(block)});
const hash=i=>[i&255,i>>8,...Array(30).fill(0)];

function fixture() {
  const fill={zero_for_one:true,requested:100n,effective:98n,minimum:90n,swap_fee:1n,residual:2n,gross:95n};
  const direct={zero_for_one:false,requested:70n,effective:65n,minimum:50n,swap_fee:1n,residual:5n,gross:61n};
  // Two users share a request number and produce identical public rows.
  // Their funding receipts arrive in reverse order. One payout is returned.
  const pull={id:high,route:2,decision:2,fee0:2n,fee1:3n,zero_for_one:true,partial:true,
    requested:100n,used:98n,minimum:90n,fee:1n,residual:2n,gross:95n,
    funding:paid(0,102n,2n,0n),output:paid(1,95n,3n,0n),
    refund:{...empty(0),state:6,gross:2n,fee:2n,kept:2n}};
  const credit={...pull,id:3n,route:0,zero_for_one:false,requested:70n,used:65n,
    minimum:50n,residual:5n,gross:61n,funding:empty(1),output:empty(0),refund:empty(1)};
  const staged={...pull,route:1,funding:paid(0,102n,2n,high),
    output:{...empty(1),state:5,gross:95n,fee:3n,kept:95n},refund:{...pull.refund}};
  const refunded={...pull,id:high+1n,decision:3,partial:false,used:0n,gross:0n,fee:0n,residual:100n,
    funding:paid(0,102n,2n,high+1n),output:empty(1),refund:paid(0,100n,2n,high+2n)};
  const denied={...refunded,id:high+2n,route:1,decision:4,residual:0n,
    funding:{...empty(0),state:5,gross:102n,fee:2n},refund:empty(0)};
  const records=[pull,credit,staged,refunded,denied];
  const rows=[2,5,1,4,3].map(transaction=>({transaction,record:records[transaction-1]}));
  const open=[{cursor:6,id:1n,decision:6}];
  function event(transaction,tag='admitted',leg=null) {
    const r=records[transaction-1];
    const p=[r.funding,r.output,r.refund][leg];
    return {slot:some(transaction-1),tag,request:some(r.id),route:some(r.route),
      decision_at_revision:some(r.decision),settled_at_revision:some(true),
      leg:p?some(leg):null,leg_state_at_revision:p?some(p.state):null,
      ledger_block:tag==='receipt_recorded'?{...p.block}:null};
  }
  const entries=[{tag:'registry_pinned'},{tag:'activated'},event(1),event(1,'send_recorded',0),
    event(2),event(3),event(3,'send_recorded',0),event(4),event(5),
    {tag:'admitted',slot:some(5),route:some(5),request:some(1n)},
    event(3,'receipt_recorded',0),event(5,'transfer_refused',0),event(1,'receipt_recorded',0),
    event(4,'receipt_recorded',0),event(1,'receipt_recorded',1),event(4,'receipt_recorded',2),
    event(3,'transfer_refused',1)];
  return {entries,rows,open,fills:[direct,fill,{...fill}],pull,credit,staged,refunded,denied};
}

function verify({entries,rows,open,fills},change=()=>{}) {
  const log=entries.map((e,i)=>({...e,index:BigInt(i),hash:hash(i)}));
  const window=log.length, revision=BigInt(window), tip=log.at(-1).hash;
  async function read(name,count,cursor,limit) {
    assert.deepEqual([name,count,limit],['debug_log',some(1000),8]);
    const start=cursor?.some.offset??0;
    const entries=log.slice(start,start+limit);
    const offset=start+entries.length, previous=entries.at(-1).hash;
    const next=offset<window?some({revision,tip,window,offset,previous}):null;
    const page=structuredClone({pool,revision,tip:some(tip),window,entries,next});
    change(page,start);
    return {ok:page};
  }
  return verifyFills(read,pool,revision,Buffer.from(tip).toString('hex'),{rows,open},fills);
}

test('commit order survives overlapping payments, equal fills, repeated IDs and block zero',async()=>{
  const f=fixture();
  const expected=[{transaction:2,index:4n},{transaction:3,index:10n},{transaction:1,index:12n}];
  assert.deepEqual(await verify(f),expected);
  f.rows.reverse();
  f.entries[11].tag='not_sent';
  assert.deepEqual(await verify(f),expected);
});

test('paid residual and output dust use separate fees and retain decision order',async()=>{
  const f=fixture();
  const amounts={minimum:1n,gross:3n,residual:90n};
  Object.assign(f.staged,amounts,{used:10n,refund:paid(0,90n,2n,high+3n),
    output:{...empty(1),state:6,gross:3n,fee:3n,kept:3n}});
  Object.assign(f.fills[1],amounts,{effective:10n});
  Object.assign(f.entries[16],{tag:'receipt_recorded',leg:some(2),leg_state_at_revision:some(4),
    ledger_block:some(high+3n)});
  assert.equal((await verify(f)).length,3);
  [f.fills[1],f.fills[2]]=[f.fills[2],f.fills[1]];
  await assert.rejects(verify(f),/ordered public fill/);
});

test('every public field and the multiplicity and order of fills must agree',async()=>{
  for(const name of Object.keys(fixture().fills[1])) {
    const f=fixture(), row=f.fills[1];
    row[name]=typeof row[name]==='boolean'?!row[name]:row[name]+1n;
    await assert.rejects(verify(f),/ordered public fill/);
  }
  for(const change of [
    f=>f.fills[0].owner=pool,
    f=>f.fills.reverse(),
    f=>f.fills.pop(),
    f=>f.fills.push(f.fills[1]),
  ]) {
    const f=fixture();
    change(f);
    await assert.rejects(verify(f),/public fill/);
  }
});

test('one committed decision per private swap, including non-fills',async()=>{
  for(const [change,reason] of [
    [f=>f.rows.push(f.rows[0]),/duplicate physical/],
    [f=>f.open[0].decision=2,/unsettled transaction/],
    [f=>f.rows.pop(),/missing settled/],
    [f=>f.entries.splice(5,1),/missing prior/],
    [f=>f.entries.push(f.entries[4]),/duplicate swap admission/],
    [f=>f.entries.push(f.entries[12]),/duplicate swap decision/],
    [f=>f.entries.splice(12,1),/ordered public fill|missing swap decision/],
    [f=>f.entries.splice(13,1),/missing swap decision/],
    [f=>f.entries.splice(11,1),/missing swap decision/],
    [f=>f.entries[12].slot=some(2),/event identity/],
    [f=>f.entries[10].request=some(high+1n),/event identity/],
    [f=>f.entries[10].decision_at_revision=some(3),/event identity/],
    [f=>f.entries[12].leg_state_at_revision=some(5),/funding state/],
    [f=>f.entries[12].ledger_block=null,/funding block/],
    [f=>f.entries[10].ledger_block=some(high+1n),/funding block/],
    [f=>f.entries[11].tag='receipt_recorded',/funding event/],
  ]) {
    const f=fixture();
    change(f);
    await assert.rejects(verify(f),reason);
  }
});

test('partial, refused, dust and fully refunded amounts balance independently',async()=>{
  for(const [change,reason] of [
    [f=>f.pull.residual++,/swap residual/],
    [f=>f.credit.partial=false,/unauthorized partial/],
    [f=>f.credit.minimum=62n,/invalid swap fill/],
    [f=>f.pull.fee=f.pull.used,/invalid swap fill/],
    [f=>f.credit.refund=f.pull.refund,/leg terms/],
    [f=>f.pull.funding.net--,/paid swap leg/],
    [f=>f.pull.refund.kept=0n,/unpaid swap leg/],
    [f=>f.pull.refund.state=5,/swap dust/],
    [f=>f.staged.output.kept--,/unpaid swap leg/],
    [f=>f.refunded.refund.gross--,/leg terms/],
    [f=>f.refunded.residual=0n,/non-fill amounts/],
    [f=>f.denied.funding.kept=100n,/unpaid swap leg/],
  ]) {
    const f=fixture();
    change(f);
    await assert.rejects(verify(f),reason);
  }
});

test('each page binds the source, revision, tip, window and previous hash',async()=>{
  for(const [change,reason] of [
    [p=>p.pool[0]++,/Rechain pool/],
    [p=>p.revision++,/Rechain revision/],
    [p=>p.tip.some=hash(500),/Rechain tip/],
    [p=>p.window--,/Rechain window/],
    [p=>p.entries.pop(),/incomplete Rechain page/],
    [p=>p.entries[0].index--,/Rechain index/],
    [p=>p.next=null,/Rechain cursor/],
    [p=>p.next.some.previous=hash(400),/Rechain cursor/],
    [p=>p.next.some.offset--,/Rechain cursor/],
  ]) await assert.rejects(verify(fixture(),(p,i)=>{ if(i===8) change(p); }),reason);
  await assert.rejects(verify(fixture(),(p,i)=>{ if(i===16) p.entries[0].hash=hash(3); }),/Rechain head/);
});

test('the full 1000-entry diagnostic window is usable, a truncated prefix is refused',async()=>{
  const f=fixture();
  while(f.entries.length<1000) f.entries.push({tag:'mode'});
  assert.equal((await verify(f)).length,3);
  f.entries.push({tag:'mode'});
  await assert.rejects(verify(f),/incomplete Rechain diagnostic window/);
});
