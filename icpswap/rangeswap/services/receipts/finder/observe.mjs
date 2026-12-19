import {Principal} from '@icp-sdk/core/principal';
import {hashValue} from '@icp-sdk/core/agent';
import {isDeepStrictEqual as same} from 'node:util';
import {project} from '../../owner-activity/receipt.mjs';
import {check, hex, u64} from '../certified.mjs';

const bytes = x => x instanceof Uint8Array || (Array.isArray(x) &&
  x.every(n => Number.isInteger(n) && n >= 0 && n < 256));
function principal(b) {
  check(bytes(b) && b.length > 0 && b.length <= 29, 'Invalid principal bytes');
  const p = Principal.fromUint8Array(Uint8Array.from(b));
  check(!p.isAnonymous(), 'Connect the original signing wallet');
  return p;
}
const name = b => principal(b).toText();
const positive = n => u64(n) && n > 0n;

export function bind({rootKey, pool, registry, creation, ledger0, ledger1, owner, ledger, kind, id}) {
  check(rootKey instanceof Uint8Array && rootKey.length > 0, 'Trusted root key required');
  check(positive(id) && positive(creation) && ['paired','foreign','renewal'].includes(kind),
    'Invalid request, lane or pool creation');
  const parties = [pool,registry,ledger0,ledger1,owner,ledger].map(p => principal(p.toUint8Array()));
  const [where,service,a,b,who,bank] = parties.map(p => p.toText());
  const paired = bank === a || bank === b;
  check(parties.every((p,i) => i === 4 || p.toUint8Array().at(-1) === 1) &&
    a < b && new Set([where,service,a,b,who]).size === 5 &&
    paired === (kind !== 'foreign') && ![where,service,who].includes(bank), 'Wrong pool or ledger lane');
  return Object.freeze({network:hex(hashValue(rootKey)),pool:where,registry:service,creation,
    ledger0:a,ledger1:b,owner:who,ledger:bank,kind,id});
}

function receipt(state, {gross,fee,expires,block}, transaction = null) {
  check(state && positive(gross) && u64(fee) && gross > fee && positive(expires) &&
    (state === 'paid' ? u64(block?.some) : block === null), 'Invalid original receipt');
  return {state, gross, fee, expires, block:block?.some ?? null, transaction};
}

function staged(id, row) {
  const states = ['none','sent','unknown','paid','refused','disputed'];
  check(row?.code === 0 && u64(row.id) && Number.isInteger(row.state), 'Invalid return status');
  if (row.id === 0n) {
    check(row.state === 0 && row.block === null && row.gross === 0n && row.fee === 0n &&
      row.expires === 0n, 'Inconsistent missing return');
    return null;
  }
  check(row.state > 0 && row.id <= id, 'A newer return replaced this request');
  const result = receipt(states[row.state],row);
  if (row.id === id) return result;
  check(['paid','refused'].includes(result.state), 'An earlier return is still pending');
  return null;
}

function renewal(scope, zero, page, op, policy) {
  const {id} = scope;
  const item = page.rows[0];
  const status = item?.operation?.status;
  check(u64(op?.id) && (!item || (positive(status?.id) && status.id <= id &&
    status.route === 7 && status.zero_for_one === zero)), 'Wrong renewal lane');
  if (op.id === 0n) {
    check(!item || status.id < id, 'Renewal appears in owner history');
    return null;
  }
  check(op.id === id && same(status,op) && Number.isInteger(item.transaction) &&
    item.transaction > 0 && item.transaction <= 0xffff_ffff && BigInt(item.transaction) <= page.records,
    'Renewal and owner activity disagree');
  const view = project(item,scope,policy);
  check(view.request.ledger === scope.ledger && view.lane === (zero ? 1 : 2) &&
    view.legs.length === 1 && view.legs[0].index === 1, 'Wrong renewal output');
  const output = op.output;
  const states = {1:'reserved',2:'sent',3:'unknown',4:'paid',5:'released',8:'disputed'};
  check(Object.hasOwn(states,output.state) && bytes(op.subaccount) && !op.subaccount.length,
    'Invalid renewal receipt');
  return receipt(states[output.state], {...output,expires:op.expires}, BigInt(item.transaction));
}

// Read at most one owner row even if ordinary and both renewal IDs collide.
// Check the policy and creation again after a ledger scan or wallet prompt.
export async function observe(scope, query) {
  const {kind,ledger,id,ledger0,creation,registry,pool,owner} = scope;
  const isRenewal = kind === 'renewal', zero = ledger === ledger0;
  const caps = [0n,0n,0n];
  if (isRenewal) caps[zero ? 1 : 2] = id;
  const raw = Principal.fromText(ledger).toUint8Array();
  const [activity,terms,row,trust,stage] = await Promise.all([
    query('owner_activity',caps,1,false), query('pool_terms'),
    isRenewal ? query('renewal_status',zero,id)
      : query(kind === 'paired' ? 'staged_return_status' : 'mistransfer_status',raw),
    kind === 'foreign' ? query('trusted_ledgers') : null,
    isRenewal ? null : query('staging_subaccount'),
  ]);
  const page = activity?.some;
  check(page && ['owner','pool','registry','ledger0','ledger1'].every(k => name(page[k]) === scope[k]) &&
    name(terms.registry) === registry && page.creation === creation && terms.creation === creation &&
    positive(terms.epoch) && u64(page.records), 'Wrong owner, pool, ledger pair or creation');
  check(Array.isArray(page.rows) && page.rows.length <= (isRenewal ? 1 : 0) &&
    page.examined === page.rows.length && [0,1,2].includes(page.mode) &&
    [page.retired,page.paused,page.can_exit].every(v => typeof v === 'boolean') &&
    page.retired === terms.retired && page.can_exit === terms.can_exit, 'Inconsistent pool snapshot');
  if (!isRenewal) {
    const who = Principal.fromText(owner).toUint8Array();
    const sub = Buffer.alloc(32);
    sub[0] = who.length;
    sub.set(who,1);
    check(bytes(stage) && sub.equals(Buffer.from(stage)), 'Wrong staging account');
  }
  if (kind === 'foreign') {
    check(name(trust.pool) === pool && u64(trust.version) && Array.isArray(trust.ledgers),
      'Invalid trusted ledger list');
  }
  const policy = {mode:page.mode,epoch:terms.epoch,retired:page.retired,paused:page.paused,
    canExit:page.can_exit,trustVersion:trust?.version ?? null,
    trusted:kind !== 'foreign' || trust.ledgers.some(v => name(v) === ledger)};
  const original = isRenewal ? renewal(scope,zero,page,row,policy) : staged(id,row);
  return {...policy,...(original ?? {state:'missing',block:null})};
}
