import {Principal} from '@icp-sdk/core/principal';
import {resolvePool} from '../../test/wallet/wallet.mjs';
import {admissionResult,nat} from '../../test/wallet/accounting.mjs';

const U64=(1n<<64n)-1n;
const text=b=>Principal.fromUint8Array(b).toText();
const anonymous=Principal.anonymous().toText();
const check=(condition,message)=>{ if(!condition) throw Error(message); };
const same=(a,b)=>a?.length===b.length && b.every((v,i)=>a[i]===v);

// Selected creation and pair must agree. Absence, a transient lookup error
// or a changed canister ID never authorizes switching to a replacement.
export async function resolveCreation(registryCall,registryWire,p,market) {
  const pinned=p.creation!==undefined;
  if (pinned) check(nat(p.creation,U64)>0n,'Invalid creation');
  const useIndex=pinned && (!registryWire||!!registryWire.pool_by_creation);
  const query=useIndex ? ()=>registryCall('pool_by_creation',p.creation) : registryCall;
  const selected=await resolvePool(query,market);
  const fenced=selected.state==='retiring'||selected.state==='retired';
  const exit=p.kind==='position' && !['increase','place'].includes(p.action);
  check(market.forward && (selected.state==='active'||(fenced&&(exit||!!p.pool))),'Pair is unavailable');
  check(nat(selected.creation,U64)>0n && (!pinned||selected.creation===p.creation)
    && (!p.pool||selected.pool.toText()===p.pool),'Pool changed or wrong creation');
  check(!selected.pool.isAnonymous() && selected.pool.toUint8Array().length,'Invalid pool address');
  return {...selected,fenced};
}

// An operation page is a single caller-bound projection. A gap may return
// the following row, so never associate the next owner's request with this ID.
export async function lookup(call,wire,view,id) {
  if (!wire?.operation_page) return {status:await call('operation',id)};
  const page=await call('operation_page',id-1n,1);
  check(text(page.owner)===view.owner && text(page.pool)===view.pool
    && text(page.ledger0)===view.ledger0 && text(page.ledger1)===view.ledger1,
    'Operation history scope changed');
  const row=page.rows[0];
  check(page.rows.length<=1 && (!row||row.status.id>=id && row.status.id<=page.high),'Malformed history page');
  return row?.status.id===id?{status:row.status,row}:{status:{id:0n},skipped:page.high>=id};
}

export function matchesDeposit(op,row,p,t) {
  return op.id===t.id && op.route===t.route && op.zero_for_one===(t.index===0)
    && op.requested===t.amount && op.expires===p.expires && op.subaccount?.length===0
    && op.minimum===0n && op.partial===false && [1,4,5].includes(op.decision)
    && op.funding?.gross===t.needed+t.fee && op.funding.fee===t.fee
    && (!row||(!row.automatic && row.op===0 && row.position===0n));
}

export function matchesLiquidity(status,row,detail,p) {
  const isPosition=p.kind==='position', op=isPosition?p.op:1;
  if (status.id!==(isPosition?p.id:p.mint) || status.route!==6 || status.decision!==7
      || status.expires!==p.expires || !same(status.subaccount,p.subaccount??[])
      || !detail?.position || (isPosition&&detail.position!==p.position)
      || detail.paid0!==status.output?.gross || detail.paid1!==status.refund?.gross
      || (op===8 && detail.order!==p.order)) return false;
  const legs=[status.output,status.refund];
  if (legs.some((l,i)=>l.gross && l.fee!==p.legs[i].fee)) return false;
  if ([3,4,8].includes(op) && legs.some((l,i)=>l.gross<p.minimum[i])) return false;
  if ([5,6,7].includes(op) && legs.some(l=>l.gross)) return false;
  if (!row) return true;
  return !row.automatic && row.op===op && row.position===detail.position && row.order===detail.order
    && row.order_state===detail.state && (row.other===null?anonymous:text(row.other.some))===(p.other??anonymous)
    && (row.limit?.some??null)===(op===7?p.limit:null);
}

// Decide the method from the trusted generated interface before signing.
// A missing reply is never a reason to submit the alternate update.
export async function admit(call,wire,method,request) {
  const detailed=method+'_detailed';
  if (wire?.[detailed]) {
    const reply=admissionResult(await call(detailed,request));
    check(reply.code!==0||reply.high>=request.id,'Inspect the admission outcome');
    return reply;
  }
  const code=await call(method,request);
  check(Number.isInteger(code)&&code>=0&&code<=255,'Inspect the admission outcome');
  return {code};
}
