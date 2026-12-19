import assert from 'node:assert/strict';
import test from 'node:test';
import {returnRows} from './return-rows.mjs';

const principal=n=>({toUint8Array:()=>Uint8Array.of(n,1)});
const pool=Uint8Array.of(9,1), version=(1n<<62n)+7n;
const high=(1n<<63n)+1000n;

function fixture(states=[2,4,2,4,2,3]) {
  const owners=[principal(10),principal(11)];
  const tokens=[principal(20),principal(21),principal(22)];
  const limits={version,foreign_used:2,foreign_limit:128,staged0_used:2,staged1_used:2,
    staged_limit_per_asset:65536};
  const trust={pool:pool.slice(),version:1n,capacity:16,ledgers:[tokens[2].toUint8Array()]};
  const members=[false,false,true];
  const entries=[128,129,130,131,0,1].map((slot,i)=>{
    const asset=Math.floor(i/2), state=states[i];
    const terms={id:1n,gross:100n,fee:[3n,2n,4n][asset],expires:high+BigInt(i)};
    const status={code:0,state,...terms,block:state===3?{some:0n}:null};
    return {slot,owner:owners[i%2],ledger:tokens[asset],...terms,status};
  });
  const expected=entries.map(e=>({slot:e.slot,owner:e.owner.toUint8Array(),ledger:e.ledger.toUint8Array(),
    status:structuredClone(e.status),sent_at:e.status.state===2?high-1000n+BigInt(e.slot):null}));
  const statuses=expected.map(r=>structuredClone(r.status));
  const pages=new Map(),calls=[];
  for(const start of [0,32,64,96,128]) {
    const open=expected.filter(r=>r.sent_at && r.slot>=start && r.slot<start+32)
      .map(({slot,...r})=>({...structuredClone(r),paired:slot>=128}));
    pages.set(start,{version,open,next:start===128?null:{some:start+32}});
  }
  const as=owner=>async(method,ledger)=>{
    const i=expected.findIndex(r=>r.owner[0]===owner.toUint8Array()[0] && r.ledger[0]===ledger[0]);
    assert.ok(i>=0);
    assert.equal(method,i<4?'staged_return_status':'mistransfer_status');
    return structuredClone(statuses[i]);
  };
  async function read(method,arg) {
    switch(method) {
      case 'trusted_ledgers': return structuredClone(trust);
      case 'is_canister_trusted': return members[arg[0]-20];
      case 'recovery_obligations':
        calls.push(arg);
        return structuredClone(pages.get(arg));
      default: assert.fail('unexpected method '+method);
    }
  }
  const run=(v=version)=>returnRows(read,as,pool,v,limits,entries);
  return {entries,expected,limits,trust,members,statuses,pages,calls,run};
}

test('three unknowns, two refusals and paid block zero survive a canister version change',async()=>{
  const f=fixture();
  assert.deepEqual(await f.run(),f.expected);
  assert.deepEqual(f.calls,[0,32,64,96,128]);
  delete f.limits.version;
  for(const page of f.pages.values()) page.version++;
  assert.deepEqual(await f.run(version+1n),f.expected);
});

test('all unknowns match by physical slot while the result follows enrollment order',async()=>{
  const f=fixture([2,2,2,2,2,2]);
  f.entries.reverse();
  assert.deepEqual(await f.run(),[...f.expected].reverse());
  f.pages.get(128).open.reverse();
  await assert.rejects(f.run(),/open return identity/);
});

test('terminal rows have no sent_at and the same block index on separate ledgers is valid',async()=>{
  const f=fixture([3,4,4,3,3,4]);
  assert.deepEqual(await f.run(),f.expected);
  assert.deepEqual(f.calls,[0,32,64,96,128]);
  await assert.rejects(fixture([3,3,4,3,3,4]).run(),/reused return block/);
});

async function controls(cases) {
  for(const [change,why] of cases) {
    const f=fixture();
    change(f);
    await assert.rejects(f.run(),why);
  }
}

test('the six occupied keys and the explicit trust generation are mandatory',async()=>{
  await controls([
    [f=>f.limits.version++,/limits version/],
    [f=>f.limits.foreign_used++,/return occupancy/],
    [f=>f.limits.staged0_used--,/return occupancy/],
    [f=>f.limits.staged1_used++,/return occupancy/],
    [f=>f.entries.pop(),/return slots/],
    [f=>f.entries[0].slot=131,/return slots/],
    [f=>f.entries[1].owner=f.entries[0].owner,/return identities/],
    [f=>f.entries[2].owner=f.entries[1].owner,/slot owner/],
    [f=>f.entries[3].ledger=f.entries[5].ledger,/slot ledger/],
    [f=>f.trust.pool[0]++,/trust set/],
    [f=>f.trust.version+=2n,/trust set/],
    [f=>f.trust.ledgers.push(pool),/trust set/],
    [f=>f.members[2]=false,/trust membership/],
    [f=>f.members[0]=true,/trust membership/],
  ]);
});

test('sent, disputed, changed or malformed owner statuses fail before the ledger scan',async()=>{
  await controls([
    [f=>f.statuses[0].state=1,/unsupported return state/],
    [f=>f.statuses[5].state=5,/unsupported return state/],
    [f=>f.entries[0].id=2n,/invalid return terms/],
    [f=>f.entries[0].gross=3n,/invalid return terms/],
    [f=>f.statuses[5].block=null,/missing return block/],
    [f=>f.statuses[5].block.some++,/status changed/],
    [f=>f.statuses[0].block={some:0n},/terms or receipt/],
    [f=>f.statuses[1].block={some:0n},/terms or receipt/],
    [f=>f.statuses[1].code++,/terms or receipt/],
    [f=>f.statuses[4].fee++,/terms or receipt/],
    [f=>f.statuses[1].expires++,/terms or receipt/],
    [f=>f.statuses[0].gross++,/terms or receipt/],
    [f=>f.statuses[0].id++,/terms or receipt/],
  ]);
});

test('version, cursor and open-row checks cover sparse pages and both recovery lanes',async()=>{
  await controls([
    [f=>f.pages.get(64).version++,/page version/],
    [f=>f.pages.get(32).next=null,/page cursor/],
    [f=>f.pages.get(96).next.some++,/page cursor/],
    [f=>f.pages.get(128).next={some:160},/page cursor/],
    [f=>f.pages.get(0).open.pop(),/page coverage/],
    [f=>f.pages.get(64).open.push(f.pages.get(128).open.shift()),/page coverage/],
    [f=>f.pages.get(128).open[1]=f.pages.get(128).open[0],/open return identity/],
    [f=>f.pages.get(128).open[0].owner[0]++,/open return identity/],
    [f=>f.pages.get(0).open[0].ledger[0]++,/open return identity/],
    [f=>f.pages.get(0).open[0].paired=true,/open return identity/],
    [f=>f.pages.get(128).open[0].status.fee++,/open return identity/],
    [f=>f.pages.get(128).open[0].sent_at=high,/return send time/],
    [f=>f.pages.get(0).open[0].sent_at=0n,/return send time/],
  ]);
});
