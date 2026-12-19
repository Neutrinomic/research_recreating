// Disposable PocketIC sessions only. Each batch can continue one reviewed
// search. It has no entry point for sending, resuming or retrying a payment.
import {isDeepStrictEqual} from 'node:util';
const hex=x=>Buffer.from(x.toUint8Array?.()??x).toString('hex');
const maxU64=(1n<<64n)-1n;
const natural=x=>typeof x==='bigint' && x>=0n && x<=maxU64;
const changed='Review the current blocked withdrawal again.';
const uncertain='Stop and check the original payment before continuing.';

export function withdrawalChecks(env,owner,seat) {
  if(!natural(seat)||!seat||owner.isAnonymous()) throw Error('Select your neuron.');
  const {config:c,pic,call}=env;
  const gov=(...args)=>call('governance',owner,...args);
  let selected=null;

  async function current() {
    if(await gov('role')!=='governance') throw Error('Select Civic governance.');
    const n=(await gov('get_neuron',seat))?.some;
    if(!n||n.id!==seat||hex(n.owner)!==hex(owner)) throw Error('Select your neuron.');
    const x=(await gov('neuron_exit',seat))?.some;
    if(!x||!['Disburse','Fees'].includes(x.stage)||x.block!==null||x.failed||
       !n.withdrawing||!natural(x.generation)||!natural(x.execution)||!natural(x.operation_id))
      throw Error(changed);
    const vault=(await gov('neuron_account',seat))?.some;
    const s=(await gov('payment_status',x.execution))?.some;
    if(!s||s.id!==x.execution||s.status!=='Blocked'||s.stage!=='Transfer'||
       s.operation_id!==x.operation_id||s.block!==null) throw Error(changed);
    const p=(await gov('payment',x.operation_id))?.some;
    if(!p||p.id!==x.operation_id||p.block!==null||p.failed||p.attempts<1||
       !natural(p.created_at_time)||!natural(p.fee)||!natural(p.gross)||!natural(n.stake)||
       p.fee!==c.token_fee||p.gross<=p.fee||p.gross>n.stake||
       hex(p.ledger)!==hex(c.token)||hex(p.sender)!==hex(c.governance)||
       vault?.length!==32||hex(p.from)!==hex(vault)||!p.memo.length||
       ![0,32].includes(p.sub.length)||!hex(p.to)||
       (x.stage==='Fees' && (hex(p.to)!==hex(c.governance)||p.sub.length||p.gross!==n.fees)))
      throw Error(changed);
    const timing=(await gov('payment_retry_window',x.execution))?.some;
    const ms=await pic.getTime();
    if(!timing||timing.expires_ns!==p.created_at_time+23n*3600n*1000000000n) throw Error(changed);
    if(typeof ms!=='number'||ms<0||!Number.isSafeInteger(Math.floor(ms))) throw Error('Unavailable replica time.');
    // PocketIC can return fractional milliseconds. Round down before checking expiry.
    const now=BigInt(Math.floor(ms))*1000000n;
    if(!natural(now)) throw Error('Unavailable replica time.');
    if(now<timing.expires_ns) throw Error('Wait for the 23-hour retry window to end.');
    return Object.freeze({seat,owner:hex(owner),stage:x.stage,operation:p.id,execution:x.execution,
      generation:x.generation,created:p.created_at_time,attempts:p.attempts,ledger:hex(c.token),
      sender:hex(p.sender),vault:hex(p.from),recipient:hex(p.to),sub:hex(p.sub),memo:hex(p.memo),
      gross:p.gross,fee:p.fee,net:p.gross-p.fee});
  }

  async function review() {
    selected=null;
    const row=await current();
    selected=row;
    return row;
  }

  async function check(row,limit,onProgress=()=>{}) {
    const saved=selected;
    selected=null;
    if(!saved||saved!==row) throw Error(changed);
    if(!Number.isSafeInteger(limit)||limit<1||limit>128) throw Error('Choose a limit from 1 to 128.');
    let last=maxU64+1n;
    for(let calls=1;calls<=limit;calls++) {
      if(!isDeepStrictEqual(row,await current())) throw Error(changed);
      const result=await gov('recover_withdrawal',row.operation,row.created);
      if(result?.operation!==row.operation||!natural(result.next_end)) throw Error(uncertain);
      const {status,block,next_end}=result;
      if(status==='Scanning') {
        if(block!==null||next_end===0n||next_end>=last) throw Error(uncertain);
        last=next_end;
        await onProgress({calls,next_end});
        if(calls<limit) continue;
      } else if(next_end!==0n||
        !(status==='Released' ? block===null : status==='Receipt'&&natural(block?.some))) {
        throw Error(uncertain);
      }
      return {status,calls,next_end,block:block?.some??null,operation:row.operation};
    }
  }
  return {review,check};
}
