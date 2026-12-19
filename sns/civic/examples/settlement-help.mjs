import {Principal} from '@icp-sdk/core/principal';
// The caller supplies the existing Swap binding and a nanosecond clock.
// A report never moves funds. A continuation can only request work on
// the reviewed settlement. The canister rechecks authority and time.
const SECOND=1_000_000_000n;
const same=(a,b)=>a.length===b.length && a.every((byte,i)=>b[i]===byte);
const hex=bytes=>Buffer.from(bytes).toString('hex');

export async function inspectSettlement(swap, execution, nowNs) {
  const item=(await swap('settlement_status',execution))?.some;
  if(!item || item.id!==execution) throw Error('Unknown settlement');
  const buyer=await swap('buyer',Principal.fromUint8Array(Uint8Array.from(item.owner)));
  if(!same(buyer.owner,item.owner) || buyer.execution?.some!==execution || !buyer.accepted)
    throw Error('Buyer and settlement do not match');
  const {status,stage,operation_id}=item;
  const row={execution,buyer:hex(item.owner),status,stage,operation:operation_id?.some};
  if(status!=='Blocked') return {...row,action:'Inspect'};
  if(stage==='Register') return {...row,action:'Register'};
  if(!['Fund','Collect'].includes(stage) || !operation_id) return {...row,action:'Inspect'};
  const p=(await swap('payment',row.operation))?.some;
  if(!p || p.id!==row.operation || p.failed) throw Error('Check the settlement journal');
  Object.assign(row,{attempts:p.attempts,memo:hex(p.memo),ledger:hex(p.ledger),
    created:p.created_at_time,earliest:p.last_attempt+300n*SECOND,expires:p.created_at_time+23n*3600n*SECOND});
  if(p.block) return {...row,action:'UseReceipt',block:p.block.some};
  const now=await nowNs();
  const action=now>=row.expires || row.earliest>=row.expires ? 'FindReceipt'
    : now<row.earliest ? 'Wait' : 'SameDebit';
  return {...row,action};
}

export async function settlementPage(swap,nowNs,after=0n,limit=32) {
  if(await swap('role')!=='swap') throw Error('Select the Swap canister');
  if(typeof after!=='bigint' || after<0n || !Number.isInteger(limit) || limit<1 || limit>128)
    throw Error('Use a nonnegative buyer cursor and 1 to 128 rows');
  const sale=await swap('sale');
  const rows=await swap('buyers_page',after,limit);
  const review=[];
  for(const buyer of rows) {
    if(buyer.swept) continue;
    if(!buyer.execution) {
      review.push({buyer:hex(buyer.owner),action:'Inspect',status:'Waiting',stage:'Admission'});
      continue;
    }
    const row=await inspectSettlement(swap,buyer.execution.some,nowNs);
    if(row.buyer!==hex(buyer.owner)) throw Error('Buyer changed during review');
    review.push(row);
  }
  const cursor=after+BigInt(rows.length);
  return {phase:sale.phase,settled:sale.settled,buyers:sale.buyers,review,next:cursor<sale.buyers?cursor:null};
}

async function recheck(swap,row,nowNs) {
  if(await swap('role')!=='swap') throw Error('Select the Swap canister');
  const fresh=await inspectSettlement(swap,row.execution,nowNs);
  for(const field of ['buyer','stage','status','action','operation','attempts','memo','ledger','created','earliest','expires','block'])
    if(row[field]!==fresh[field]) throw Error('Settlement changed. Review it again.');
  return fresh;
}

export async function continueReviewed(swap,row,nowNs) {
  if(!['SameDebit','UseReceipt','Register'].includes(row.action))
    throw Error('No safe continuation on this report');
  const fresh=await recheck(swap,row,nowNs);
  return swap('resume_settlement',fresh.execution);
}

// A distinct, explicit action. Never turn a read or a request to replay
// the former bytes into authority to renew a payment after expiry.
export async function recoverReviewed(swap,row,nowNs) {
  if(row.action!=='FindReceipt') throw Error('Review the expired payment first');
  const fresh=await recheck(swap,row,nowNs);
  if(await nowNs()<fresh.expires) throw Error('Wait until the original retry window closes');
  return swap('recover_settlement',fresh.execution,fresh.operation,fresh.created);
}

export function printSettlement(row) {
  const time=ns=>new Date(Number(ns/1_000_000n)).toISOString();
  const title='Buyer '+row.buyer+'   '+row.stage+'   '+row.status+
    (row.execution===undefined?'':'   Execution '+row.execution);
  if(!row.ledger) return title+(row.action==='Register'?'   Retry registration for this buyer.':'');
  const details='   Operation '+row.operation+'   Ledger '+row.ledger+'   Memo '+row.memo;
  const guide={
    UseReceipt:'Use the existing receipt at block '+row.block+'.',
    FindReceipt:'After '+time(row.expires)+', check ledger history. A receipt completes this step. If Swap proves the transfer never posted, recovery sends the same amount once with a new timestamp.',
    Wait:'Wait until '+time(row.earliest)+'. Retry closes at '+time(row.expires)+'.',
    SameDebit:'Only the original transfer can be retried before '+time(row.expires)+'.',
  };
  return title+details+'   '+guide[row.action];
}
