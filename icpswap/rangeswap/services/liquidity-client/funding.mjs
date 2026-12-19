// Only a decoded, well-formed ICRC refusal can open the second attempt.
// In particular an arbitrary Error, Duplicate, malformed response or agent
// rejection cannot establish non-payment.
const one=(v,k)=>v && typeof v==='object' && !Array.isArray(v)
  && Object.keys(v).length===1 && Object.hasOwn(v,k);
const unsigned=n=>typeof n==='bigint'&&n>=0n;
function refusal(err,action) {
  const name=Object.keys(err??{})[0];
  if (!name||!one(err,name)) return false;
  const v=err[name];
  switch(name) {
    case 'GenericError': return unsigned(v?.error_code)&&typeof v?.message==='string';
    case 'TooOld': case 'TemporarilyUnavailable': return v===null;
    case 'BadFee': return unsigned(v?.expected_fee);
    case 'InsufficientFunds': return unsigned(v?.balance);
    case 'CreatedInFuture': return unsigned(v?.ledger_time);
    case 'BadBurn': return action==='stage'&&unsigned(v?.min_burn_amount);
    case 'Expired': return action==='approve'&&unsigned(v?.ledger_time);
    case 'AllowanceChanged': return action==='approve'&&unsigned(v?.current_allowance);
    default: return false;
  }
}

export function outcome(reply,action) {
  if (one(reply,'Ok')&&unsigned(reply.Ok)) return {state:'confirmed',block:reply.Ok};
  if (one(reply,'Err')) {
    if (refusal(reply.Err,action)) return {state:'refused',refusal:reply.Err};
    const block=reply.Err?.Duplicate?.duplicate_of;
    if (one(reply.Err,'Duplicate')&&unsigned(block)) return {state:'duplicate',block};
  }
  return {state:'unknown'};
}

export async function attempt(journal,path) {
  if (!await journal.read(path)) return null;
  const number=await journal.read(path+'/retry') ? 2 : 1;
  const result=await journal.read(path+(number===1?'':'/retry')+'/outcome');
  return {number,...(result??{state:'unknown'})};
}
