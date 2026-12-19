import {isDeepStrictEqual as same} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {admissionResult} from '../../../test/wallet/accounting.mjs';
import {capacityExit,guardedRequest} from '../../guarded-exit/client.mjs';
import {check,pin,text} from '../inventory.mjs';
import {refundRunner} from '../runner.mjs';

const principal=value=>Principal.fromText(text(value));
const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const reads=new Set(['operation','operation_page','balances','metadata','pool_terms','positions',
  'staging_subaccount','admission_capacity','fee_refresh_after']);

// This wrapper preserves the original one-job journal, including unresolved
// legacy attempts. No operator credentials, deposit methods or approvals enter
// the owner client. Require an authenticated adapter for the original pool.
export function indexedRefund({identity,owner,actor,ledger,now,directory}) {
  const scope=pin(identity),who=text(owner),{network,wasm}=identity;
  const wire=actor.wire;
  check(digest(network) && digest(wasm) && wire?.withdraw_guarded && wire.admission_capacity &&
    wire.submit_detailed && wire.verify_receipt && wire.reconcile_at,'Original guarded Wire required');
  function bound() {
    check(text(actor.principal)===who && text(actor.canisterId)===scope.pool &&
      actor.network===network && actor.wasm===wasm && actor.wire===wire,'Wallet, network or original pool changed');
  }
  async function call(method,...args) {
    bound();
    check(reads.has(method)||['verify_receipt','reconcile_at','withdraw_guarded'].includes(method),
      'Unexpected refund method');
    const reply=await actor.call(method,...args);
    bound();
    return reply;
  }
  // Delegate economic intent persistence, locking and settlement to the
  // existing journal. No legacy submission may leave this process.
  function runner(consent=null) {
    return refundRunner({identity:scope,owner:principal(who),now,directory,actor:{
      wire,
      get principal(){return actor.principal;},
      get canisterId(){return actor.canisterId;},
      async call(method,...args) {
        if(method!=='submit_detailed') {
          check(method!=='withdraw_guarded','Unreviewed guarded submission');
          return call(method,...args);
        }
        check(consent && !consent.sent && same(args,[consent.economic.request]),'Unreviewed refund');
        consent.sent=true;
        const reply=admissionResult(await call('withdraw_guarded',structuredClone(consent.plan.request)));
        check(reply.code!==0 || reply.high>=consent.plan.request.id,'Incomplete admission receipt');
        return reply;
      },
    }});
  }
  const read=runner();
  async function prepare(slip,expires) {
    bound();
    check(slip.complete===true && slip.canClear===false && slip.owner===who && same(pin(slip),scope) &&
      slip.network===network && slip.wasm===wasm && slip.canExit===true && slip.held===false &&
      [slip.positions,slip.orders,slip.unsettled,slip.returns,slip.funding].every(x=>x===0),
      'Incomplete, held or foreign refund');
    const economic=await read.preview(slip,expires);
    if(!economic) return null;
    const flow=capacityExit({owner:principal(who),pool:principal(scope.pool),registry:principal(scope.registry),
      creation:scope.creation,input:principal(economic.ledger),connected:()=>principal(actor.principal),
      wire,now,ledger,call});
    const {id}=economic.request;
    const p=await flow.review({id,gross:economic.gross,expires});
    check(p.action==='withdraw' && p.guarded && p.retired && p.mode===1 && p.pending===0 &&
      p.reserved===0n && p.available===economic.gross && p.net===economic.net &&
      p.destination===who && p.asset===economic.asset && p.high===slip.high &&
      same([p.fee0,p.fee1],slip.fees),'Recheck selected ledger fee, holds and retirement');
    const plan={method:'withdraw_guarded',network,wasm,scope:structuredClone(economic.scope),
      version:economic.version,revision:economic.revision,asset:p.asset,ledger:p.ledger,
      destination:who,subaccount:[],gross:p.gross,fee:p.fee,net:p.net,lastAttempt:p.lastAttempt,
      dust:slip.available.map((v,i)=>v<=slip.fees[i]?v:0n),request:guardedRequest(p)};
    return {economic,plan,sent:false};
  }
  async function preview(slip,expires) {
    return (await prepare(structuredClone(slip),expires))?.plan??null;
  }
  async function authorize(slip,expires,approve) {
    const snapshot=structuredClone(slip);
    const consent=await prepare(snapshot,expires);
    if(!consent) return null;
    const shown=structuredClone(consent.plan);
    if(await approve(shown)!==true) return null;
    check(same(shown,consent.plan) && same(snapshot,slip),'Refund consent changed');
    check(same(await prepare(snapshot,expires),consent),'Review changed refund terms');
    return runner(consent).authorize(snapshot,expires,review=>same(review,consent.economic));
  }
  return {preview,authorize,recover:read.recover,history:read.history,verifyReceipt:read.verifyReceipt};
}
