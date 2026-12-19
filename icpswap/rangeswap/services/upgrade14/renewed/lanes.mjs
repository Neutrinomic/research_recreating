// Compare the three private request sequences with one physical admission
// log. The public settlement sequence can differ from physical order.
import assert from 'node:assert/strict';

const MAX = (1n << 64n) - 1n;
const COOLDOWN = 900_000_000_000n;
const SHARED = 65536;
const retry = created => created > MAX - COOLDOWN ? MAX : created + COOLDOWN;
export const key = (owner,id,lane=0) => Buffer.from(owner).toString('hex')+'/'+lane+'/'+id;

export function indexTransactions({rows,open},count) {
  const indexed = new Map(), slots = new Set();
  let shared = SHARED;
  function add(row,transaction,settled) {
    // open_obligations omits route. Only ordinary withdrawals in fee
    // hold can pass the separate ordinary receipt and reserve checks.
    const lane = settled && row.route === 7 ? (row.zero_for_one ? 1 : 2) : 0;
    const k = key(row.owner,row.id,lane);
    assert.ok(typeof row.id === 'bigint' && row.id > 0n && row.id <= MAX,'invalid owner request');
    assert.ok(Number.isInteger(transaction) && transaction > 0 && transaction <= count &&
      !slots.has(transaction),'duplicate or invalid slot');
    assert.ok(!indexed.has(k),'duplicate owner request in lane');
    if(lane && row.id > 8n) assert.ok(--shared >= 0,'too many shared renewals');
    indexed.set(k,{row,transaction,settled});
    slots.add(transaction);
  }
  for(const item of rows) add(item.record,item.transaction,true);
  for(const item of open) add(item,item.cursor,false);
  assert.equal(indexed.size,count,'incomplete slot cover');
  return {indexed,shared};
}

function memoOf(transaction,id) {
  const memo = Buffer.alloc(24);
  memo.write('rsxswap1');
  memo.writeBigUInt64BE(id,8);
  const slot = transaction-1;
  memo.writeUInt16BE(slot & 65535,16);
  memo.writeUInt16BE(slot >>> 16,21);
  memo[18] = 1;
  memo[19] = 7;
  return Array.from(memo); // Wire Vec<u8> uses an ordinary list.
}

// A renewal can only follow a released full withdrawal of this same
// asset. An accepted payment ends that chain, even at block zero.
function receipt({transaction,row},status,prior,asset,owner,id,matches) {
  const zero_for_one = asset === 0;
  assert.ok(prior && transaction > prior.transaction,'renewal predecessor');
  const previous = prior.operation.status;
  assert.ok(previous.settled && previous.output.state === 5 &&
    previous.output.gross === status.requested,'renewal needs released balance');
  const {funding,output,refund,settled,...terms} = status;
  assert.equal(settled,true,'unfinished renewal');
  matches(terms,{id,route:7,decision:6,zero_for_one,partial:false,minimum:0n,
    used:0n,gross:0n,fee:0n},'renewal terms');
  assert.equal(terms.subaccount.length,0);
  assert.ok(row.created >= (id === 1n ? prior.operation.created : retry(prior.operation.created))
    && row.created < terms.expires && terms.expires - row.created <= 300_000_000_000n,
    'renewal time');
  matches(row,{owner,...terms,liquidity:null,residual:0n},'renewal archive');
  const gross = terms.requested, fee = row['fee'+asset];
  assert.ok(gross > fee,'renewal amount');
  for(const [name,leg] of Object.entries({funding,output,refund})) {
    const {execution,...rest} = leg;
    // Finished transfers may retain their original Takt execution ID.
    if(name !== 'output') assert.equal(execution,null,'unexpected renewal execution');
    if(name !== 'output') matches(rest,{state:0,gross:0n,fee:0n,block:null},'empty renewal leg');
    matches(row[name],rest,'renewal '+name);
  }
  assert.ok([4,5].includes(output.state),'renewal disposition');
  const paid = output.state === 4;
  assert.ok(row.output.sent_at >= row.created,'renewal dispatch time');
  if(paid) assert.ok(typeof output.block?.some === 'bigint' && output.block.some >= 0n,'renewal block');
  else assert.equal(output.block,null,'released renewal block');
  matches(row.output,{asset,gross,fee,net:paid ? gross-fee : 0n,kept:paid ? 0n : gross,
    memo:paid ? memoOf(transaction,id) : []},'renewal payout');
  assert.ok(paid ? row.output.fee_refusals === 0 : [0,1].includes(row.output.fee_refusals),
    'renewal fee refusals');
  return {transaction,operation:{status,created:row.created,op:0,position:0n,order:0n,
    order_state:0,automatic:false,other:null,limit:null}};
}

// A post-prefix withdrawal may also have been an ordinary extension.
// These rows give a lower bound. Only admission_capacity identifies how
// many protected attempts were actually spent.
export function protectedAttempts(rows,capacities) {
  const transfers = [0,0];
  for(const {transaction,operation:{status}} of rows) {
    if(transaction > 32768 && status.route === 5) transfers[Number(!status.zero_for_one)]++;
  }
  return capacities.map(({attempts},i)=>{
    assert.ok(transfers[i] >= 8-attempts,'missing protected withdrawal history');
    return attempts;
  });
}

export async function ownerRenewals(read,context,owner,balances,positions,rows,indexed,shared,matches) {
  const {identity,health,metadata} = context;
  const renewals = [], capacities = [];
  for(const asset of [0,1]) {
    const zero = asset === 0;
    // reason depends on time and policy. Epoch is checked for this
    // observation, then compared by the coordinator at each transition.
    const {reason,epoch,...cap} = await read('renewal_capacity',zero);
    assert.equal(epoch,health.epoch,'renewal epoch');
    const high = cap.next-1n;
    assert.ok(high >= 0n && high <= BigInt(Math.min(SHARED+8,health.admissions)),'renewal high');
    assert.ok(Number.isInteger(cap.attempts) && cap.attempts >= 0 && cap.attempts <= 8,'exit attempts');
    matches(cap,{positions,pending:0,ledger:identity['ledger'+asset],
      fee0:metadata.fee0,fee1:metadata.fee1,available:balances['available'+asset],
      reserved:balances['reserved'+asset],shared_remaining:shared,
      protected_remaining:Math.max(0,8-Number(high))},'renewal capacity');
    let prior;
    if(high) {
      assert.equal(cap.attempts,0,'unused protected attempts');
      assert.equal(positions,0,'renewal owner still has positions');
      prior = rows.slice(-9).findLast(({operation:{status:s}}) =>
        s.route === 5 && s.zero_for_one === zero);
    }
    for(let id=1n; id<=high; id++) {
      const k = key(owner,id,asset+1);
      const item = indexed.get(k);
      assert.ok(item?.settled,'missing completed renewal');
      indexed.delete(k);
      const status = await read('renewal_status',zero,id);
      prior = receipt(item,status,prior,asset,owner,id,matches);
      renewals.push(prior);
    }
    assert.equal(cap.retry_at,high ? retry(prior.operation.created) : 0n,'renewal cooldown');
    if(high) {
      const {state,gross} = prior.operation.status.output;
      assert.equal(cap.available,state === 4 ? 0n : gross,'renewal final balance');
      assert.equal(cap.reserved,0n,'renewal final reserve');
    }
    capacities.push(cap);
  }
  renewals.sort((a,b)=>a.transaction-b.transaction);
  return {renewals,capacities};
}
