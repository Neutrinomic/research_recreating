// Use only the trusted binding and clock of the disposable local sale.
// The canister determines every block, ledger and possible debit.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {inspectSettlement, recoverReviewed} from '../../civic/examples/settlement-help.mjs';

const {Principal}=createRequire(new URL('../../civic/test/package.json',import.meta.url))('@icp-sdk/core/principal');
const hex = bytes => Buffer.from(bytes).toString('hex');
const maxU64=(1n<<64n)-1n;
const natural = x => typeof x==='bigint' && x>=0n && x<=maxU64;

export async function reviewExpired(swap, execution, nowNs) {
  if(await swap('role')!=='swap') throw Error('Select the Swap canister');
  const row=await inspectSettlement(swap,execution,nowNs);
  if(row.action!=='FindReceipt'||await nowNs()<row.expires)
    throw Error('Only expired, blocked settlement transfers can be recovered here');
  const p=(await swap('payment',row.operation))?.some;
  const cfg=await swap('config');
  const token=row.stage==='Fund';
  // Rebuild the staking or deposit subaccount from the original owner.
  // Read accepted ICP, not the current escrow which may include surplus.
  const owner=Uint8Array.from(Buffer.from(row.buyer,'hex'));
  const bid=await swap('buyer',Principal.fromUint8Array(owner));
  const sale=await swap('sale');
  if(sale.phase!=='Committed'||!natural(sale.raised)||!natural(cfg.pool)||
     !natural(bid.accepted)||bid.accepted===0n||bid.accepted>sale.raised||
     hex(bid.owner)!==row.buyer||bid.execution?.some!==execution||bid.swept)
    throw Error('Buyer or committed sale changed during review');
  const account=createHash('sha256').update(token?'civic/stake/v1\0':'civic/swap/v1\0')
                    .update(owner).digest('hex');
  const allocation=cfg.pool*bid.accepted/sale.raised;
  if(!p || p.gross!==(token?allocation:bid.accepted) ||
     hex(token?p.sub:p.from)!==account ||
     (token ? bid.funding_operation!==null || bid.neuron!==0n || bid.stake!==0n :
              !bid.funding_operation || bid.neuron===0n || bid.stake!==allocation-cfg.token_fee) ||
     bid.sweep_operation!==null || p.block!==null || p.failed || p.id!==row.operation ||
     p.created_at_time!==row.created || p.attempts!==row.attempts ||
     hex(p.sender)!==hex(cfg.swap) || hex(p.to)!==hex(cfg.governance) ||
     hex(p.ledger)!==row.ledger || hex(p.ledger)!==hex(token?cfg.token:cfg.icp) ||
     hex(p.memo)!==row.memo || p.fee!==(token?cfg.token_fee:cfg.icp_fee) ||
     !natural(p.gross) || !natural(p.fee) || p.gross<=p.fee ||
     p.from.length!==(token?0:32) || p.sub.length!==(token?32:0))
    throw Error('Ledger or terms changed during review');
  return Object.freeze({...row,accepted:bid.accepted,raised:sale.raised,pool:cfg.pool,asset:token?'CIV':'ICP',gross:p.gross,net:p.gross-p.fee,fee:p.fee,
    sender:hex(p.sender),from:hex(p.from),to:hex(p.to),sub:hex(p.sub)});
}

export async function recoverBatch(swap, selection, nowNs, maxCalls=256, onProgress=()=>{}) {
  if(!Number.isSafeInteger(maxCalls)||maxCalls<1||maxCalls>256) throw Error('Choose a limit from 1 to 256');
  const row=Object.freeze({...selection});
  let previous=maxU64+1n;
  for(let calls=1; calls<=maxCalls; calls++) {
    // Recheck the exact selected terms before each authorized continuation.
    const current=await reviewExpired(swap,row.execution,nowNs);
    if(Object.keys(current).some(key=>current[key]!==row[key]))
      throw Error('Payment changed. Review the current settlement.');
    const result=await recoverReviewed(swap,row,nowNs);
    if(result?.operation!==row.operation || !natural(result.next_end))
      throw Error('Unexpected operation. Refresh before continuing.');
    const {status,next_end,block}=result;
    if(status==='Scanning') {
      if(block!==null || next_end===0n || next_end>=previous)
        throw Error('History search did not advance. Refresh before continuing.');
      previous=next_end;
      await onProgress({calls,next_end});
      if(calls===maxCalls) return {status,calls,next_end,operation:row.operation};
      continue;
    }
    if(next_end!==0n || !(status==='Held' ? block===null
            : ['Renewed','Receipt'].includes(status) && natural(block?.some)))
      throw Error('Uncertain payment response. Check the original operation.');
    return {status,calls,operation:row.operation,block:block?.some??null};
  }
}

// PocketIC returns a Number of milliseconds with a possible fractional part.
// A sub-millisecond wait is safe. Swap always checks the authoritative clock.
export function replicaNs(ms) {
  if(typeof ms!=='number'||!Number.isSafeInteger(Math.floor(ms))||ms<0)
    throw Error('Unavailable replica time');
  const ns=BigInt(Math.floor(ms))*1_000_000n;
  if(!natural(ns)) throw Error('Unavailable replica time');
  return ns;
}
