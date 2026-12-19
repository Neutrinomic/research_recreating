// Controller-only evidence for the local connected rehearsal. The archive is
// ordered by completion. A wallet transfer can finish after a later trade.
import {Assert} from 'node:assert';

const assert = new Assert({strict:true,skipPrototype:true});
const DIRECT=0, STAGED=1, PULL=2;
const FILLED=2, REFUNDED=3, DENIED=4, WITHDRAWING=6;
const PAID=4, RELEASED=5, DUST=6;
const hex=bytes=>Buffer.from(bytes).toString('hex');
const swaps=new Set([DIRECT,STAGED,PULL]);

// debug_log validates parent links, including the previous hash supplied by
// the cursor. Require the whole chain from index zero to the reviewed tip.
async function* events(read,poolBytes,records,tip) {
  assert.ok(records>0n && records<=1000n,'incomplete Rechain diagnostic window');
  assert.match(tip,/^[0-9a-f]{64}$/,'invalid Rechain tip');
  const window=Number(records);
  let cursor=null, offset=0;
  while(offset<window) {
    const page=(await read('debug_log',{some:1000},cursor,8)).ok;
    assert.ok(page,'unavailable Rechain page');
    assert.equal(hex(page.pool),hex(poolBytes),'Rechain pool');
    assert.equal(page.revision,records,'Rechain revision');
    assert.equal(page.window,window,'Rechain window');
    assert.equal(hex(page.tip.some),tip,'Rechain tip');
    assert.equal(page.entries.length,Math.min(window-offset,8),'incomplete Rechain page');
    for(const entry of page.entries) {
      assert.equal(entry.index,BigInt(offset++),'Rechain index gap');
      assert.equal(entry.hash.length,32,'invalid Rechain hash');
      yield entry;
    }
    const previous=page.entries.at(-1).hash;
    cursor=page.next;
    if(offset===window) {
      assert.equal(cursor,null,'trailing Rechain cursor');
      assert.equal(hex(previous),tip,'Rechain head');
    } else {
      assert.deepEqual(cursor,{some:{revision:records,tip:page.tip.some,window,offset,previous}},
        'Rechain cursor');
    }
  }
}

// Neither released payouts nor dust paid a ledger fee. Failed funding never
// credits the wallet. Block zero is a valid proof of payment.
function checkLeg(leg,asset,gross,fee,funding=false,denied=false) {
  const {state,block}=leg;
  assert.deepEqual([leg.asset,leg.gross,leg.fee],[asset,gross,gross?fee:0n],'swap leg terms');
  if(!gross) assert.equal(state,0,'unexpected swap leg');
  else if(funding) assert.equal(state,denied?RELEASED:PAID,'swap funding verdict');
  else if(gross<=fee) assert.equal(state,DUST,'swap dust');
  else assert.ok(state===PAID || state===RELEASED,'unsettled swap payout');
  if(state===PAID) {
    assert.ok(typeof block?.some==='bigint' && block.some>=0n,'missing paid block');
    assert.deepEqual([leg.net,leg.kept],[gross-fee,0n],'paid swap leg');
  } else {
    const kept=!funding && state!==0;
    assert.deepEqual([block,leg.net,leg.kept],[null,0n,kept?gross:0n],'unpaid swap leg');
  }
}

function projection(record) {
  const {route,decision,requested,minimum,used,fee,residual,gross,zero_for_one}=record;
  const direct=route===DIRECT, denied=decision===DENIED;
  const input=Number(!zero_for_one), fees=[record.fee0,record.fee1];
  assert.ok(requested>0n && (direct || requested>fees[input]),'invalid swap request');
  if(decision===FILLED) {
    assert.ok(gross>0n && gross>=minimum && used>fee && used<=requested,'invalid swap fill');
    assert.equal(residual,requested-used,'swap residual');
    assert.ok(!residual || record.partial,'unauthorized partial fill');
  } else {
    assert.ok(!direct && (denied || decision===REFUNDED),'invalid swap decision');
    assert.deepEqual([used,fee,gross,residual],[0n,0n,0n,denied?0n:requested],'non-fill amounts');
  }
  checkLeg(record.funding,input,direct?0n:requested+fees[input],fees[input],true,denied);
  checkLeg(record.output,1-input,direct?0n:gross,fees[1-input]);
  checkLeg(record.refund,input,direct?0n:residual,fees[input]);
  return decision===FILLED ? {zero_for_one,requested,effective:used,minimum,swap_fee:fee,residual,gross} : null;
}

export async function verifyFills(read,poolBytes,records,tip,{rows,open},fills) {
  // Open obligations omit the original swap terms. The rehearsal only
  // admits fee-held withdrawals to this lane, checked by the owner inventory.
  assert.ok(open.every(r=>r.decision===WITHDRAWING),'unsettled transaction outside withdrawal lane');
  const pending=new Set(open.map(r=>r.cursor));
  const archive=new Map(rows.map(r=>[r.transaction,r.record]));
  assert.equal(archive.size,rows.length,'duplicate physical transaction');
  const expected=new Map();
  for(const [transaction,record] of archive) {
    assert.ok(!pending.has(transaction),'open transaction in archive');
    if(swaps.has(record.route)) expected.set(transaction,projection(record));
  }

  const admitted=new Set(),decided=new Set(),evidence=[];
  for await(const e of events(read,poolBytes,records,tip)) {
    const route=e.route?.some, transaction=e.slot?e.slot.some+1:null;
    const record=archive.get(transaction);
    if(!swaps.has(route) && !swaps.has(record?.route)) continue;
    assert.ok(record,'missing settled swap transaction');
    assert.deepEqual([route,e.request?.some,e.decision_at_revision?.some,e.settled_at_revision?.some],
      [record.route,record.id,record.decision,true],'swap event identity');
    // The projected decision is the current book value on every event.
    // Only admission (direct) or completion of leg zero (funded) commits it.
    if(e.tag==='admitted') {
      assert.ok(!admitted.has(transaction),'duplicate swap admission');
      admitted.add(transaction);
      if(route!==DIRECT) continue;
    } else {
      assert.ok(admitted.has(transaction),'missing prior swap admission');
      if(e.leg?.some!==0 || !['receipt_recorded','transfer_refused','not_sent'].includes(e.tag)) continue;
      assert.ok(route!==DIRECT,'funding on direct swap');
      const {funding}=record;
      assert.equal(e.tag==='receipt_recorded',funding.state===PAID,'swap funding event');
      assert.equal(e.leg_state_at_revision?.some,funding.state,'swap funding state');
      assert.deepEqual(e.ledger_block,funding.block,'swap funding block');
    }
    assert.ok(!decided.has(transaction),'duplicate swap decision');
    decided.add(transaction);
    const fill=expected.get(transaction);
    if(!fill) continue;
    assert.deepEqual(fills[evidence.length],fill,'ordered public fill');
    evidence.push({transaction,index:e.index});
  }
  assert.equal(decided.size,expected.size,'missing swap decision');
  assert.equal(evidence.length,fills.length,'unexpected public fill');
  return evidence;
}
