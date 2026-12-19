// Existing route 5 only. One owner, original pool creation, ledger and
// default destination per instance. Never probe the other ledger.
import {Principal} from '@icp-sdk/core/principal';
import {admissionResult,nat,route} from '../../test/wallet/accounting.mjs';
import {ownerHistory} from '../../test/wallet/history.mjs';
import {singleAssetExit} from '../../test/wallet/single-exit.mjs';

const MAX=(1n<<64n)-1n;
const amount=n=>nat(n,MAX);
const text=bytes=>Principal.fromUint8Array(bytes).toText();
const requireThat=(ok,message)=>{ if (!ok) throw Error(message); };
const count=(n,max)=>{
  requireThat(Number.isSafeInteger(n)&&n>=0&&n<=max,'Malformed capacity');
  return n;
};

// All eight protected attempts belong to this asset. The last one is
// guarded by pending funding on either ledger and every owned position.
async function protection(call,owner,asset,room,remaining,available,reserved,gross) {
  const ordinary=count(room.ordinary_remaining,0xffff_ffff);
  const terminal=room.exit_only;
  requireThat(BigInt(ordinary)===amount(remaining) && terminal===(ordinary===0)
    && typeof room.extended==='boolean' && (!terminal||room.extended),'Capacity changed');
  const attempts=count(asset?room.exit_attempts1:room.exit_attempts0,8);
  const pending=count(room.pending,65535);
  requireThat(gross>0n && gross<=available,'Only available credit can be withdrawn');
  if (terminal) {
    requireThat(gross===available,'Protected exit requires the full available balance');
    requireThat(attempts>0,'Protected attempts exhausted');
    if (attempts===1) {
      requireThat(!reserved && !pending,'Last attempt requires cleared holds and funding');
      const owned=await call('positions',owner.toUint8Array(),0n,1);
      requireThat(Array.isArray(owned)&&owned.length===0,'Last attempt requires closed positions');
    }
  }
  return {extended:room.extended,terminal,attempts,pending,lastAttempt:terminal&&attempts===1};
}

// Supply the pool's generated Wire module so the selection takes place
// before any update. Never fall back after a failed capacity read or send.
export function capacityExit(options) {
  const {owner,pool,registry,creation,input,ledger,now,wire=options.call.wire,connected=()=>owner}=options;
  const actor=owner.toText(),target=pool.toText(),issuer=registry.toText(),bank=input.toText();
  const guard=()=>requireThat(connected()?.toText()===actor,'Wallet selection changed');
  const call=(method,...args)=>{ guard(); return options.call(method,...args); };
  requireThat(amount(creation)>0n && [owner,pool,registry,input].every(p=>!p.isAnonymous()&&p.toUint8Array().length)
    && new Set([actor,target,issuer,bank]).size===4,'Invalid original pool binding');
  if (!wire?.admission_capacity) {
    // The existing one-ledger client already enforces the older pool's
    // stricter rule against a hold at the ordinary cutoff.
    return {...singleAssetExit({...options,call}),kind:'legacy'};
  }
  const history=ownerHistory({owner,pool,call});
  let current,generation=0;
  function invalidate() {
    current=null;
    return ++generation;
  }
  function check(v) {
    guard();
    requireThat(v===generation,'Wallet selection changed');
  }
  async function snapshot({id,gross,expires},v) {
    check(v);
    const [page,terms,m,b,room]=await Promise.all([
      history.page(MAX,1),call('pool_terms'),call('metadata'),call('balances'),call('admission_capacity'),
    ]);
    const asset=[page.ledger0,page.ledger1].indexOf(bank);
    requireThat(asset>=0 && page.ledger0===text(m.ledger0) && page.ledger1===text(m.ledger1)
      && text(terms.registry)===issuer && terms.creation===creation && amount(terms.epoch),
      'Original pool or ledger changed');
    requireThat(terms.can_exit && [0,1].includes(m.mode),'Exit restricted');
    const high=amount(b.high);
    requireThat(high===page.high && high<MAX && terms.next_request===high+1n && amount(id)===terms.next_request,
      'Review the next owner request number');
    const available=amount(asset?b.available1:b.available0),reserved=amount(asset?b.reserved1:b.reserved0);
    const rights=await protection(call,owner,asset,room,terms.remaining,available,reserved,amount(gross));
    const fee0=amount(m.fee0),fee1=amount(m.fee1),cached=asset?fee1:fee0;
    check(v);
    const fee=amount(await ledger(Principal.fromText(bank)).icrc1_fee());
    requireThat(gross>fee,'Gross must exceed the ledger fee');
    const refresh=fee!==cached;
    const retryAt=refresh?amount(await call('fee_refresh_after')):0n;
    const reviewedAt=amount(await now());
    check(v);
    requireThat(amount(expires)>reviewedAt && expires-reviewedAt<=3_600_000_000_000n,
      'Review expiry must be within one hour');
    return Object.freeze({action:refresh?'refreshAssetFee':'withdraw',...rights,
      pool:target,registry:issuer,creation,owner:actor,destination:actor,ledger:bank,
      ledger0:page.ledger0,ledger1:page.ledger1,asset,mode:m.mode,epoch:terms.epoch,retired:terms.retired,
      id,high,expires,reviewedAt,available,reserved,gross,fee0,fee1,cached,fee,retryAt,
      net:refresh?null:gross-fee});
  }
  async function review(request) {
    const v=invalidate();
    const proposal=await snapshot(request,v);
    check(v);
    current=proposal;
    return current;
  }
  async function confirm(plan) {
    requireThat(plan&&plan===current,'Stale withdrawal review');
    const v=invalidate();
    const fresh=await snapshot(plan,v);
    check(v);
    requireThat(fresh.reviewedAt>=plan.reviewedAt
      && Object.keys(plan).every(k=>k==='reviewedAt'||fresh[k]===plan[k]),
      'Withdrawal details changed. Review again.');
    if (plan.action==='refreshAssetFee') {
      requireThat(fresh.reviewedAt>=plan.retryAt,'Fee refresh is cooling down');
      const accepted=await call('request_asset_fee_refresh',plan.asset);
      return {accepted:accepted===true,next:'review',pool:target,ledger:bank};
    }
    const result=await call('submit_detailed',{id:plan.id,route:route.withdraw,
      zero_for_one:plan.asset===0,amount:plan.gross,minimum:0n,partial:false,
      fee0:plan.fee0,fee1:plan.fee1,expires:plan.expires,subaccount:[]});
    return admissionResult(result);
  }
  return {kind:'capacity',review,confirm,invalidate,lookup:history.lookup};
}
