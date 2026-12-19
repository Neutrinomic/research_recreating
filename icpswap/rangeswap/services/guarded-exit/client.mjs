import {Principal} from '@icp-sdk/core/principal';
import {capacityExit as previous} from '../exit-capacity/client.mjs';

const check=(condition,message)=>{ if(!condition) throw Error(message); };

// Encode exactly this argument for ICRC-21 and sign the original reviewed plan.
// The only possible destination is the signing principal's default account.
export function guardedRequest(plan) {
  check(plan?.guarded && plan.action==='withdraw','Expected a guarded withdrawal');
  return {id:plan.id,zero_for_one:plan.asset===0,ledger:Principal.fromText(plan.ledger).toUint8Array(),
    amount:plan.gross,fee0:plan.fee0,fee1:plan.fee1,expires:plan.expires,
    storage_mode:plan.terminal?2:plan.extended?1:0,attempts:plan.attempts,
    available:plan.available,reserved:plan.reserved,pending:plan.pending,epoch:plan.epoch};
}

// Reuse the pinned owner/history/fee/position checks. Scope the transport to one
// review so an overlapping confirmation cannot inherit another plan's guards.
export function capacityExit(options) {
  const wire=options.wire??options.call.wire;
  const guarded=Boolean(wire?.withdraw_guarded);
  check(guarded || wire?.submit_detailed,'Supply the installed Wire method table');
  check(!guarded || wire.admission_capacity,'Guarded withdrawal requires capacity support');
  const base=previous(options);
  if(!guarded) return {...base,guarded:false};
  let active;
  function invalidate() {
    active?.flow.invalidate();
    active=undefined;
  }
  async function review(request) {
    invalidate();
    const session={confirmed:false,sent:false};
    function call(name,...args) {
      if(name!=='submit_detailed') {
        check(name!=='withdraw_guarded' && (wire[name]?.mode!=='update' || name==='request_asset_fee_refresh'),
          'Unexpected withdrawal method');
        return options.call(name,...args);
      }
      check(session===active && session.confirmed && !session.sent,'Stale withdrawal review');
      const g=guardedRequest(session.plan);
      const [old]=args;
      check(args.length===1 && old.route===5 && old.id===g.id && old.zero_for_one===g.zero_for_one
        && old.amount===g.amount && old.fee0===g.fee0 && old.fee1===g.fee1 && old.expires===g.expires
        && old.minimum===0n && old.partial===false && old.subaccount.length===0,'Withdrawal terms changed');
      session.sent=true;
      return options.call('withdraw_guarded',g);
    }
    session.flow=previous({...options,wire,call});
    active=session;
    session.original=await session.flow.review(request);
    check(active===session,'Stale withdrawal review');
    session.plan=Object.freeze({...session.original,guarded:true});
    return session.plan;
  }
  async function confirm(plan) {
    const session=active;
    check(plan && session?.plan===plan && !session.confirmed,'Stale withdrawal review');
    session.confirmed=true;
    const result=await session.flow.confirm(session.original);
    return result.reason==='stale_exit_terms'?Object.freeze({...result,next:'review'}):result;
  }
  return {kind:base.kind,guarded,review,confirm,invalidate,lookup:base.lookup};
}
