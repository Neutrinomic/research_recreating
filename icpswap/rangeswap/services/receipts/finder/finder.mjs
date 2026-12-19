import {Principal} from '@icp-sdk/core/principal';
import {isDeepStrictEqual as same} from 'node:util';
import {resolve} from 'node:path';
import {certifiedTip, check, hex, scan} from '../certified.mjs';
import {appendMatches, checkpoint, encode} from './checkpoint.mjs';
import {bind, observe} from './observe.mjs';
import {selector} from './select.mjs';

const guidance = {
  uncertain:'The paid row and reviewed block disagree. Keep the receipt and contact the operator.',
  reserved:'Funds remain reserved. Check the original withdrawal for its next action.',
  sent:'The original ledger call is still pending. Inspect it again before looking for a receipt.',
  wait:'No confirmed match yet. Check this request again. Do not send funds again.',
  paused:'The pool is paused. Inspect this request after service resumes.',
  untrusted:'The original pool no longer trusts this ledger. Keep the receipt and contact the operator.',
  ambiguous:'Several transfers match. Keep the reservation and inspect the original records.',
  verify:'Ask the original pool to verify the withdrawal receipt. This leaves the reservation unchanged.',
  reconcile:'Ask the original pool to apply this receipt to the existing request. This sends no tokens.',
  paid:'The original pool reports delivery. Inspect the recorded block.',
  released:'The original reservation was released. Check your available balance.',
  refused:'The ledger refused the return. Check the original staging balance.',
  disputed:'Keep the original receipt and contact the operator.',
};
const methodNames = Object.freeze({foreign:'reconcile_mistransfer_at',paired:'reconcile_staged_return_at',
  renewal:'reconcile_renewal_at'});
const principal = name => Principal.fromText(name);
const terms = ({gross,fee,expires,transaction}) => encode({gross,fee,expires,transaction});
const eligible = row => row.state === 'unknown' && !row.paused && row.trusted;

function decide(row, hints, verified) {
  if (['paid','released','refused','disputed'].includes(row.state)) return row.state;
  if (['reserved','sent'].includes(row.state)) return 'wait';
  if (!row.trusted) return 'untrusted';
  if (row.paused) return 'paused';
  if (row.state !== 'unknown' || !hints.length) return 'wait';
  if (hints.length > 1) return 'ambiguous';
  return verified ? 'reconcile' : 'verify';
}

function message(scope, row, action, block, revision, wire) {
  const {kind,id,ledger,ledger0,owner} = scope;
  const method = action === 'verify' ? 'verify_renewal_receipt' :
    action === 'reconcile' ? methodNames[kind] : null;
  let argumentHex = null;
  if (method) {
    const codec = wire[method];
    check(codec?.mode === 'update' && codec.methodName === method, 'Wrong RSX update codec');
    const key = kind === 'renewal' ? ledger === ledger0 : principal(ledger).toUint8Array();
    const arg = codec.encodeRequest([key,id,block]);
    check(arg instanceof Uint8Array && arg.length, 'Invalid RSX evidence arguments');
    argumentHex = hex(arg);
  }
  return Object.freeze({...scope,...row,destination:owner,account:'default',net:row.gross-row.fee,
    action,block,method,argumentHex,revision,guidance:(action === 'wait' && guidance[row.state]) || guidance[action]});
}

export function receiptFinder(config) {
  const scope = bind(config);
  const {kind,owner,pool,ledger,id} = scope;
  const {wire,reader,pageSize,maxBlocks} = config;
  const file = resolve(config.file);
  const rootKey = Uint8Array.from(config.rootKey);
  const transport = {reader,pageSize,maxBlocks,rootKey,pool:principal(pool),ledger:principal(ledger)};
  const adapter = config.query;
  const query = (method,...args) => {
    check(wire[method]?.mode === 'query' && wire[method].methodName === method, 'Wrong RSX query codec');
    return adapter(method,...args);
  };
  let generation = 0, current, verified;
  function consume() { current = undefined; return ++generation; }
  function invalidate() { verified = undefined; consume(); }
  function active(v) { check(v === generation, 'Wallet review changed'); }
  async function read(v) {
    active(v);
    const row = await observe(scope,query);
    active(v);
    return row;
  }

  async function start() {
    invalidate();
    const v = generation;
    return checkpoint(file,scope,async prior => {
      check(!prior, 'Receipt checkpoint exists');
      const before = await read(v);
      check(before.state === 'missing' && before.trusted, 'Request already exists or ledger untrusted');
      const tip = await certifiedTip(transport);
      check(same(before,await read(v)), 'Request or policy changed during enrollment');
      return {record:{tip,terms:null,hints:[],revision:0,intent:null}, result:Object.freeze({...tip})};
    });
  }

  // Check the whole verified prefix again via its saved tip. Retain the
  // earliest two distinct matches. Ambiguity never becomes a unique hint.
  async function refresh(v, approval) {
    return checkpoint(file,scope,async prior => {
      const row = await read(v);
      check(row.state !== 'missing', 'Request missing. Check the original pool and request number.');
      const original = terms(row);
      check(!prior?.terms || prior.terms === original, 'Original receipt terms changed');
      let hints = prior?.hints ?? [], record;
      const revision = prior?.revision ?? 0;
      if (eligible(row)) {
        const select = selector({...row,id,kind,pool:principal(pool),owner:principal(owner),
          subaccount:new Uint8Array()});
        const {tip,matches} = await scan(transport,prior?.tip,select);
        check(same(row,await read(v)), 'Request or policy changed during receipt scan');
        hints = appendMatches(hints,matches);
        record = {tip,terms:original,hints,revision,intent:prior?.intent ?? null};
      }
      const confirmed = kind !== 'renewal' || (verified?.block === hints[0] &&
        verified?.revision === revision && same(verified?.row,row));
      // A late reply may settle the row while the wallet is disconnected.
      // Never confirm a different block than the owner previously submitted.
      const mismatch = row.state === 'paid' && prior?.intent && String(row.block) !== prior.intent.block;
      const view = mismatch ? {...row,state:'uncertain',block:null} : row;
      const action = mismatch ? 'uncertain' : decide(row,hints,confirmed);
      const block = ['verify','reconcile'].includes(action) ? BigInt(hints[0]) : view.block;
      const result = message(scope,view,action,block,revision,wire);
      if (approval) {
        check(record && result.method && same(result,approval), 'Receipt review changed. Review again.');
        record.revision++;
        record.intent = {action,block:String(block)};
      }
      active(v);
      return {record,result};
    });
  }

  async function review() {
    const v = consume();
    const plan = await refresh(v);
    active(v);
    if (plan.method) current = plan;
    return plan;
  }
  async function signerCheck(signer,v) {
    check((await signer.getPrincipal()).toText() === owner, 'Wrong signing owner');
    check(signer.rootKey instanceof Uint8Array && hex(signer.rootKey) === hex(rootKey),
      'Wrong signing network');
    active(v);
  }

  async function confirm(plan, signer, approve) {
    check(plan && current === plan && plan.method, 'Select a current evidence review');
    const v = consume();
    await signerCheck(signer,v);
    const copy = structuredClone(plan);
    if (await approve(copy) !== true) return null;
    active(v);
    check(same(copy,plan), 'Approval changed');
    await refresh(v,plan);
    const before = await read(v);
    check(eligible(before) && same(plan,message(scope,before,plan.action,plan.block,plan.revision,wire)),
      'Original row changed before signing');
    const {method,argumentHex,block,action,revision} = plan;
    const codec = wire[method];
    await signerCheck(signer,v);
    active(v);
    verified = undefined;
    let reply = null;
    try {
      const response = await signer.update(principal(pool),{
        methodName:method, arg:Uint8Array.from(Buffer.from(argumentHex,'hex')),
      });
      const decoded = codec.decodeResponse(response.reply);
      if (typeof decoded === 'boolean') reply = decoded;
    } catch { /* Inspect after a lost or malformed reply. Never resubmit. */ }
    const inspect = Object.freeze({accepted:false,state:'uncertain',block:null,reply,
      guidance:'Inspect the same request on the original pool. Do not send funds again.'});
    let after;
    try {
      await signerCheck(signer,v);
      after = await read(v);
    } catch { return inspect; }
    if (after.state === 'missing' || terms(after) !== terms(before) ||
        (after.state === 'paid' && after.block !== block)) return inspect;
    if (action === 'verify' && reply === true && same(before,after)) {
      verified = {row:after,block:String(block),revision:revision+1};
    }
    const accepted = action === 'verify' ? !!verified : after.state === 'paid';
    return Object.freeze({accepted,state:after.state,block:after.block,reply,
      guidance:verified ? 'Receipt verified. Review reconciliation separately.' :
        guidance[after.state] ?? guidance.wait});
  }
  return Object.freeze({start,review,confirm,invalidate});
}
