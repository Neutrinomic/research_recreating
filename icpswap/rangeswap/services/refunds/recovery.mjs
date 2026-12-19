// The release update only moves a confirmed refusal back into owner credit.
// A separate action refreshes prices. Only authorize() can withdraw credit.
import {isDeepStrictEqual as same} from 'node:util';
import {check, bytes, staging} from './inventory.mjs';

const U64 = (1n << 64n) - 1n;
const uint = n => typeof n === 'bigint' && n >= 0n && n <= U64;
const stagedState = {1:'pending',2:'unknown',3:'paid',4:'refused',5:'disputed'};
const ended = state => ['paid','declined','refused'].includes(state);

export function exitRecovery({scope,log,call,checkBinding,recover,now,supports}) {
  const requireMethod = name => check(supports(name), 'Pool client does not advertise ' + name);
  async function ready() {
    const {can_exit,can_deposit,metadata:m} = await checkBinding();
    check(can_exit && !can_deposit && m.mode === 1, 'Exit policy blocked');
    return {revision:m.records, fees:[m.fee0,m.fee1]};
  }
  async function confirm(preview, approve) {
    const plan = await preview();
    if (!plan) return null;
    const displayed = structuredClone(plan);
    if (await approve(displayed) !== true) return null;
    check(same(displayed,plan), 'Review changed during confirmation');
    check(same(plan,await preview()), 'Review changed, refresh the original pool');
    const snapshot = await log.load();
    check(snapshot.events.length === plan.version, 'Concurrent journal change');
    return {plan,snapshot};
  }

  // This also handles a pre-existing obligation (including an LP exit)
  // created before the local journal. The authoritative operation is required.
  async function previewReturn(id, leg) {
    requireMethod('return_refused');
    check(uint(id) && id > 0n && [1,2].includes(leg), 'Invalid original payout');
    const {events} = await log.load();
    const meta = await ready();
    const op = await call('operation',id);
    const payment = leg === 1 ? op.output : op.refund;
    check(op.id === id && !op.settled && payment?.state === 7 && payment.block === null &&
      payment.execution === null && uint(payment.gross) && uint(payment.fee) && payment.gross > payment.fee,
      'A definitive unassigned BadFee hold is required');
    const input = op.zero_for_one ? 0 : 1;
    const asset = op.route === 6 ? leg-1 : leg === 1 && op.route !== 5 ? 1-input : input;
    return {action:'return-refused',scope:structuredClone(scope), version:events.length,...meta,
      id,leg,asset,ledger:scope.ledgers[asset],gross:payment.gross,originalFee:payment.fee,
      destination:'available credit',owner:scope.owner};
  }

  async function returnRefused(id,leg,approve) {
    const consent = await confirm(() => previewReturn(id,leg),approve);
    if (!consent) return null;
    const {plan,snapshot} = consent;
    await log.save(snapshot,{kind:'release',state:'requested',plan});
    const accepted = await call('return_refused',id,leg);
    const prior = snapshot.last[plan.asset];
    if (leg === 1 && prior?.request.id === id) await recover(plan.asset);
    return accepted;
  }

  async function requestFeeRefresh(approve) {
    requireMethod('request_fee_refresh');
    const consent = await confirm(async () => ({
      action:'request-fee-refresh',scope:structuredClone(scope),
      version:(await log.load()).events.length,...await ready(),
    }),approve);
    if (!consent) return null;
    if (await call('request_fee_refresh') !== true) return false;
    const current = await ready();
    await log.save(consent.snapshot,{kind:'fees',state:'refreshed',...current});
    return current;
  }

  async function previewStaged(asset,expires) {
    check([0,1].includes(asset), 'Unknown asset');
    for (const name of ['staged_return_status','staged_return_balance','return_staged']) requireMethod(name);
    const snapshot = await log.load(), prior = snapshot.staged[asset];
    check(!prior || ended(prior.state), 'Resolve the earlier staged return first');
    const meta = await ready(), ledger = scope.ledgers[asset];
    const status = await call('staged_return_status',bytes(ledger));
    check(status.code === 0 && uint(status.id) && status.id < U64 &&
      (status.id === 0n ? status.state === 0 : [3,4].includes(status.state)), 'Unresolved staged return');
    if (prior && prior.state !== 'declined') {
      check(status.id >= prior.request.id && (status.id !== prior.request.id ||
        (matches(status,prior.request) && stagedState[status.state] === prior.state)),
        'Stale or conflicting staging history');
    }
    const observed = await call('staged_return_balance',bytes(ledger));
    check(observed.code === 0 && uint(observed.balance) && uint(observed.fee),
      'Staging unavailable, held or rate limited');
    const {balance:gross,fee} = observed;
    if (gross <= fee) return null;
    const t = await now();
    check(uint(expires) && expires > t && expires-t <= 3600000000000n, 'Invalid consent deadline');
    return {action:'return-staged',scope:structuredClone(scope),version:snapshot.events.length,
      revision:meta.revision,asset,ledger,staging:staging(scope.owner),destination:scope.owner,
      gross,fee,net:gross-fee,request:{ledger,id:status.id+1n,gross,fee,expires}};
  }

  function matches(reply,r) {
    return reply.id === r.id && reply.gross === r.gross && reply.fee === r.fee && reply.expires === r.expires;
  }

  async function record(snapshot,prior,reply) {
    const {asset,request,revision} = prior;
    check(reply.code === 0 && matches(reply,request), 'Conflicting staged transfer evidence');
    const state = stagedState[reply.state], block = reply.block?.some ?? null;
    check(state && (state === 'paid' ? uint(block) : block === null), 'Invalid staged disposition');
    if (state === prior.state) return prior;
    return log.save(snapshot,{kind:'staged',asset,request,revision,state,block});
  }

  async function authorizeStaged(asset,expires,approve) {
    const consent = await confirm(() => previewStaged(asset,expires),approve);
    if (!consent) return null;
    const {plan:{request,revision},snapshot} = consent;
    const intent = await log.save(snapshot,{kind:'staged',asset,request,revision,state:'intent'});
    snapshot.events.push(intent);
    const {ledger,id,gross,fee} = request;
    const reply = await call('return_staged',bytes(ledger),id,gross,fee,expires);
    if (reply.code !== 0) {
      // Only a definitive pre-send refusal can release this local attempt.
      // STALE may also mean another callback won a race. Re-read the owner.
      if (![1,2,3,4,8].includes(reply.code)) return recoverStaged(asset);
      return log.save(snapshot,{kind:'staged',asset,request,revision,state:'declined',code:reply.code});
    }
    return record(snapshot,intent,reply);
  }

  async function verifyReceipt(id,leg,block) {
    requireMethod('verify_receipt');
    check(uint(id) && id > 0n && [0,1,2].includes(leg) && uint(block), 'Invalid original receipt');
    await checkBinding();
    return await call('verify_receipt',id,leg,block) === true;
  }

  async function recoverStaged(asset,block) {
    check([0,1].includes(asset), 'Unknown asset');
    requireMethod('staged_return_status');
    const snapshot = await log.load();
    let prior = snapshot.staged[asset];
    const {metadata:m} = await checkBinding();
    const ledger = scope.ledgers[asset];
    const status = await call('staged_return_status',bytes(ledger));
    check(status.code === 0 && uint(status.id), 'Staging history unavailable');
    if (!prior || ended(prior.state)) {
      // Recover a request originally authorized in another wallet. Only
      // adopt a live, owner-scoped record. This does not create a send.
      if (![1,2].includes(status.state) || (prior && status.id <= prior.request.id)) return prior;
      check(status.id > 0n && uint(status.gross) && uint(status.fee) && uint(status.expires) &&
        status.gross > status.fee && status.block === null, 'Invalid original staged request');
      const request = {ledger,id:status.id,gross:status.gross,fee:status.fee,expires:status.expires};
      prior = await log.save(snapshot,{kind:'staged',asset,request,revision:m.records,state:'intent',
        source:'existing-owner-request'});
      snapshot.events.push(prior);
    }
    const {request} = prior;
    check(ledger === request.ledger, 'Wrong staged ledger');
    if (status.id < request.id) return prior;
    check(matches(status,request), 'Conflicting staged transfer evidence');
    if (block !== undefined && [1,2].includes(status.state)) {
      requireMethod('reconcile_staged_return_at');
      check(uint(block), 'Invalid receipt index');
      await call('reconcile_staged_return_at',bytes(ledger),request.id,block);
      // A true reply alone cannot settle our journal. Re-read the exact row.
      return recoverStaged(asset);
    }
    return record(snapshot,prior,status);
  }
  return {previewReturn,returnRefused,requestFeeRefresh,verifyReceipt,previewStaged,authorizeStaged,recoverStaged};
}
