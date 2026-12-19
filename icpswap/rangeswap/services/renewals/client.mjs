import {Principal} from '@icp-sdk/core/principal';
import {isDeepStrictEqual as same} from 'node:util';
import {ownerJournal} from './journal.mjs';
import {consentRequest,consentText} from './consent.mjs';

const MAX=(1n<<64n)-1n, HORIZON=300_000_000_000n, COOLDOWN=900_000_000_000n;
const check=(v,m)=>{if(!v) throw Error(m);};
const amount=v=>{check(typeof v==='bigint' && v>=0n && v<=MAX,'Expected an unsigned 64-bit integer');return v;};
const count=(v,n)=>{check(Number.isInteger(v)&&v>=0&&v<=n,'Malformed capacity');return v;};
const principal=x=>{
  const p=typeof x==='string'?Principal.fromText(x):x?.toText?x:Principal.fromUint8Array(Uint8Array.from(x));
  check(!p.isAnonymous()&&p.toUint8Array().length>0,'Expected a signed principal');
  return p.toText();
};
const bytes=name=>Principal.fromText(name).toUint8Array();
const freeze=obj=>{
  if(obj && typeof obj==='object') {
    for(const v of Object.values(obj)) freeze(v);
    Object.freeze(obj);
  }
  return obj;
};
const final=state=>['released','paid','declined'].includes(state);
const actions={verify:'verify_renewal_receipt',reconcile:'reconcile_renewal_at',resume:'resume_renewal'};
const states={1:'reserved',2:'sent',3:'unknown',4:'paid',5:'released',8:'disputed'};
const reasons=['ready','invalid_owner','not_exhausted','policy_denied','pending_obligation','below_fee',
  'cooldown','capacity_exhausted'];
function admission(code,reason) {
  if(code===0) return reason==='accepted'||reason==='replayed';
  if(code===1) return reason==='invalid_terms';
  if(code===2) return reason==='conflict';
  if(code===6) return reason==='policy_denied'||reason==='dispatch_paused';
  return code===4 && ['stale_exit_terms','invalid_owner','not_exhausted','pending_obligation',
    'below_fee','cooldown','capacity_exhausted'].includes(reason);
}
const guidance={
  ready:'Review the full available amount, default account and renewal allowance.',
  invalid_owner:'Connect the original signing wallet.',
  not_exhausted:'Review the ordinary or protected withdrawal on this pool first.',
  policy_denied:'Review the original pool policy. Signing is disabled.',
  pending_obligation:'Resolve prior funding, payouts and open positions first.',
  below_fee:'The available amount stays as dust. No transfer can deliver a positive net.',
  cooldown:'Wait until retryAt, then obtain fresh terms and consent.',
  capacity_exhausted:'No further renewal allowance is available. Preserve the original records.',
  inspect:'Inspect this renewal ID. An absent row or timeout is not proof of refusal.',
  refresh_fee:'Review the selected ledger fee refresh separately, then review the withdrawal again.',
  refresh_cooldown:'Wait for the selected ledger fee refresh window.',
};

function timeout(fn,ms) {
  let timer;
  return Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Wallet call timed out')),ms);
  })]).finally(()=>clearTimeout(timer));
}

function scopeOf(identity,owner) {
  const {network,creation}=identity;
  check(typeof network==='string' && /^[a-f0-9]{64}$/.test(network) && amount(creation)>0n &&
    Array.isArray(identity.ledgers) && identity.ledgers.length===2,'Invalid original pool binding');
  const [pool,registry,who,...ledgers]=[identity.pool,identity.registry,owner,...identity.ledgers].map(principal);
  check(new Set([pool,registry,who,...ledgers]).size===5 && ledgers[0]<ledgers[1],'Invalid original ledger order');
  return freeze({network,pool,registry,creation,owner:who,ledgers});
}

export function renewalWallet({identity,owner,actor,ledger,now,path,create=false,timeoutMs=30_000}) {
  const scope=scopeOf(identity,owner),wire=actor.wire;
  check(Number.isSafeInteger(timeoutMs) && timeoutMs>0 && timeoutMs<=300_000,'Invalid timeout');
  check(wire?.renew_withdrawal?.mode==='update' && wire.renewal_capacity?.mode==='query' &&
    wire.renewal_status?.mode==='query' && typeof actor.sign==='function','Matching renewal Wire required');
  function bound() {
    check(principal(actor.principal)===scope.owner && principal(actor.canisterId)===scope.pool &&
      actor.network===scope.network && actor.wire===wire,'Wallet, network or original canister changed');
  }
  bound();
  const log=ownerJournal(path,scope,create);
  let current,generation=0;
  function invalidate(){current=undefined;return ++generation;}
  async function query(method,...args) {
    bound();
    check(wire[method]?.mode==='query','Unexpected wallet query');
    const result=await timeout(()=>actor.query(method,...args),timeoutMs);
    bound();
    return result;
  }
  const clock=async()=>amount(await timeout(now,timeoutMs));
  const select=input=>{
    const i=scope.ledgers.indexOf(principal(input));
    check(i>=0,'Wrong ledger for the original pool');
    return i;
  };
  async function context() {
    const [page,terms,m,b]=await Promise.all([query('operation_page',MAX,1),query('pool_terms'),
      query('metadata'),query('balances')]);
    check(principal(page.pool)===scope.pool && principal(page.owner)===scope.owner &&
      principal(terms.registry)===scope.registry && terms.creation===scope.creation &&
      [page,m].every(x=>principal(x.ledger0)===scope.ledgers[0] && principal(x.ledger1)===scope.ledgers[1]) &&
      amount(page.high)===b.high,'Original pool or owner mismatch');
    return {terms,m,b};
  }
  async function preflight(input) {
    const asset=select(input),zero=asset===0;
    const {version,last}=log.read(),prior=last[asset];
    const [{terms,m,b},r]=await Promise.all([context(),query('renewal_capacity',zero)]);
    const bank=scope.ledgers[asset];
    check(principal(r.ledger)===bank && amount(r.epoch)===terms.epoch && r.epoch>0n &&
      amount(r.fee0)===m.fee0 && amount(r.fee1)===m.fee1 &&
      amount(r.available)===(zero?b.available0:b.available1) && amount(r.reserved)===(zero?b.reserved0:b.reserved1) &&
      reasons.includes(r.reason),'Inconsistent renewal observation');
    const id=amount(r.next),gross=r.available,fee=zero?r.fee0:r.fee1;
    const attempts=count(r.attempts,8),remaining=count(r.protected_remaining,8);
    const shared=count(r.shared_remaining,65_536),pending=count(r.pending,65535),positions=count(r.positions,0xffff_ffff);
    check(id>0n && remaining===(id<=8n?Number(9n-id):0) &&
      (r.reason!=='ready' || attempts===0),'Inconsistent renewal budget');
    const observed=await clock();
    let reason=r.reason,retryAt=amount(r.retry_at),liveFee=null;
    if(prior && !final(prior.state)) reason='inspect';
    else if(!terms.can_exit || ![0,1].includes(m.mode)) reason='policy_denied';
    else if(['ready','below_fee','cooldown'].includes(reason)) {
      if(prior && prior.state!=='declined') {
        check(id>prior.plan.id,'Stale renewal counter');
        const until=prior.sentAt+COOLDOWN;
        if(until>retryAt) retryAt=until;
      }
      if(pending||positions||r.reserved) reason='pending_obligation';
      else if(observed<retryAt) reason='cooldown';
      else if(!remaining && !shared) reason='capacity_exhausted';
      else {
        liveFee=amount(await timeout(()=>ledger(Principal.fromText(bank)).icrc1_fee(),timeoutMs));
        if(gross<=liveFee) reason='below_fee';
        else if(liveFee!==fee) {
          retryAt=amount(await query('fee_refresh_after'));
          reason=observed<retryAt?'refresh_cooldown':'refresh_fee';
        }
      }
    }
    bound();
    if(reason==='ready') check(id>0n && gross>fee && liveFee===fee,'Invalid ready renewal');
    return freeze({scope,asset,ledger:bank,destination:scope.owner,version,ordinaryHigh:b.high,id,
      outstanding:reason==='inspect'?prior.plan.id:null,reason,guidance:guidance[reason],
      gross,reserved:r.reserved,pending,positions,epoch:r.epoch,fee0:r.fee0,fee1:r.fee1,
      fee,liveFee,net:reason==='ready'?gross-fee:null,attempts,remaining,shared,retryAt,
      source:remaining?'protected':shared?'shared':'exhausted',observed});
  }
  function encode(method,args) {
    const codec=wire[method];
    check(codec?.mode==='update' && codec.methodName===method,'Unknown wallet update');
    return Buffer.from(codec.encodeRequest(args)).toString('hex');
  }
  async function proposal(input,expires) {
    const p=await preflight(input);
    check(p.reason==='ready'||p.reason==='refresh_fee',p.guidance);
    const refresh=p.reason==='refresh_fee';
    if(!refresh) check(amount(expires)>p.observed && expires-p.observed<=HORIZON,'Expiry must be within 300 seconds');
    const method=refresh?'request_asset_fee_refresh':'renew_withdrawal';
    const args=refresh?[p.asset]:[{id:p.id,zero_for_one:p.asset===0,ledger:bytes(p.ledger),
      amount:p.gross,fee0:p.fee0,fee1:p.fee1,epoch:p.epoch,expires}];
    return freeze({...p,method,expires:refresh?null:expires,argumentHex:encode(method,args)});
  }

  async function status(asset,id) {
    check(amount(id)>0n,'Expected a positive renewal ID');
    const [_,op]=await Promise.all([context(),query('renewal_status',asset===0,id)]);
    const head={scope,asset,ledger:scope.ledgers[asset],id};
    if(op.id===0n) return freeze({...head,state:'missing'});
    const leg=op.output,state=states[leg.state];
    const gross=amount(leg.gross),fee=amount(leg.fee),block=leg.block?.some??null;
    check(op.id===id && op.route===7 && op.zero_for_one===(asset===0) && op.requested===gross &&
      op.decision===6 && op.funding.state===0 && op.refund.state===0 &&
      op.minimum===0n && op.partial===false && op.subaccount.length===0 &&
      gross>fee && amount(op.expires)>0n && state && op.settled===['paid','released'].includes(state) &&
      (state==='paid'?amount(block)>=0n:leg.block===null),
      'Conflicting renewal receipt');
    return freeze({...head,state,expires:op.expires,gross,fee,net:state==='paid'?gross-fee:0n,
      block,execution:leg.execution?.some??null});
  }
  function match(entry,row) {
    if(!entry || entry.plan.id!==row.id || row.state==='missing') return;
    const p=entry.plan;
    check(p.gross===row.gross && p.fee===row.fee && p.expires===row.expires &&
      p.ledger===row.ledger,'Receipt differs from the signed renewal');
  }
  async function inspect(input,id) {
    const asset=select(input),snapshot=log.read(),prior=snapshot.last[asset];
    const row=await status(asset,id??prior?.plan.id);
    if(prior?.plan.id===row.id && prior.state!=='declined') {
      match(prior,row);
      if(final(prior.state)) check(row.state===prior.state && row.block===prior.block,'Final receipt changed');
      else if(row.state!=='missing' && row.state!==prior.state)
        log.append(snapshot.version,{kind:'result',asset,id:row.id,state:row.state,block:row.block});
    }
    return row;
  }
  async function recovery(input,id,action,block) {
    const asset=select(input),snapshot=log.read();
    const row=await status(asset,id);
    match(snapshot.last[asset],row);
    check(Object.hasOwn(actions,action),'Unsupported recovery action');
    if(action==='resume') check(row.state==='reserved' && row.execution===null,'Only unassigned reservations can resume');
    else {
      amount(block);
      check(row.state==='unknown' || (action==='verify' && row.state==='paid'),'Inspect the original uncertain leg first');
    }
    const method=actions[action],args=[asset===0,id];
    if(action!=='resume') args.push(block);
    return freeze({...row,version:snapshot.version,destination:scope.owner,method,action,
      evidence:action==='resume'?null:block,argumentHex:encode(method,args),observed:await clock()});
  }
  async function prepare(build) {
    const v=invalidate(),plan=await build();
    bound();
    check(v===generation,'Wallet review changed');
    current={plan,build};
    return plan;
  }
  async function consent(plan) {
    check(plan && current?.plan===plan && plan.method!=='request_asset_fee_refresh','Select a current renewal review');
    bound();
    const reply=await timeout(()=>actor.icrc21(consentRequest(plan)),timeoutMs);
    bound();
    check(current?.plan===plan,'Consent changed');
    return consentText(reply);
  }
  async function sign(plan,approve) {
    check(plan && current?.plan===plan,'Stale wallet review');
    const {build}=current,v=invalidate();
    bound();
    const shown=structuredClone(plan);
    if(await timeout(()=>approve(shown),300_000)!==true) return null;
    check(same(shown,plan),'Consent altered');
    const fresh=await build();
    bound();
    check(v===generation && fresh.observed>=plan.observed &&
      same({...plan,observed:fresh.observed},fresh),'Review changed terms');
    const {method,argumentHex,asset,id}=plan;
    const opening=method==='renew_withdrawal',sentAt=await clock();
    bound();
    check(v===generation && sentAt>=fresh.observed && (!opening || sentAt<plan.expires),
      'Wallet changed or consent expired');
    const snapshot=log.append(plan.version,{kind:opening?'intent':'action',asset,plan,at:sentAt});
    let reply;
    try {
      const body=await timeout(()=>{
        bound();
        check(generation===v,'Wallet review changed');
        return actor.sign(method,Uint8Array.from(Buffer.from(argumentHex,'hex')));
      },timeoutMs);
      bound();
      reply=wire[method].decodeResponse(body);
      if(opening) {
        const {code,reason}=reply;
        check(reply.id===id && admission(code,reason),'Malformed admission');
      } else check(typeof reply==='boolean','Malformed action reply');
    } catch {
      return freeze({state:'uncertain',asset,id,method,next:opening?'inspect':'checkOriginalState'});
    }
    if(!opening) {
      log.append(snapshot.version,{kind:'reply',asset,id,method,accepted:reply});
      return freeze({asset,id,method,accepted:reply,next:method==='request_asset_fee_refresh'?'review':'inspect'});
    }
    const state=reply.code===0?'admitted':reply.code===2?'conflict':'declined';
    log.append(snapshot.version,{kind:'result',asset,id,state,reason:reply.reason});
    return freeze({state,asset,id,reason:reply.reason,next:state==='declined'?'review':'inspect'});
  }
  return {preflight,review:(input,expires)=>prepare(()=>proposal(input,expires)),
    reviewRecovery:(input,id,action,block)=>prepare(()=>recovery(input,id,action,block)),
    sign,consent,inspect,invalidate,history:()=>freeze(log.read()),close(){invalidate();log.close();}};
}
