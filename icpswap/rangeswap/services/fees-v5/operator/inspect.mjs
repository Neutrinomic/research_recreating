// An observation of one fee conversion. The controller's balances update can
// read peers. It cannot initiate a payment, provide proof or advance a command.
import {isDeepStrictEqual} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';

const guidance = {
  unavailable: 'Refresh the original receiver and route. Check controller access and retained history. Do not retry a debit.',
  unknown: 'A call may already have executed. Check the original ledger block or pool request. Do not send again.',
  pending: 'This conversion is still open. Follow its original command and check the next receipt before acting.',
  unfunded: 'Price protection stopped this conversion before funding. Check the current balance and get a new protected quote before any new request.',
  deposited: 'Price protection stopped this conversion after deposit. The historical deposit may already have been withdrawn. Check the current pool credit and staging balance separately.',
  paid: 'The receiver recorded the output payment. Check the original payout block before relying on delivery.',
};
const unavailable = Object.freeze({state:'unavailable', guidance:guidance.unavailable});
const u64 = n => typeof n === 'bigint' && n >= 0n && n < (1n << 64n);
const byte = (n,max) => Number.isInteger(n) && n >= 0 && n <= max;
function requireValue(ok) {
  if (!ok) throw new Error('Unusable conversion observation');
}

function address(p) {
  const b = p instanceof Uint8Array ? p : p.toUint8Array();
  requireValue(b instanceof Uint8Array && b.length >= 1 && b.length <= 29);
  const id = Principal.fromUint8Array(b);
  requireValue(!id.isAnonymous());
  return id.toText();
}

function classify(c, done, pool) {
  const numbers = [c.started,c.completed,c.pool_id,c.sent_at,c.expires,c.amount,c.sent_amount,
    c.quoted_input,c.fee0,c.fee1,c.wallet_block,c.staged_residual,c.deposited,
    c.output,c.payout_block,c.paid,c.minimum];
  requireValue(numbers.every(u64) && c.started > 0n && typeof c.wallet_ok === 'boolean' &&
    typeof c.allowance === 'boolean' && byte(c.choice,2));
  if (done) {
    requireValue(c.stage === 6 && c.completed >= c.started && c.completed >= c.sent_at &&
      (c.code === 0 || c.code === 3));
  } else {
    requireValue(byte(c.stage,5) && c.stage > 0 && c.code === 0 && c.completed === 0n);
  }
  const empty = c.paid === 0n && c.payout_block === 0n;
  const noDebit = c.sent_at === 0n && !c.wallet_ok && c.wallet_block === 0n &&
    c.deposited === 0n && c.output === 0n && c.expires === 0n && empty;
  if (c.stage === 1) {
    requireValue(noDebit);
    return 'pending';
  }

  const [inputFee,outputFee] = c.side === 0 ? [c.fee0,c.fee1] : [c.fee1,c.fee0];
  const expected = c.quoted_input - (c.allowance ? 0n : inputFee);
  requireValue(c.pool_id > 0n && address(c.recipient) === pool && c.amount > 10n * inputFee &&
    c.quoted_input > 0n && c.quoted_input <= 1_000_000_000_000n &&
    c.quoted_input === c.amount - (c.allowance ? 4n : 2n)*inputFee &&
    c.sent_amount === c.quoted_input + inputFee);
  // A prepared sent_amount is a plan. The dispatch timestamp is still zero.
  if (done && c.code === 3 && noDebit) {
    requireValue(c.minimum === 0n);
    return 'unfunded';
  }
  requireValue(c.sent_at >= c.started && (c.minimum > 0n || c.choice === 2));
  if (c.stage === 2) {
    requireValue(!c.wallet_ok && c.wallet_block === 0n && c.deposited === 0n &&
      c.output === 0n && c.expires === 0n && empty);
    return 'unknown';
  }
  // An exact existing allowance can be observed without an approval block.
  requireValue(c.wallet_ok || (c.allowance && c.wallet_block === 0n));
  if (done) {
    requireValue(c.deposited === expected);
    if (c.code === 3) {
      requireValue(empty && c.output === 0n && c.expires === 0n);
      return 'deposited';
    }
    // Block zero is valid. Only the completed withdrawal proves a net payment.
    requireValue(c.expires > 0n && c.paid > 0n && c.paid + outputFee === c.output && c.output >= c.minimum);
    return 'paid';
  }
  requireValue(empty && c.deposited === (c.stage === 3 ? 0n : expected) &&
    (c.stage === 5 ? c.output > outputFee && c.output >= c.minimum : c.output === 0n));
  return c.expires === 0n ? 'pending' : 'unknown';
}

// The caller binds the generated Wire client to one authenticated controller.
// Match the receiver and both sides of the route before sampling any balances.
// Clone each reply immediately in case the transport reuses its response buffer.
export async function inspectConversion(options) {
  try {
    const {fees, id, route, side} = options;
    const [receiver,pool,token,outputToken] =
      [options.receiver,options.pool,options.token,options.outputToken].map(address);
    requireValue(new Set([receiver,pool,token,outputToken]).size === 4 &&
      byte(route,127) && byte(side,1) && u64(id) && id > 0n);
    const call = fees.call;
    async function read(name,...args) {
      requireValue(typeof call === 'function' && fees.call === call && address(fees.canisterId) === receiver);
      const value = structuredClone(await call.call(fees,name,...args));
      requireValue(fees.call === call && address(fees.canisterId) === receiver);
      return value;
    }
    async function observe() {
      const info = await read('info');
      requireValue(info.controller === true && info.paused === false && address(info.receiver) === receiver);
      const status = await read('status');
      requireValue(byte(status.count,128) && route < status.count && byte(status.phase,6) &&
        u64(status.generation) && u64(status.completed) && u64(status.active.id) &&
        (status.active.id === 0n || status.active.id === status.completed + 1n));
      const done = status.completed >= id;
      const earliest = info.earliest_log;
      requireValue(u64(earliest) && (status.completed === 0n ? earliest === 0n :
        earliest > 0n && earliest <= status.completed && status.completed - earliest < 512n));
      if (done) requireValue(id >= earliest && status.completed - id < 512n);
      const terms = await read('route',route);
      requireValue(address(terms.pool) === pool && terms.fee_ppm === 3000 &&
        address(terms['token'+side]) === token && address(terms['token'+(1-side)]) === outputToken);
      const rows = await read('logs',id-1n,1);
      requireValue(Array.isArray(rows) && rows.length === (done ? 1 : 0));
      const c = done ? rows[0] : status.active;
      requireValue(c.id === id && c.kind === 2 && c.route === route && c.side === side);
      return {earliest,status,terms,c,state:classify(c,done,pool)};
    }
    const before = await observe();
    const sample = await read('balances',route,side);
    requireValue(Array.isArray(sample?.some) && sample.some.length === 4);
    const [wallet,staged,credit,fee] = sample.some;
    requireValue([wallet,staged,credit,fee].every(u64));
    const after = await observe();
    requireValue(isDeepStrictEqual(before,after));
    const {c,state} = after;
    return Object.freeze({
      receiver,pool,token,outputToken,id,side,route,state,
      deposited:c.deposited,paid:c.paid,stage:c.stage,code:c.code,
      wallet,staged,credit,fee,walletBlock:c.wallet_ok ? c.wallet_block : null,
      payoutBlock:state === 'paid' ? c.payout_block : null,
      poolRequest:c.pool_id === 0n ? null : c.pool_id,
      guidance:guidance[state],
    });
  } catch {
    // No partial answer when a call, validation or consistency check fails.
    return unavailable;
  }
}
