// One immutable consent record per job. Each receipt lives with its issuing
// authority. A local checkpoint never establishes payment or mint success.
import {Principal} from '@icp-sdk/core/principal';
import {wallet} from '../../test/wallet/wallet.mjs';
import {funding, nat, payout, receipt, route} from '../../test/wallet/accounting.mjs';
import {pair, range, mintCosts, joinSqrt} from '../../test/wallet/prices.mjs';

import {positionSnapshot, positionTerms, positionRequest} from './positions.mjs';
import {attempt, outcome} from './funding.mjs';
import {resolveCreation, lookup, matchesDeposit, matchesLiquidity, admit} from './routing.mjs';

const U64 = (1n << 64n) - 1n;
const encodePlan = plan => JSON.stringify(plan,(_,value) => typeof value === 'bigint' ? {$bigint:String(value)} : value);
const principal = text => Principal.fromText(text);
const text = bytes => Principal.fromUint8Array(bytes).toText();
const account = (owner, sub) => ({owner: principal(owner), subaccount: sub ? [Uint8Array.from(sub)] : []});
const same = (a,b) => a.length === b.length && a.every((value,i) => value === b[i]);
const requireThat = (ok, reason) => {if (!ok) throw new Error(reason);};
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Inputs are in display order. Persist only plain immutable values, text
// principals and exact integers. Stored snapshots need BigInt support.
function choices({base, quote, feePpm, low, high, expires, mintToleranceBps=0n}) {
  const market = pair(base, quote, feePpm);
  const legs = (market.forward ? [base, quote] : [quote, base]).map(t => {
    const {ledger, decimals, desired, via = 'stage'} = t;
    requireThat(['stage','pull'].includes(via), 'Unknown funding method');
    const sweepGross = t.sweepGross === undefined ? null : nat(t.sweepGross,U64);
    requireThat(sweepGross === null || via === 'stage', 'Explicit sweeps require staging');
    return {ledger: ledger.toText(), decimals, desired: nat(desired, U64), via, sweepGross};
  });
  return {feePpm, ...range(market,low,high), legs, expires: nat(expires,U64),mintToleranceBps:nat(mintToleranceBps,500n)};
}

// Bound both the change in the canonical price (including its reciprocal)
// and the liquidity lost. Round the signed liquidity floor up.
function mintQuote(p,view) {
  const bps=p.mintToleranceBps??0n;
  const x=joinSqrt(p.sqrt)**2n,y=joinSqrt(view.sqrt)**2n;
  const changed=x!==y || p.tick!==view.tick;
  if (changed && (!bps || (x>y?x-y:y-x)*10000n>(x<y?x:y)*bps)) return null;
  let costs;
  try { costs=mintCosts(view.sqrt,p,p.legs.map(t=>t.desired)); }
  catch(e) { if(e instanceof RangeError) return null; throw e; }
  if (costs.liquidity<p.minimum) return null;
  return {changed,sqrt:view.sqrt,tick:view.tick,liquidity:costs.liquidity,debit:costs.debit,
    excess:costs.excess.map((v,i)=>payout(v,p.legs[i].fee)),minimum:p.minimum};
}

function payment(token, t, id, index, expires) {
  const existing = token.available;
  // Motoko takes gross staged sweeps independently of the bounds on mint.
  // An explicit sweep never implies permission to top up the staging account.
  const shortfall = t.desired > existing ? t.desired - existing : 0n;
  const needed = t.sweepGross === null ? shortfall : t.sweepGross > token.fee ? t.sweepGross - token.fee : 0n;
  requireThat(needed >= shortfall && existing + needed <= U64, 'Sweep does not cover mint bounds');
  requireThat(t.sweepGross === null || !needed || token.staged >= t.sweepGross, 'Insufficient staged funds');
  const base = {...t, existing, needed, untouched:existing + needed - t.desired, fee: token.fee};
  if (!needed) return base;
  const r = t.via === 'stage' ? route.stagedDeposit : route.pullDeposit;
  const amount = needed + (r === route.stagedDeposit ? token.fee : 0n);
  const budget = funding(r, token, amount, expires);
  return {...base, id, index, amount, route:r, budget, staged:token.staged,
    allowance:token.allowance, allowanceExpires:token.allowanceExpires};
}

function liquidity(p) {
  const [a,b] = p.legs;
  return {op:1, id:p.mint, position:0n, lower:p.lower, upper:p.upper,
    desired0:a.desired, desired1:b.desired, fee0:a.fee, fee1:b.fee,
    liquidity:[p.minimum & U64, p.minimum >> 64n], minimum0:0n, minimum1:0n,
    other:Principal.anonymous().toUint8Array(), limit:0, order:0n, expires:p.expires, subaccount:[]};
}
function deposit(p, leg) {
  return {id:leg.id, route:leg.route, amount:leg.amount, zero_for_one:leg.index===0,
    minimum:0n, partial:false, fee0:p.legs[0].fee, fee1:p.legs[1].fee,
    expires:p.expires, subaccount:[]};
}

function walletRequest(p, leg, retry) {
  const {budget} = leg;
  const common = {fee:[leg.fee], from_subaccount:[], created_at_time:[p.created],
    memo:[new TextEncoder().encode('rsx-lp-' + leg.id + (retry?'-2':''))]};
  return budget.action === 'stage'
    ? {...common, amount:budget.topUp, to:account(p.pool,p.staging)}
    : {...common, amount:budget.approve, spender:account(p.pool),
        expected_allowance:[leg.allowance], expires_at:[p.expires]};
}

// journal.insert is atomic and returns false without overwriting an existing
// key. One origin must share this journal across tabs and reconnects.
export function liquidityClient({owner, registry, registryCall, registryWire, poolCall, poolWire, ledger, connected, journal, now, decodeLedgerError}) {
  const actor = owner.toText(), registryId = registry.toText();
  requireThat(!owner.isAnonymous() && owner.toUint8Array().length, 'Connect a wallet');
  let generation = 0, current;
  function invalidate() {
    current = null;
    return ++generation;
  }
  function guard(g) {
    requireThat(g === generation && connected().toText() === actor, 'Owner changed or stale approval');
  }
  const key = job => {
    requireThat(typeof job === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(job), 'Invalid job key');
    return [registryId,actor,job].join('/');
  };
  const sent = (p,id) => [registryId,actor,p.pool,p.creation,id].join('/');
  async function snapshot(p) {
    const [a,b] = p.legs.map(t => ({ledger:principal(t.ledger), decimals:t.decimals}));
    const sorted = pair(a,b,p.feePpm);
    const selected=await resolveCreation(registryCall,registryWire??registryCall.wire,p,sorted);
    const pool=selected.pool;
    const call = poolCall(pool);
    const reader = wallet({owner,pool,call,ledger,now,expectedPair:sorted});
    const [observed,terms]=await Promise.all([reader.read(),call('pool_terms')]);
    requireThat(text(terms.registry)===registryId && terms.creation===selected.creation
      && terms.epoch===observed.policy.epoch && terms.fee_ppm===sorted.feePpm && terms.spacing===sorted.spacing
      && (selected.state!=='retired'||terms.retired===true),'Registry or policy changed');
    // The registry can fence entry before the old pool has received the
    // retirement call. Preserve its actual exit policy throughout that gap.
    const view=selected.fenced?{...observed,policy:{...observed.policy,can_deposit:false}}:observed;
    const wire=typeof poolWire==='function'?poolWire(pool):poolWire??call.wire;
    return {call,view,wire,creation:selected.creation};
  }

  async function start(job, options) {
    const g = invalidate();
    guard(g);
    const path = key(job);
    const terms = choices(options);
    const {view, creation} = await snapshot(terms);
    const created = nat(await now(), U64);
    requireThat(terms.expires > created && terms.expires - created <= 3_600_000_000_000n, 'Invalid expiry');
    requireThat(view.policy.can_deposit && !view.policy.retired, 'Deposits disabled');
    requireThat(view.tokens.every(t => t.fee === t.cachedFee), 'Fee refresh required');
    const costs = mintCosts(view.sqrt, terms, terms.legs.map(t => t.desired));
    let next = view.high + 1n;
    const legs = terms.legs.map((t,i) => {
      const row = payment(view.tokens[i], t, next, i, terms.expires);
      if (row.needed) ++next;
      return {...row, excess:payout(costs.excess[i],row.fee)};
    });
    // The pool reserves room when admitting every previous high watermark.
    // These contiguous IDs consume at most one slot per accepted command.
    requireThat(view.policy.remaining >= next - view.high && next <= U64, 'Insufficient admission capacity');
    const plan = freeze({...terms, legs, created, schema:2, operator:actor, beneficiary:actor, registry:registryId,
      pool:view.pool, creation, staging:view.staging, epoch:view.policy.epoch, tick:view.tick,
      sqrt:view.sqrt, active:view.policy.active, quotedLiquidity:costs.liquidity,
      minimum:(costs.liquidity*(10000n-terms.mintToleranceBps)+9999n)/10000n, debit:costs.debit, mint:next});
    guard(g);
    requireThat(await journal.insert(path,plan), 'Already planned. Review the saved job.');
    return plan;
  }

  async function position(job,options) {
    const g=invalidate();
    guard(g);
    const path=key(job);
    const {base,quote,feePpm,action}=options;
    const market=pair(base,quote,feePpm);
    const legs=(market.forward?[base,quote]:[quote,base]).map(t=>({ledger:t.ledger.toText(),decimals:t.decimals}));
    const position=nat(options.position,U64);
    const terms={kind:'position',action,legs,feePpm,schema:2};
    if (options.creation!==undefined) terms.creation=options.creation;
    const {view,creation,call}=await snapshot(terms);
    const created=nat(await now(),U64),expires=nat(options.expires,U64);
    requireThat(expires>created&&expires-created<=3_600_000_000_000n,'Invalid expiry');
    requireThat(view.tokens.every(t=>t.fee===t.cachedFee),'Fee refresh required');
    const saved=positionSnapshot(await call('position',position),position,actor);
    const fields=positionTerms(saved,options,view);
    const plan=freeze({...terms,...fields,legs:legs.map((t,i)=>({...t,fee:view.tokens[i].fee})),
      id:nat(view.high+1n,U64),pool:view.pool,creation,created,expires,operator:actor,
      beneficiary:action==='transfer'?fields.other:actor,
      registry:registryId,staging:view.staging,epoch:view.policy.epoch,tick:view.tick,sqrt:view.sqrt});
    guard(g);
    requireThat(await journal.insert(path,plan),'Already planned. Review the saved job.');
    return plan;
  }

  async function inspect(job,selection) {
    const p = await journal.read(key(job));
    const beneficiary=p?.kind==='position' && p.action==='transfer'?p.other:actor;
    requireThat(p && p.operator===actor && p.beneficiary===beneficiary && p.registry===registryId,'Unknown owner job');
    const {call,view,wire}=await snapshot(p);
    requireThat(same(view.staging,p.staging), 'Staging account changed');
    const step=(action,data={})=>({call,wire,result:freeze({job,plan:p,action,...data})});
    const taken=(takenId,index,row)=>step('stale',{index,takenId,next:'readHistory',
      reason:row?.automatic?'An automatic exit used this request number':'Request number already in use'});
    const conflict = (index,reason) => step('stale',{index,reason});
    const rejected = await journal.read(key(job)+'/rejected');
    if (rejected) return step('refused',rejected);
    const isPosition=p.kind==='position';
    const id=isPosition?p.id:p.mint;
    const fresh=view.policy.epoch===p.epoch && await now()<p.expires
      && view.tokens.every((t,i)=>t.cachedFee===p.legs[i].fee && t.fee===t.cachedFee);
    const quote=isPosition?null:mintQuote(p,view);
    const ready=fresh&&view.policy.can_deposit&&!view.policy.retired&&quote&&same(view.policy.active,p.active);
    for (const [i,t] of p.legs.entries()) {
      if (!t.needed) continue;
      const {status:op,row,skipped}=await lookup(call,wire,view,t.id);
      if (skipped) return taken(t.id,i,row);
      if (op.id) {
        if (!matchesDeposit(op,row,p,t) || (p.schema===2 && !await journal.read(key(job)+'/deposit/'+t.id))) {
          return taken(t.id,i,row);
        }
        if (op.decision===4) return step('refused',{index:i,receipt:receipt(op,view)});
        if (op.decision!==5) {
          const state=op.funding.state;
          if (state===3 && selection?.type==='reconcile' && selection.leg===0) {
            return step('reconcileAt',{selection,index:i,id:t.id,receiptLeg:0,ledger:t.ledger,
              gross:op.funding.gross,fee:op.funding.fee});
          }
          return step(state===3?'reconcile':state===8?'investigate':'pending',
            {index:i,receiptLeg:0,ledger:t.ledger,id:t.id});
        }
        if (op.funding.state!==4 || typeof op.funding.block?.some!=='bigint') return taken(t.id,i,row);
        continue;
      }
      const token=view.tokens[i], stage=t.via==='stage';
      const funded=stage ? token.staged>=t.amount
        : token.allowance>=t.needed+t.fee && (token.allowanceExpires===null||token.allowanceExpires>=p.expires);
      const prior=await attempt(journal,sent(p,t.id));
      const admissible=!!ready && view.high+1n===t.id && view.policy.remaining>=p.mint-view.high
        && view.tokens.every((v,j)=>v.available===p.legs[j].existing+(j<i?p.legs[j].needed:0n))
        && (stage || (token.canApprove && token.wallet>=t.needed+t.fee));
      const unchanged=stage?t.staged===token.staged
        : t.allowance===token.allowance && t.allowanceExpires===token.allowanceExpires;
      const affordable=admissible && !!t.budget.action && unchanged && token.wallet>=t.budget.walletCost;
      if (prior?.state==='unknown'||prior?.state==='duplicate') {
        // Observed funding is enough to authorize a new *pool deposit*
        // separately. It never certifies the missing wallet transaction.
        return step('inspectWallet',{index:i,prior,quote,canUseFunding:admissible&&funded,
          observed:stage?token.staged:token.allowance,allowanceExpires:token.allowanceExpires});
      }
      if (!funded && prior) {
        if (prior.state==='refused') return step('walletRefused',{index:i,quote,refusal:prior.refusal,
          attempt:prior.number,retryAllowed:prior.number===1 && affordable});
        return step('inspectWallet',{index:i,prior,canUseFunding:false});
      }
      if (!admissible) return conflict(i,'Refresh funding, market, request IDs and expiry');
      if (funded) return step('deposit',{index:i,quote});
      if (!affordable) return conflict(i,'Wallet funding terms changed');
      return step(t.budget.action,{index:i,quote});
    }
    const {status:finished,row:entry,skipped}=await lookup(call,wire,view,id);
    if (skipped) return taken(id,null,entry);
    if (finished.id) {
      // No submitted command means there is no receipt to attach, even if
      // the owner, ID, route and expiry coincide with a background exit.
      if (entry?.automatic || !await journal.read(key(job)+(isPosition?'/position':'/mint'))) {
        return taken(id,null,entry);
      }
      const detail=await call('liquidity_receipt',id);
      if (!matchesLiquidity(finished,entry,detail,p)) return taken(id,null,entry);
      const admission=await journal.read(key(job)+'/accepted');
      if (!admission) return step(isPosition?'verifyPosition':'verifyMint');
      const op=receipt(finished,view);
      const holds=op.legs.filter(l=>l.state==='feeHold' && l.execution===null && l.gross>l.agreedFee)
        .map(l=>({index:l.index,ledger:l.ledger,agreedFee:l.agreedFee,currentFee:view.tokens[l.index-1].fee,
          gross:l.gross,choices:['verifyOriginalFee',...(view.policy.can_exit?['returnFee']:[]),
            ...(wire?.request_fee_refresh?['refreshFees']:[])]}));
      if (['returnFee','refreshFees','verifyOriginalFee'].includes(selection?.type)) {
        const held=holds.find(l=>l.index===selection.leg);
        requireThat(held?.choices.includes(selection.type),'No eligible fee refusal');
        return step(selection.type,{selection,receiptLeg:held.index,receipt:op,
          credit:held.gross,ledger:held.ledger,agreedFee:held.agreedFee,currentFee:held.currentFee});
      }
      if (selection?.type==='reconcile') {
        const leg=op.legs.find(l=>l.index===selection.leg && l.next==='reconcile');
        if (leg) return step('reconcileAt',{selection,id,receiptLeg:leg.index,ledger:leg.ledger,
          gross:leg.gross,fee:leg.agreedFee});
      }
      const fix=op.legs.find(l=>l.next==='reconcile')
        ?? op.legs.find(l=>l.next==='resume'||l.next==='verifyOriginalFee');
      return step(op.settled?'complete':'settling',{position:detail.position,order:detail.order,
        orderState:detail.state,receipt:op,repair:fix?.next,receiptLeg:fix?.index,holds,
        admission:admission===true?{code:0}:admission});
    }
    if (isPosition) {
      const row=await call('position',p.position);
      const exit=![2,7].includes(p.op);
      if (!fresh || !row.id || text(row.owner)!==actor || view.high+1n!==id
          || !(exit?view.policy.can_exit:view.policy.can_deposit&&!view.policy.retired)
          || (!view.policy.remaining && p.remaining!==0n) || (p.op===7&&!view.policy.orders)
          || view.tick!==p.tick || !same(view.sqrt,p.sqrt) || view.tokens.some((t,i)=>t.available<p.desired[i])
          || encodePlan(positionSnapshot(row,p.position,actor))!==encodePlan(p.snapshot)) {
        return conflict(null,'Refresh position owner, price, approval or order state');
      }
      return step('position');
    }
    if (!ready || view.high + 1n !== p.mint || !view.policy.remaining
        || view.tokens.some((t,i) => t.available < p.legs[i].desired)) {
      return conflict(null,'Keep any confirmed deposits and request a new mint preview');
    }
    return step('mint',{quote});
  }

  async function review(job) {
    const g = invalidate();
    guard(g);
    const {result} = await inspect(job);
    guard(g);
    current = result;
    return result;
  }

  async function reviewChoice(job,type,leg,block) {
    const g=invalidate();
    guard(g);
    const hint=type==='reconcile';
    requireThat(leg===1||leg===2||(hint&&leg===0),'Invalid receipt leg');
    const selection=hint?{type,leg,block:nat(block,U64)}:{type,leg};
    const {result,wire}=await inspect(job,selection);
    guard(g);
    if (hint) {
      requireThat(result.action==='reconcileAt' && (!wire||wire.reconcile_at),'No eligible unknown receipt');
    } else requireThat(result.action===type,'No eligible fee refusal');
    current=result;
    return result;
  }

  async function dispatch(approved,mode) {
    const retry=mode==='retry', useFunding=mode==='useFunding';
    requireThat(current && current === approved, 'Review this step before confirming');
    const g = invalidate();
    guard(g);
    const {job,plan:p,action,index} = approved;
    const {result,call,wire}=await inspect(job,approved.selection);
    guard(g);
    requireThat(encodePlan(result)===encodePlan(approved),'Stale preview. Review the current step.');
    const leg=p.legs[index];
    const id=p.kind==='position'?p.id:p.mint;
    if (useFunding) requireThat(action==='inspectWallet' && result.canUseFunding,'No observed wallet funding');
    if (retry) requireThat(action==='walletRefused' && result.retryAllowed,'No authorized wallet retry');
    if (!retry && action==='walletRefused') throw Error('An explicit retry is required');
    if (action==='stage'||action==='approve'||retry) {
      const method=leg.budget.action;
      const path=sent(p,leg.id)+(retry?'/retry':'');
      const claimed=await journal.insert(path,{job,index,action:method});
      requireThat(claimed,'Inspect pending wallet transfer');
      guard(g);
      const token=ledger(principal(leg.ledger)), request=walletRequest(p,leg,retry);
      let reply;
      try {
        reply=await (method==='stage'?token.icrc1_transfer(request):token.icrc2_approve(request));
      } catch(error) {
        // Only a trusted adapter can distinguish an agent's authenticated
        // typed ledger response from a timeout, trap or delivery error.
        reply=await decodeLedgerError?.(error);
        if (!reply) {
          await journal.insert(path+'/outcome',{state:'unknown'});
          throw error;
        }
      }
      await journal.insert(path+'/outcome',outcome(reply,method));
      return reply;
    }
    if (action === 'deposit'||useFunding) {
      await journal.insert(key(job)+'/deposit/'+leg.id,true);
      guard(g);
      const admission=await admit(call,wire,'submit',deposit(p,leg));
      const {code}=admission;
      if (code!==0) await journal.insert(key(job)+'/rejected',{phase:'deposit',index,code,admission});
      return mode==='detailed'?admission:code;
    }
    if (action === 'reconcile') return call('reconcile',leg.id,0);
    if (action==='reconcileAt') return call('reconcile_at',result.id,result.receiptLeg,result.selection.block);
    if (action==='refreshFees') return call('request_fee_refresh');
    if (action==='verifyOriginalFee') return call('resume',id);
    if (action==='returnFee') return call('return_refused',id,result.receiptLeg);
    if (action === 'settling' && result.repair === 'reconcile') return call('reconcile',id,result.receiptLeg);
    if (action === 'settling' && ['resume','verifyOriginalFee'].includes(result.repair)) return call('resume',id);
    const isPosition=p.kind==='position';
    requireThat((isPosition?['position','verifyPosition']:['mint','verifyMint']).includes(action),
      'This step has no automatic action');
    await journal.insert(key(job)+(isPosition?'/position':'/mint'),true);
    guard(g);
    const admission=await admit(call,wire,'liquidity',isPosition?positionRequest(p):liquidity(p));
    const {code}=admission;
    if (code===0) await journal.insert(key(job)+'/accepted',admission);
    else await journal.insert(key(job)+'/rejected',{phase:action,code,admission});
    return mode==='detailed'?admission:code;
  }
  return {start,position,review,invalidate,
    reviewFeeReturn:(job,leg)=>reviewChoice(job,'returnFee',leg),
    reviewFeeRefresh:(job,leg)=>reviewChoice(job,'refreshFees',leg),
    reviewFeeVerification:(job,leg)=>reviewChoice(job,'verifyOriginalFee',leg),
    reviewReconcile:(job,leg,block)=>reviewChoice(job,'reconcile',leg,block),
    confirmDetailed:step=>dispatch(step,'detailed'),
    confirm:step=>dispatch(step),retry:step=>dispatch(step,'retry'),useFunding:step=>dispatch(step,'useFunding')};
}
