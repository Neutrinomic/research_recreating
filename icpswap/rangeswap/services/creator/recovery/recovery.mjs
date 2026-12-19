import {isDeepStrictEqual as same} from 'node:util';
import {resolve} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {hashValue} from '@icp-sdk/core/agent';
import {creatorClient} from '../pricing/client.mjs';
import {pair} from '../../../test/wallet/prices.mjs';
import {certifiedTip, check, hex, scan, u64} from '../../receipts/certified.mjs';
import {appendMatches, checkpoint, encode} from '../../receipts/finder/checkpoint.mjs';
import {selector} from './select.mjs';

const principal = name => Principal.fromText(name);
const positive = n => u64(n) && n > 0n;
const guidance = {
  wait:'No confirmed payment yet. Inspect this request again. Never repeat the original payment.',
  reconcile:'Approve a check of the original transfer. This does not send tokens or buy a passcode.',
  ambiguous:'Several transfers match. Keep the reservation and investigate the original receipts.',
  completed:'The registry confirmed this payment. Check the original receipt and creation wallet balance.',
  refused:'The original movement was refused. Inspect the creation wallet before making a new request.',
  uncertain:'Check the original registry and saved intent. No matching completion has been established.',
};
const routes = ['', 'stage', 'pull', 'withdraw'];
const immutable = ({id,ticket,kind,amount,fee,created,expires}) =>
  encode({id,ticket,kind,amount,fee,created,expires});

function scopeOf(config, rootKey) {
  const {id,owner,registry,manager,base,quote,feePpm,journal} = config;
  check(positive(id) && rootKey.length > 0, 'Invalid creator request or network');
  const ids = [owner,registry,manager].map(p=>principal(p.toText()));
  check(ids.every((p,i) => !p.isAnonymous() && p.toUint8Array().length &&
    (i === 0 || p.toUint8Array().at(-1) === 1)) && new Set(ids.map(p=>p.toText())).size === 3,
    'Invalid creator identities');
  const binding = {network:hex(hashValue(rootKey)),owner:owner.toText(),
    registry:registry.toText(),manager:manager.toText()};
  check(same(journal.scope,binding), 'Wrong creator journal');
  return Object.freeze({...binding,ledger:binding.manager,kind:'creator',
    pair:pair(base,quote,feePpm).key,id});
}

function observation(scope, snapshot, intent) {
  const {owner,registry,manager,pair,id} = scope;
  const {wallet,receipt:r,status} = snapshot;
  check(snapshot.owner === owner && snapshot.registry === registry &&
    snapshot.manager === manager && snapshot.key === pair && snapshot.id === id,
    'Wrong creator, registry or pair');
  const {available:balance,high,ownerReview} = wallet;
  const base = {balance,high,rights:ownerReview.rights,pending:ownerReview.pending,
    funding:ownerReview.funding,saved:!!intent};
  if (intent) check(intent.id === id && intent.key === pair && intent.owner === owner &&
    intent.registry === registry && intent.manager === manager && [1,2,3].includes(intent.kind),
    'Wrong original creator intent');
  if (!r) {
    check(status === (intent ? 'unknown' : 'missing'), 'Conflicting creator request');
    return {...base,state:status,receipt:null};
  }
  check(id <= high && r.id === id && positive(r.ticket) && positive(r.created) && positive(r.expires) &&
    r.expires > r.created && r.expires - r.created <= 3_600_000_000_000n &&
    r.link === 0n && r.creation === 0n && r.pool === null && [1,2,3].includes(r.kind) &&
    positive(r.amount) && positive(r.gross) && u64(r.fee) && positive(r.net) &&
    r.gross === r.net+r.fee && r.amount === (r.kind === 2 ? r.net : r.gross) &&
    [1,2,3].includes(r.state) && status === ['','pending','completed','refused'][r.state] &&
    (r.state === 2 ? u64(r.block) : r.block === null), 'Expected a manager ledger movement');
  if (intent) check(r.gross === intent.gross && r.net === intent.net, 'Original amounts changed');
  if (r.state === 1) check(base.pending && (r.kind === 3 || base.funding),
    'Pending receipt conflicts with the wallet');
  return {...base,state:status,receipt:r};
}

function display(scope, row, hints, revision, intent, wire) {
  const r = row.receipt;
  let action = 'wait', method = null, block = null, argumentHex = null;
  let state = row.state;
  if (state === 'completed') {
    if (intent && String(r.block) !== intent.block) action = state = 'uncertain';
    else { action = 'completed'; block = r.block; }
  } else if (state === 'refused') action = 'refused';
  else if (state === 'pending' && hints.length > 1) action = 'ambiguous';
  else if (state === 'pending' && hints.length === 1) {
    action = 'reconcile';
    method = 'reconcile_at';
    block = BigInt(hints[0]);
    const codec = wire[method];
    check(codec?.mode === 'update' && codec.methodName === method, 'Wrong registry evidence codec');
    const arg = codec.encodeRequest([scope.id,block]);
    check(arg instanceof Uint8Array && arg.length, 'Invalid registry evidence bytes');
    argumentHex = hex(arg);
  }
  const {receipt,...wallet} = row;
  return Object.freeze({...scope,...wallet,state,revision,kind:r?.kind ?? null,
    route:routes[r?.kind] ?? null,ticket:r?.ticket ?? null,created:r?.created ?? null,
    expires:r?.expires ?? null,gross:r?.gross ?? null,fee:r?.fee ?? null,net:r?.net ?? null,
    destination:r ? (r.kind === 3 ? scope.owner : scope.registry) : null,
    block,action,method,argumentHex,guidance:guidance[action]});
}

// Recovery uses the creator client's authenticated, indexed receipt reader.
// Keep the signer separate. Only a fresh, exact reconciliation can invoke it.
export function creatorRecovery(config) {
  const {id,journal,registryWire:wire,connected,reader,pageSize,maxBlocks} = config;
  check(config.rootKey instanceof Uint8Array, 'Trusted root key required');
  const rootKey = Uint8Array.from(config.rootKey);
  const scope = scopeOf(config,rootKey);
  const file = resolve(config.file);
  const registry = principal(scope.registry), owner = principal(scope.owner);
  const transport = {rootKey,reader,pageSize,maxBlocks,pool:registry,ledger:principal(scope.manager)};
  check(wire.growth_review?.mode === 'query', 'Indexed registry required');
  const invoke = config.registryCall(registry,owner);
  const client = creatorClient({...config,
    registryCall:()=> (method,...args) => {
      check(wire[method]?.mode === 'query' && wire[method].methodName === method,
        'Only owner receipt queries are permitted');
      return invoke(method,...args);
    },
    poolCall:()=>{throw Error('Use activation recovery for a pool creation');},
    ledger:()=>({}),
  });
  let generation = 0, current;
  function invalidate() {
    current = undefined;
    client.invalidate();
    return ++generation;
  }
  function guard(v) {
    check(connected()?.toText() === scope.owner && generation === v, 'Creator session changed');
  }
  async function read(v) {
    guard(v);
    const intent = journal.intent(id);
    const snapshot = await client.resume(id);
    guard(v);
    check(same(intent,journal.intent(id)), 'Creator journal changed');
    return observation(scope,snapshot,intent);
  }
  async function start() {
    const v = invalidate();
    return checkpoint(file,scope,async prior=>{
      check(!prior,'Creator checkpoint exists');
      const before = await read(v);
      check(before.state === 'missing' && before.high+1n === id,
        'Enroll only the next unused request before submission');
      const tip = await certifiedTip(transport);
      check(same(before,await read(v)), 'Request changed during enrollment');
      return {record:{tip,terms:null,hints:[],revision:0,intent:null},result:Object.freeze({...tip})};
    });
  }
  async function refresh(v,approved) {
    return checkpoint(file,scope,async prior=>{
      const row = await read(v);
      const terms = row.receipt && immutable(row.receipt);
      check(!prior?.terms || prior.terms === terms, 'Original registry receipt changed');
      let record, hints = prior?.hints ?? [];
      const revision = prior?.revision ?? 0, intent = prior?.intent ?? null;
      if (row.state === 'pending') {
        const select = selector({registry,owner,receipt:row.receipt});
        const {matches,tip} = await scan(transport,prior?.tip,select);
        check(same(row,await read(v)), 'Creator receipt changed during scan');
        hints = appendMatches(hints,matches);
        record = {tip,hints,terms,revision,intent};
      }
      const result = display(scope,row,hints,revision,intent,wire);
      if (approved) {
        check(record && result.method && same(approved,result), 'Creator review changed');
        record.revision++;
        record.intent = {action:'reconcile',block:String(result.block)};
      }
      guard(v);
      return {record,result};
    });
  }
  async function review() {
    const v = invalidate();
    const plan = await refresh(v);
    guard(v);
    if (plan.method) current = plan;
    return plan;
  }
  async function signing(signer,v) {
    check((await signer.getPrincipal()).toText() === scope.owner, 'Wrong signing creator');
    check(signer.rootKey instanceof Uint8Array && hex(signer.rootKey) === hex(rootKey),
      'Wrong signing network');
    guard(v);
  }
  async function confirm(plan, signer, approve) {
    check(plan && plan === current && plan.method, 'Use the current creator review');
    const v = invalidate();
    await signing(signer,v);
    const copy = structuredClone(plan);
    if (await approve(copy) !== true) return null;
    guard(v);
    check(same(copy,plan), 'Changed creator approval');
    await refresh(v,plan);
    const before = await read(v);
    check(same(plan,display(scope,before,[String(plan.block)],plan.revision,null,wire)),
      'Creator receipt changed before signing');
    const codec = wire.reconcile_at;
    await signing(signer,v);
    guard(v);
    let reply = null;
    try {
      const result = await signer.update(principal(scope.registry),{
        methodName:'reconcile_at',arg:Uint8Array.from(Buffer.from(plan.argumentHex,'hex')),
      });
      const decoded = codec.decodeResponse(result.reply);
      if (typeof decoded === 'boolean') reply = decoded;
    } catch { /* The original row is authoritative even after a lost reply. */ }
    const uncertain = Object.freeze({accepted:false,reply,block:null,state:'uncertain',
      balance:null,guidance:guidance.uncertain});
    let after;
    try {
      await signing(signer,v);
      after = await read(v);
    } catch { return uncertain; }
    if (!after.receipt || immutable(before.receipt) !== immutable(after.receipt) ||
        (after.state === 'completed' && after.receipt.block !== plan.block)) return uncertain;
    return Object.freeze({accepted:after.state === 'completed',reply,block:after.receipt.block,
      state:after.state,balance:after.balance,guidance:guidance[after.state] ?? guidance.wait});
  }
  return Object.freeze({start,review,confirm,invalidate});
}
