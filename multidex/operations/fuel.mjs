// Local operator simulation for MULTIDEX §8.5. No network, canister export,
// authority over customer funds or facility to issue a real top-up.
// Time is nanoseconds. Both test ICP and the reference ICPUSD use 8 decimals.
export const ICP = 100_000_000n, FEE = 10_000n;
export const SECOND = 1_000_000_000n, WINDOW = 600n * SECOND, DAY = 86400n * SECOND;
const min = (a, b) => a < b ? a : b;
const nat = n => typeof n === 'bigint' && n >= 0n;
const same = (left, right) => left.ledger === right.ledger && left.block === right.block;
const terms = ['ledger', 'from', 'to', 'subaccount', 'amount', 'fee', 'memo', 'created'];
const idle = (state, reason) => ({state, action:{kind:'idle', reason}});

export function start(routes, controller, now) {
  if (!nat(now) || !controller || !routes.length ||
      new Set(routes.map(r => r.ledger)).size !== routes.length ||
      !routes.every(r => r.ledger && r.from && r.to && r.from !== r.to &&
        /^[0-9a-f]{64}$/.test(r.subaccount) && nat(r.balance))) throw Error('invalid fixture');
  return {routes:routes.map(r => ({...r})), controller, day:now, spent:0n, next:0n, last:null,
    active:null, counted:[], review:[], cycles:0n, gross:0n};
}

function balance(state, ledger, delta) {
  return {...state, routes:state.routes.map(r =>
    r.ledger === ledger ? {...r, balance:r.balance + delta} : r)};
}

// Each decision produces at most one external intent. Fixture clocks and
// principal identities are supplied by the test driver.
export function plan(state, input) {
  const {ledger, now, caller, amount, enabled, cycles, freezing, dailyBurn, usd = 0n} = input;
  const auto = input.kind === 'tick';
  if (!nat(now) || now < state.day || (state.last !== null && now < state.last))
    return idle(state, 'clock');
  if (auto ? !enabled : caller !== state.controller || !['manual','retry'].includes(input.kind))
    return idle(state, 'disabled or unauthorized');
  if (auto && now < state.next) return idle(state, 'cooldown');
  if (state.active) {
    const p = state.active;
    if (p.phase !== 'pending' || (!auto && input.kind !== 'retry')) return idle(state, p.phase);
    return {state:auto ? {...state, next:now + WINDOW} : state,
      action:{kind:'notify', ledger:p.ledger, block:p.block, alert:now - p.since > 3600n * SECOND}};
  }
  const route = state.routes.find(r => r.ledger === ledger);
  if (!route || input.kind === 'retry') return idle(state, 'unwired or no payment');
  if (auto) {
    if (![cycles, freezing, dailyBurn, usd].every(nat) || freezing === 0n ||
        cycles > freezing + (dailyBurn > 2_000_000_000_000n ? dailyBurn : 2_000_000_000_000n))
      return idle(state, 'healthy or unknown');
    state = {...state, next:now + WINDOW};
    if (route.balance < ICP) {
      // A stage-one quote request, never a credit or a simulated fill.
      if (usd === 0n) return idle(state, 'empty');
      return {state, action:{kind:'stage', spend:min(500n * ICP, usd), slippageE8:2_000_000n}};
    }
  }
  const gross = auto ? min(route.balance, 100n * ICP) : amount;
  if (!nat(gross) || gross <= 100n * FEE || gross > route.balance) return idle(state, 'amount');
  if (now - state.day >= DAY) state = {...state, day:now, spent:0n};
  if (auto && state.spent + gross > 500n * ICP) return idle(state, 'daily cap');
  // TPUP is fixed. Never issue two otherwise identical dated transactions.
  if (now === state.last) return idle(state, 'duplicate time');
  const {from, to, subaccount} = route;
  const request = {ledger, from, to, subaccount, amount:gross-FEE, fee:FEE, memo:'TPUP', created:now};
  return {state:{...balance(state, ledger, -gross), last:now,
      active:{...request, gross, phase:'sent'}}, action:{kind:'transfer', ...request}};
}

// Only a definitive refusal of the original dispatch restores the debit.
// A lost reply can advance solely via a full receipt read from the pinned peer.
export function transfer(state, reply) {
  const p = state.active;
  if (!p || p.phase !== 'sent' || reply.ledger !== p.ledger || reply.created !== p.created)
    return state;
  if (reply.kind === 'refused')
    return {...balance(state, p.ledger, p.gross), active:null};
  if (nat(reply.now) && reply.now - state.day >= DAY) state = {...state, day:reply.now, spent:0n};
  const charged = {...state, spent:state.spent + p.gross, active:{...p, phase:'ambiguous'}};
  return reply.kind === 'accepted' ? prove(charged, {...p, block:reply.block}, reply.now) : charged;
}

// Caller supplies an authenticated normalized receipt. Evidence discovery,
// verification of the reader and absence proofs are outside this simulator.
export function prove(state, receipt, now) {
  const p = state.active;
  if (p?.phase !== 'ambiguous' || !nat(now) || now < p.created || !nat(receipt.block) ||
      !terms.every(k => receipt[k] === p[k]) ||
      [...state.counted, ...state.review].some(r => same(r, receipt))) return state;
  return {...state, active:{...p, phase:'pending', block:receipt.block, since:now}};
}

export function notified(state, reply) {
  const p = state.active;
  if (p?.phase !== 'pending' || !same(p, reply)) return state;
  if (reply.kind === 'terminal')
    return {...state, active:null, review:[...state.review, p]};
  if (reply.kind !== 'minted' || !nat(reply.cycles) || reply.cycles === 0n) return state;
  return {...state, active:null, cycles:state.cycles + reply.cycles, gross:state.gross + p.gross,
    counted:[...state.counted, {ledger:p.ledger, block:p.block}]};
}
