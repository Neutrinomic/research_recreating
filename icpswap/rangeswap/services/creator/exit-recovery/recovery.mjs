// An exit and an ordinary request may share a number. This wallet accepts
// only the owner-scoped supplemental receipt and its dedicated Wire methods.
import {isDeepStrictEqual as same} from 'node:util';
import {resolve} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {hashValue} from '@icp-sdk/core/agent';
import {exitClient} from '../exit12/client.mjs';
import {certifiedTip, check, hex, scan} from '../../receipts/certified.mjs';
import {appendMatches, checkpoint, encode} from '../../receipts/finder/checkpoint.mjs';
import {selector} from './select.mjs';

const principal = text => Principal.fromText(text);
const hints = {
  withdraw:'Approve the full debit only if the fee, deadline and destination are correct.',
  missing:'No receipt is visible for this sequence. Check the original wallet before withdrawing.',
  unknown:'An attempted withdrawal has no confirmed result. Keep the saved request and check again.',
  wait:'The registry still reserves the full debit. Check again without repeating the withdrawal.',
  ambiguous:'Several transfers could match. Keep the reservation and inspect the original records.',
  reconcile:'Ask the registry to check this block against its private transfer memo. No funds will move.',
  paid:'The registry confirmed payment. Check the deposit in your default account.',
  refused:'The ledger refused this withdrawal. Check the restored credit and the next retry time.',
  uncertain:'Delivery is unconfirmed. Check the original receipt without resending.',
};
const freeze = Object.freeze;
const immutable = ({owner,registry,ledger,sequence,gross,fee,revision,anchor,created,expires}) =>
  encode({owner,registry,ledger,sequence,gross,fee,revision,anchor,created,expires});

function scopeOf({owner,registry,manager,sequence,journal}, rootKey) {
  check(Number.isInteger(sequence) && sequence >= 1 && sequence <= 5616 && rootKey.length,
    'Invalid exit sequence or network');
  const ids = [owner,registry,manager].map(p => principal(p.toText()));
  check(ids.every((p,i) => !p.isAnonymous() && p.toUint8Array().length &&
    (i === 0 || p.toUint8Array().at(-1) === 1)) && new Set(ids.map(p=>p.toText())).size === 3,
    'Invalid exit identities');
  const binding = {network:hex(hashValue(rootKey)),owner:owner.toText(),
    registry:registry.toText(),manager:manager.toText()};
  check(same(journal.scope,binding), 'Wrong exit journal');
  return freeze({...binding,ledger:binding.manager,kind:'creator-exit',sequence});
}

function display(scope, row, candidates, revision, intent, wire) {
  const {receipt:r,saved} = row;
  let action = r.status, method = null, block = null, arg = null;
  if (action === 'paid') {
    if (intent && String(r.block) !== intent.block) action = 'uncertain';
    else block = r.block;
  } else if (action === 'pending') {
    action = candidates.length > 1 ? 'ambiguous' : 'wait';
    if (candidates.length === 1) {
      action = 'reconcile';
      method = 'reconcile_exit';
      block = BigInt(candidates[0]);
      const bytes = wire.reconcile_exit.encodeRequest([r.sequence,{some:block}]);
      check(bytes instanceof Uint8Array && bytes.length, 'Invalid exit evidence bytes');
      arg = freeze([...bytes]);
    }
  }
  return freeze({...scope,saved,receipt:action === 'uncertain' ? null : r,action,method,arg,
    block,evidenceRevision:revision,guidance:hints[action]});
}

export function exitRecovery(config) {
  const {sequence,journal,registryWire:wire,connected,reader,pageSize,maxBlocks} = config;
  check(config.rootKey instanceof Uint8Array, 'Trusted root key required');
  const rootKey = Uint8Array.from(config.rootKey);
  const scope = scopeOf(config,rootKey);
  const file = resolve(config.file);
  const registry = principal(scope.registry), owner = principal(scope.owner);
  const transport = {rootKey,reader,pageSize,maxBlocks,pool:registry,ledger:principal(scope.manager)};
  const invoke = config.registryCall(registry,owner);
  const wallet = send => exitClient({...config,registryCall:()=> (method,...args)=>{
    if (wire[method]?.mode === 'query' && wire[method].methodName === method) return invoke(method,...args);
    check(send && method === 'withdraw_exit', 'Only exit queries are permitted');
    return send(wire.withdraw_exit.encodeRequest(args));
  }});
  const readOnly = wallet();
  let current, generation = 0;
  function invalidate() {
    current = null;
    readOnly.invalidate();
    return ++generation;
  }
  function guard(v) {
    check(connected()?.toText() === scope.owner && generation === v, 'Exit session changed');
  }
  async function signing(signer,v) {
    check((await signer.getPrincipal()).toText() === scope.owner, 'Wrong signing owner');
    check(signer.rootKey instanceof Uint8Array && hex(signer.rootKey) === hex(rootKey),
      'Wrong signing network');
    guard(v);
  }
  async function read(v) {
    guard(v);
    const intent = journal.intent(sequence);
    const receipt = await readOnly.resume(sequence);
    if (receipt.status === 'pending') {
      const status = await readOnly.inspect();
      check(status.latestExit === sequence && status.pending === 1 && status.gross === 0n &&
        !status.rights && !status.ordinaryRemaining, 'Inconsistent exit reservation');
    }
    guard(v);
    check(same(intent,journal.intent(sequence)), 'Exit journal changed');
    return {receipt,saved:!!intent};
  }
  async function inspect() {
    const v = generation;
    guard(v);
    const status = await readOnly.inspect();
    guard(v);
    if ((status.status === 'missing' || status.sequence <= sequence) && journal.intent(sequence)) {
      return freeze({...status,sequence,status:'unknown',action:'check-receipt',hint:hints.unknown});
    }
    return status;
  }
  async function start() {
    const v = invalidate();
    return checkpoint(file,scope,async prior=>{
      check(!prior,'Exit checkpoint exists');
      async function unused() {
        const {receipt} = await read(v);
        const status = await readOnly.inspect();
        guard(v);
        check(receipt.status === 'missing' && status.sequence === sequence &&
          !journal.intent(sequence),'Enroll only the next unused exit before submission');
      }
      await unused();
      const tip = await certifiedTip(transport);
      await unused();
      return {record:{tip,terms:null,hints:[],revision:0,intent:null},result:freeze({...tip})};
    });
  }
  async function reviewWithdrawal(expires) {
    const v = invalidate();
    const plan = await readOnly.review({action:'withdraw',expires});
    guard(v);
    check(plan.sequence === sequence, 'Wrong recovery sequence');
    const lane = plan.quota.protected ? 'protected' : 'shared';
    const warning = plan.quota.remaining === 1 ? 'This is the last available attempt.'
      : plan.quota.protected === 1 ? 'This is the last protected attempt.'
      : lane === 'shared' ? 'Other owners can use shared capacity. This could be your last attempt.' : null;
    const result = freeze({...plan,network:scope.network,action:'withdraw',lane,warning,
      guidance:hints.withdraw});
    current = {result,plan};
    return result;
  }

  async function refresh(v,approved) {
    return checkpoint(file,scope,async prior=>{
      const row = await read(v);
      const {receipt:r} = row;
      const terms = immutable(r);
      check(!prior?.terms || prior.terms === terms, 'Original exit receipt changed');
      let record, candidates = prior?.hints ?? [];
      const revision = prior?.revision ?? 0, intent = prior?.intent ?? null;
      if (r.status === 'pending') {
        const select = selector({registry,owner,receipt:r});
        const {matches,tip} = await scan(transport,prior?.tip,select);
        check(same(row,await read(v)), 'Exit changed during scan');
        candidates = appendMatches(candidates,matches);
        record = {tip,hints:candidates,terms,revision,intent};
      }
      const result = display(scope,row,candidates,revision,intent,wire);
      if (approved) {
        check(record && result.method && same(approved,result), 'Exit review changed');
        record.revision++;
        record.intent = {action:'reconcile',block:String(result.block)};
      }
      guard(v);
      return {record,result};
    });
  }
  async function review() {
    const v = invalidate();
    const result = await refresh(v);
    guard(v);
    if (result.method) current = {result};
    return result;
  }

  // The standard exit client owns the insert-before-send and discard rules.
  // Its dispatcher here is scoped to one approved command and one signer.
  async function withdraw(plan,signer,v) {
    let dispatched = false;
    const client = wallet(async bytes=>{
      await signing(signer,v);
      check(!dispatched && same([...bytes],plan.arg) && same(plan,journal.intent(sequence)),
        'Changed exit submission');
      dispatched = true;
      const result = await signer.update(principal(scope.registry),{methodName:plan.method,arg:bytes});
      return wire.withdraw_exit.decodeResponse(result.reply);
    });
    const fresh = await client.review({action:'withdraw',expires:plan.expires});
    guard(v);
    check(same(fresh,plan),'Withdrawal terms changed. Review again');
    const uncertain = freeze({...scope,status:'uncertain',guidance:hints.uncertain});
    try {
      const result = await client.confirm(fresh);
      guard(v);
      if (result.status === 'rejected') return result;
      await signing(signer,v);
      const {receipt} = await read(v);
      if (!dispatched || (result.status !== 'unknown' &&
          (immutable(receipt) !== immutable(result) ||
           (result.status !== 'pending' && !same(receipt,result))))) return uncertain;
      return freeze({...receipt,guidance:hints[receipt.status] ?? hints.wait});
    } catch (error) {
      if (!dispatched) throw error;
      return uncertain;
    }
  }

  async function reconcile(plan,signer,v) {
    await refresh(v,plan);
    const before = await read(v);
    check(before.saved === plan.saved && same(before.receipt,plan.receipt),
      'Exit receipt changed before signing');
    await signing(signer,v);
    let reply = null;
    try {
      const result = await signer.update(principal(scope.registry),{
        methodName:'reconcile_exit',arg:Uint8Array.from(plan.arg),
      });
      const decoded = wire.reconcile_exit.decodeResponse(result.reply);
      if (typeof decoded === 'boolean') reply = decoded;
    } catch { /* Re-read the registry even after a timeout. */ }
    const uncertain = freeze({accepted:false,reply,block:null,status:'uncertain',guidance:hints.uncertain});
    let receipt;
    try {
      await signing(signer,v);
      ({receipt} = await read(v));
    } catch { return uncertain; }
    if (immutable(receipt) !== immutable(plan.receipt) ||
        (receipt.status === 'paid' && receipt.block !== plan.block)) return uncertain;
    const {status,block} = receipt;
    return freeze({accepted:status === 'paid',reply,block,status,
      guidance:hints[status] ?? hints.wait});
  }
  async function confirm(result,signer,approve) {
    check(result && current?.result === result, 'Use the current exit review');
    const {plan} = current;
    const v = invalidate();
    await signing(signer,v);
    const copy = structuredClone(result);
    if (await approve(copy) !== true) return null;
    guard(v);
    check(same(copy,result),'Changed exit approval');
    await signing(signer,v);
    return plan ? withdraw(plan,signer,v) : reconcile(result,signer,v);
  }
  return freeze({inspect,start,reviewWithdrawal,review,confirm,invalidate});
}
