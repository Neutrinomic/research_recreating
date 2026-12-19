// Read the original V5 spend or V4 outgoing transfer. A public log,
// a vault balance or an actor's role by itself cannot settle a payment.
import {Principal} from '@icp-sdk/core/principal';
import {check, u64} from '../certified.mjs';

const sameId = (bytes, id) => bytes instanceof Uint8Array &&
  Principal.fromUint8Array(bytes).toText() === id;
const missing = Object.freeze({status:'missing',block:null,created:null});
const result = (status,block,created,context) =>
  Object.freeze({status,block,created,context:Object.freeze(context)});

async function registryRow(s,read) {
  const {authority,ledger,recipient,id,gross,fee} = s;
  const meta = await read('metadata');
  check(sameId(meta.ledger,ledger) && sameId(meta.governance,authority),
    'Wrong treasury ledger or governance');
  const response = await read('treasury_status',id);
  if (response === null) return missing;
  const r = response?.some;
  check(r?.id === id && sameId(r.recipient,recipient) && r.gross === gross && r.fee === fee &&
    u64(r.time) && r.time > 0n && u64(r.balance) && r.balance >= gross, 'Wrong treasury payment');
  const block = r.block === null ? null : r.block?.some;
  check([1,2,3].includes(r.state) && (r.state === 2 ? u64(block) : block === null),
    'Inconsistent treasury result');
  return result(['','pending','paid','refused'][r.state],block,r.time,{balanceAtAdmission:r.balance});
}

async function receiverRow(s,read) {
  const {service,recipient,ledger,pool,route,side,id,fee,gross,net} = s;
  const info = await read('info');
  check(info.controller === true && sameId(info.receiver,service),
    'Expected the original receiver controller');
  const state = await read('status');
  check(sameId(state.governance,recipient) && sameId(state.ics,ledger),
    'Wrong governance destination or ICS ledger');
  check(u64(state.completed) && route < state.count && u64(state.active.id), 'Invalid receiver status');
  const r = await read('route',route);
  check(sameId(r.pool,pool) && sameId(side === 0 ? r.token0 : r.token1,ledger),
    'Wrong receiver pool or token');
  let c;
  const completed = id <= state.completed;
  if (completed) {
    const rows = await read('logs',id-1n,1);
    check(rows.length === 1 && rows[0].id === id,'Missing or evicted receiver command');
    [c] = rows;
  } else {
    if (state.active.id !== id) return missing;
    check(id === state.completed+1n && !info.paused, 'Receiver unavailable');
    c = state.active;
  }
  check(c.kind === 4 && c.route === route && c.side === side && c.allowance === false &&
    sameId(c.recipient,recipient) && c.amount === gross && c.sent_amount === net &&
    (side === 0 ? c.fee0 : c.fee1) === fee && u64(c.sent_at) && c.sent_at > 0n &&
    u64(c.started) && c.started <= c.sent_at && u64(c.nonce) &&
    c.actor instanceof Uint8Array && c.actor.length > 0 && c.actor.length <= 29 &&
    typeof c.forced === 'boolean', 'Wrong receiver transfer');
  const terms = {started:c.started,nonce:c.nonce,forced:c.forced,
    actor:Principal.fromUint8Array(c.actor).toText()};
  if (completed) {
    check(c.stage === 6 && c.code === 0 && c.wallet_ok === true && u64(c.wallet_block) &&
      c.paid === net && u64(c.completed) && c.completed >= c.sent_at, 'Unconfirmed receiver result');
    return result('paid',c.wallet_block,c.sent_at,terms);
  }
  check(c.stage === 2 && c.wallet_ok === false && c.wallet_block === 0n &&
    c.paid === 0n && c.completed === 0n, 'Expected a pending outgoing transfer');
  return result('pending',null,c.sent_at,terms);
}

export const paymentRow = (scope,read) => scope.kind === 'treasury'
  ? registryRow(scope,read) : receiverRow(scope,read);
