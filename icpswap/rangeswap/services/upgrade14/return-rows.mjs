// The registered fixture admits one return per owner and ledger. Terminal
// keys are absent from recovery_obligations, so bind the enrolled slots to
// the owner queries and check the whole set against operator occupancy.
import {Assert} from 'node:assert';

const assert=new Assert({strict:true,skipPrototype:true});
const UNKNOWN=2, PAID=3, REFUSED=4;
const slots=[128,129,130,131,0,1];
const bytes=p=>p.toUint8Array();
const hex=b=>Buffer.from(b).toString('hex');
const u64=n=>typeof n==='bigint' && n>=0n && n<(1n<<64n);

function enrollment(entries,pool,limits,version) {
  const {foreign_used,foreign_limit,staged0_used,staged1_used,staged_limit_per_asset}=limits;
  assert.deepEqual([foreign_used,foreign_limit,staged0_used,staged1_used,staged_limit_per_asset],
    [2,128,2,2,65536],'return occupancy');
  // observe.controls checks and separates version from the stable limits.
  if('version' in limits) assert.equal(limits.version,version,'return limits version');
  const bySlot=new Map(entries.map(e=>[e.slot,e]));
  assert.ok(entries.length===slots.length && slots.every(slot=>bySlot.has(slot)),'return slots');
  const owners=[128,129].map(slot=>bytes(bySlot.get(slot).owner));
  const ledgers=[128,130,0].map(slot=>bytes(bySlot.get(slot).ledger));
  assert.equal(new Set([pool,...owners,...ledgers].map(hex)).size,6,'return identities');
  for(const [i,slot] of slots.entries()) {
    const {owner,ledger}=bySlot.get(slot);
    assert.deepEqual(bytes(owner),owners[i%2],'return slot owner');
    assert.deepEqual(bytes(ledger),ledgers[Math.floor(i/2)],'return slot ledger');
  }
  return ledgers;
}

async function ownerRows(as,entries) {
  const rows=[],paid=new Set();
  for(const e of entries) {
    const {slot,id,gross,fee,expires}=e;
    const owner=bytes(e.owner),ledger=bytes(e.ledger);
    assert.ok(id===1n && u64(gross) && u64(fee) && gross>fee && u64(expires) && expires>0n,
      'invalid return terms');
    const method=slot>=128?'staged_return_status':'mistransfer_status';
    const status=await as(e.owner)(method,ledger);
    const {state,block}=status;
    assert.ok([UNKNOWN,PAID,REFUSED].includes(state),'unsupported return state');
    if(state===PAID) {
      assert.ok(u64(block?.some),'missing return block');
      const key=hex(ledger)+'/'+block.some;
      assert.ok(!paid.has(key),'reused return block');
      paid.add(key);
    }
    assert.deepEqual(status,{code:0,state,id,gross,fee,expires,block:state===PAID?{some:block.some}:null},
      'return terms or receipt');
    assert.deepEqual(status,e.status,'return status changed since enrollment');
    rows.push({slot,owner,ledger,status,sent_at:null});
  }
  return rows;
}

// Each page scans 32 physical slots, including holes. Remaining UNKNOWN
// rows need separate matching ICRC-3 evidence. This query never settles one.
async function openRows(read,version,rows) {
  const pending=rows.filter(r=>r.status.state===UNKNOWN).sort((a,b)=>a.slot-b.slot);
  for(let offset=0;offset<=128;offset+=32) {
    const page=await read('recovery_obligations',offset);
    assert.equal(page.version,version,'recovery page version');
    assert.deepEqual(page.next,offset===128?null:{some:offset+32},'recovery page cursor');
    const expected=pending.filter(r=>r.slot>=offset && r.slot<offset+32);
    assert.equal(page.open.length,expected.length,'recovery page coverage');
    for(const [i,row] of expected.entries()) {
      const {slot,owner,ledger,status}=row;
      const {sent_at}=page.open[i];
      assert.ok(u64(sent_at) && sent_at>0n && sent_at<status.expires,'return send time');
      assert.deepEqual(page.open[i],{owner,ledger,paired:slot>=128,sent_at,status},'open return identity');
      row.sent_at=sent_at;
    }
  }
}

export async function returnRows(read,as,poolBytes,version,limits,entries) {
  const ledgers=enrollment(entries,poolBytes,limits,version);
  const foreign=ledgers[2];
  assert.deepEqual(await read('trusted_ledgers'),
    {pool:poolBytes,version:1n,capacity:16,ledgers:[foreign]},'return trust set');
  for(const [i,ledger] of ledgers.entries()) {
    assert.equal(await read('is_canister_trusted',ledger),i===2,'return trust membership');
  }
  const rows=await ownerRows(as,entries);
  await openRows(read,version,rows);
  return rows;
}
