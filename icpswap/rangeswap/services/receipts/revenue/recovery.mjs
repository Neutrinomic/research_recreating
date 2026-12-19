// Read-only until an operator approves a specific original payment and
// evidence index. Neither supported command can initiate a transfer.
import {isDeepStrictEqual as same} from 'node:util';
import {resolve} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {hashValue} from '@icp-sdk/core/agent';
import {certifiedTip,check,hex,scan,u64} from '../certified.mjs';
import {appendMatches,checkpoint,encode} from '../finder/checkpoint.mjs';
import {paymentRow} from './rows.mjs';
import {selector} from './select.mjs';

const principal = text => Principal.fromText(text);
const freeze = Object.freeze;
const guidance = {
  missing:'No receipt is visible. Check the original service and retained logs. Do not retry the transfer.',
  wait:'No confirmed match yet. Keep this debit pending and check again.',
  ambiguous:'Several transfers match. Keep the reservation and inspect the original records.',
  reconcile:'Approve verification of the original payment only. No new transfer will be sent.',
  paid:'The original service confirmed delivery. A payment to governance does not establish a burn.',
  refused:'The original treasury payment was refused. Recheck revenue and liabilities.',
  uncertain:'Check the original payment and its approved block. Delivery remains unconfirmed.',
};
const immutable = ({created,context}) => created === null ? null : encode({created,context});

function name(p,canister=false) {
  const text = p.toText();
  const id = principal(text), bytes = id.toUint8Array();
  check(id.toText() === text && bytes.length && !id.isAnonymous() &&
    (!canister || bytes.at(-1) === 1),'Invalid payment identity');
  return text;
}

function scopeOf(c,root) {
  const {kind,id,gross,fee} = c;
  const treasury = kind === 'treasury';
  check(treasury || kind === 'receiver','Unsupported payment kind');
  check(root.length && u64(id) && id > 0n && u64(gross) && u64(fee) && gross > fee,
    'Invalid network, command or amount');
  const service = name(c.service,true), ledger = name(c.ledger,true);
  const recipient = name(c.recipient), authority = name(c.authority);
  check(new Set([service,ledger,recipient]).size === 3,'Overlapping payment identities');
  let route = null, side = null, pool = null;
  if (!treasury) {
    ({route,side} = c);
    pool = name(c.pool,true);
    check(Number.isInteger(route) && route >= 0 && route < 128 && [0,1].includes(side) &&
      ![service,ledger,recipient].includes(pool),'Invalid receiver route');
  }
  return freeze({network:hex(hashValue(root)),kind,id,service,authority,recipient,ledger,
    gross,fee,net:gross-fee,pool,route,side});
}

function display(s,row,hints,revision,intent,codec) {
  let action = row.status, method = null, block = null, arg = null;
  if (action === 'paid') {
    if (intent && String(row.block) !== intent.block) action = 'uncertain';
    else block = row.block;
  } else if (action === 'pending') {
    action = hints.length > 1 ? 'ambiguous' : 'wait';
    if (hints.length === 1) {
      action = 'reconcile';
      method = codec.methodName;
      block = BigInt(hints[0]);
      const bytes = codec.encodeRequest([s.id,s.kind === 'treasury' ? {some:block} : block]);
      check(bytes instanceof Uint8Array && bytes.length,'Invalid evidence argument');
      arg = freeze([...bytes]);
    }
  }
  return freeze({...s,created:row.created,context:row.context ?? null,revision,
    action,method,arg,block,guidance:guidance[action]});
}

export function revenueRecovery(config) {
  const {connected,wire,reader,pageSize,maxBlocks} = config;
  check(config.rootKey instanceof Uint8Array,'Trusted root key required');
  const rootKey = Uint8Array.from(config.rootKey);
  const scope = scopeOf(config,rootKey);
  const file = resolve(config.file);
  const service = principal(scope.service), ledger = principal(scope.ledger);
  const recipient = principal(scope.recipient);
  const transport = {rootKey,reader,pageSize,maxBlocks,pool:service,ledger};
  const method = scope.kind === 'treasury' ? 'reconcile_surplus' : 'confirm_transfer';
  const codec = wire[method];
  check(codec?.mode === 'update' && codec.methodName === method &&
    typeof codec.encodeRequest === 'function' && typeof codec.decodeResponse === 'function',
    'Pin the evidence codec for this service');
  const invoke = config.query(service,principal(scope.authority));
  function query(name,...args) {
    check(wire[name]?.mode === 'query' && wire[name].methodName === name,'Only receipt queries are permitted');
    return invoke(name,...args);
  }
  let generation = 0, current;
  function invalidate() {
    current = null;
    return ++generation;
  }
  function guard(v) {
    check(connected()?.toText() === scope.authority && generation === v,'Operator session changed');
  }
  async function read(v) {
    guard(v);
    const row = await paymentRow(scope,query);
    guard(v);
    return row;
  }

  async function start() {
    const v = invalidate();
    return checkpoint(file,scope,async prior=>{
      check(!prior,'Payment checkpoint exists');
      check((await read(v)).status === 'missing','Enroll before a payment is submitted');
      const tip = await certifiedTip(transport);
      check((await read(v)).status === 'missing','Payment changed during enrollment');
      return {record:{tip,terms:null,hints:[],revision:0,intent:null},result:freeze({...tip})};
    });
  }
  async function refresh(v,approved) {
    return checkpoint(file,scope,async prior=>{
      const row = await read(v), terms = immutable(row);
      check(!prior?.terms || prior.terms === terms, 'Original transfer changed');
      let record, hints = prior?.hints ?? [];
      const revision = prior?.revision ?? 0, intent = prior?.intent ?? null;
      if (row.status === 'pending') {
        const match = selector({...scope,service,recipient,created:row.created});
        const {matches,tip} = await scan(transport,prior?.tip,match);
        check(same(row,await read(v)),'Payment changed during scan');
        hints = appendMatches(hints,matches);
        record = {tip,hints,terms,revision,intent};
      }
      const result = display(scope,row,hints,revision,intent,codec);
      if (approved) {
        check(record && result.method && same(approved,result),'Revenue review changed');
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
    if (result.method) current = result;
    return result;
  }
  async function signing(signer,v) {
    check((await signer.getPrincipal()).toText() === scope.authority,'Wrong signing authority');
    check(signer.rootKey instanceof Uint8Array && hex(signer.rootKey) === hex(rootKey),
      'Wrong signing network');
    guard(v);
  }
  async function confirm(plan,signer,approve) {
    check(plan && current === plan && plan.method === method,'Use the current revenue review');
    const v = invalidate();
    await signing(signer,v);
    const copy = structuredClone(plan);
    if (await approve(copy) !== true) return null;
    guard(v);
    check(same(copy,plan),'Changed revenue approval');
    await signing(signer,v);
    await refresh(v,plan);
    const before = await read(v);
    check(before.status === 'pending' && immutable(before) === immutable(plan),
      'Payment changed before signing');
    await signing(signer,v);
    let reply = null;
    try {
      const result = await signer.update(principal(scope.service),{
        methodName:method,arg:Uint8Array.from(plan.arg),
      });
      const decoded = codec.decodeResponse(result.reply);
      if (typeof decoded === 'boolean') reply = decoded;
    } catch { /* The authoritative receipt determines the outcome. */ }
    const uncertain = freeze({accepted:false,reply,block:null,status:'uncertain',guidance:guidance.uncertain});
    let after;
    try {
      await signing(signer,v);
      after = await read(v);
    } catch { return uncertain; }
    if (immutable(after) !== immutable(plan) || (after.status === 'paid' && after.block !== plan.block))
      return uncertain;
    const {status,block} = after;
    return freeze({accepted:status === 'paid',status,block,reply,guidance:guidance[status] ?? guidance.wait});
  }
  return freeze({start,review,confirm,invalidate});
}
