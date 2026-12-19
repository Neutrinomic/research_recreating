// Local PocketIC bridge. No wallet approval, ledger operation or order entry
// follows an internal pool movement. Each user action has its own review.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const methods = ['pool_receipt', 'create_pool', 'fund_pool', 'return_pool_cash'];
const actions = ['poolReceipt', 'createPool', 'fundPool', 'returnPoolCash'];
const ceiling = 10n ** 28n;
const minimum = 10_000_000n;
const recentLimit = 32;
const terms = 'type user principal exchange token generation key pool_id name isolated amount confirm';
const same = (a,b) => terms.split(' ').every(k => a[k] === b[k]);
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const integer = n => typeof n === 'bigint' && n >= 0n && n < 1n << 64n;
const cash = n => typeof n === 'bigint' && n >= 0n && n <= ceiling;
const validName = s => typeof s === 'string' && s.length <= 128 && s.isWellFormed() &&
  Array.from(s).length <= 64 && !/^[=+@-]|[\u0000-\u001f\u007f-\u009f]/u.test(s);

export const supportsPools = wire => Boolean(wire.pool_account && methods.every(method => wire[method]));
export const poolMessage = type => type === 'poolAccount' || actions.includes(type) ||
  type === 'reviewPoolClosure' || type === 'closeUnusedPoolKey';

function blank(key, code) {
  return {code, key, op:0, pool_id:0n, name:'', isolated:false, amount:0n,
    cash_after:0n, wallet_after:0n, when_ns:0n, revision:0n};
}

function checkedAccount(a) {
  assert.ok(a?.code === 0 && integer(a.revision) && [a.free,a.held,a.locked,a.cash].every(cash) &&
    Array.isArray(a.pools) && a.pools.length <= 64, 'invalid pool account');
  let previous = 0n, total = 0n;
  const pools = a.pools.map(row => {
    const {pool_id,name,isolated,cash:balance,revision} = row;
    assert.ok(integer(pool_id) && pool_id > previous && validName(name) &&
      typeof isolated === 'boolean' && cash(balance) && integer(revision) &&
      revision > 0n && revision <= a.revision, 'invalid pool row');
    previous = pool_id;
    total += balance;
    return Object.freeze({pool_id,name,isolated,cash:balance,revision});
  });
  const sum = a.free + a.held + a.locked + a.cash;
  assert.ok(total === a.cash && sum <= ceiling && (a.revision > 0n || sum === 0n), 'invalid pool totals');
  return Object.freeze({code:0,revision:a.revision,free:a.free,held:a.held,locked:a.locked,
    cash:total,pools:Object.freeze(pools)});
}

function checkedReceipt(row, key, request, writing, closure) {
  const codes = writing ? [0,1,3,5,6,7,8,10] : [0,10];
  assert.ok(row?.key === key && codes.includes(row.code), 'invalid pool receipt');
  if (row.code || !row.op) {
    // Successful updates must return a committed effect. Missing reads
    // and conflicts never imply that an earlier message cannot arrive.
    assert.ok(!writing || row.code !== 0, 'missing updated pool receipt');
    assert.deepEqual({...row}, blank(key,row.code));
    return Object.freeze({...row});
  }
  const {op,pool_id,name,isolated,amount,wallet_after,cash_after,revision,when_ns} = row;
  if (op === 4) {
    assert.ok(closure && integer(revision) && revision > 0n && integer(when_ns) && when_ns > 0n,
      'invalid pool closure');
    assert.deepEqual({...row},{...blank(key,0),op,revision,when_ns});
    return Object.freeze({...row});
  }
  assert.ok([1,2,3].includes(op) && integer(pool_id) && pool_id > 0n && validName(name) &&
    typeof isolated === 'boolean' && integer(revision) && revision > 0n && integer(when_ns) && when_ns > 0n &&
    [amount,wallet_after,cash_after].every(cash) && wallet_after + cash_after <= ceiling,
    'invalid committed pool receipt');
  if (op === 1) assert.ok(amount === 0n && cash_after === 0n);
  if (op === 2) assert.ok(amount > 0n && cash_after >= amount && (amount >= minimum || wallet_after === 0n));
  if (op === 3) assert.ok(amount > 0n && wallet_after >= amount);
  if (request) {
    assert.ok(actions[op] === request.type && name === request.name && isolated === request.isolated &&
      (op === 1 || pool_id === BigInt(request.pool_id)) && amount === BigInt(request.amount),
      'pool receipt does not match the reviewed instruction');
  }
  return Object.freeze({code:0,key,op,pool_id,name,isolated,amount,wallet_after,cash_after,revision,when_ns});
}

// Keep only recent consent and outcomes here. Long-term receipts live on
// the exchange. Pool activity must not consume the gateway's payout slots.
function remember(map, key, value, limit) {
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

export function createPoolGateway({api, records, people, exchange, enabled, poolClosure, check, fields, uint, unknownMaker}) {
  const owners = new Map();
  return async item => {
    const {type,user} = item, who = people.get(user);
    check(enabled && who && poolMessage(type));
    const principal = who.toText();
    check(item.principal === principal && item.exchange === exchange);
    if (!owners.has(user)) owners.set(user, {reviews:new Map(),recent:new Map(),closures:new Map()});
    const owner = owners.get(user);
    const scope = {principal,exchange};
    if (type === 'poolAccount') {
      fields(item,'type user principal exchange');
      const account = checkedAccount(await api(who,'pool_account'));
      const generation = randomUUID();
      // Different tabs can review independently. Retire a generation
      // before dispatch, including on transport failure.
      remember(owner.reviews, generation, {account,until:performance.now()+300_000}, 8);
      return {...scope,account,generation};
    }
    const closing = type === 'closeUnusedPoolKey', reviewing = type === 'reviewPoolClosure';
    const original = closing || reviewing ? item.original : item;
    if (closing || reviewing) {
      check(poolClosure);
      fields(item,'type user principal exchange original'+(closing?' closureGeneration confirm':''));
      check(original?.user === user && original.principal === principal && original.exchange === exchange);
    }
    const key = uint(original.key), op = actions.indexOf(original.type);
    check(key > 0n);
    const prior = owner.pending?.key === key ? owner.pending : owner.recent.get(key);

    function finish(entry, receipt) {
      if (owner.pending === entry) owner.pending = undefined;
      remember(owner.recent,key,{...entry,receipt},recentLimit);
    }

    async function lookup(request=prior?.attempt) {
      const row = checkedReceipt(await api(who,'pool_receipt',key),key,request,false,poolClosure);
      if (prior?.receipt?.op) assert.deepEqual(row,prior.receipt,'changed immutable pool receipt');
      if (row.op && prior) finish(prior,row);
      // A transport failure has no cached refusal. The browser may
      // acknowledge a known refusal only for the exact saved generation.
      const receipt = !row.code && !row.op && prior?.receipt?.code ? prior.receipt : row;
      return {...scope,receipt,...(request ? {attempt:request} : {})};
    }

    if (type === 'poolReceipt') {
      fields(item,'type user principal exchange key');
      return lookup();
    }
    fields(original,terms);
    const {generation,token,name,isolated} = original;
    check(op > 0 && original.confirm === true && [1,2,3,4].includes(token) && validName(name) &&
      typeof isolated === 'boolean' && uuid(generation));
    const id = uint(original.pool_id), amount = uint(original.amount,128);
    check(op === 1 ? id === 0n && amount === 0n : id > 0n && amount > 0n && cash(amount));
    const attempt = Object.freeze({...original});
    if (closing || reviewing) {
      // The original review can be old or predate this bridge. Only a
      // fresh, empty owner read can arm a separate one-use confirmation.
      const grant = owner.closures.get(key);
      if (reviewing || grant?.generation === item.closureGeneration) owner.closures.delete(key);
      check(!records.has(user+'/'+attempt.key) && (!prior || same(prior.attempt,attempt)));
      if (reviewing) {
        const result = await lookup(attempt);
        if (result.receipt.code || result.receipt.op) return result;
        const closureGeneration = randomUUID();
        remember(owner.closures,key,{generation:closureGeneration,attempt,until:performance.now()+90_000},8);
        return {...result,closureGeneration};
      }
      const {closureGeneration} = item;
      check(item.confirm === true && grant && grant.generation === closureGeneration &&
        performance.now() < grant.until && same(grant.attempt,attempt));
      const row = await api(who,'close_unused_pool_key',key);
      const receipt = checkedReceipt(row,key,attempt,true,true);
      if (prior?.receipt?.op) assert.deepEqual(receipt,prior.receipt,'changed immutable pool receipt');
      // A refused close leaves the original transfer uncertain. Never
      // cache that response as a rejection of the transfer itself.
      if (receipt.op) finish(prior || {key,attempt},receipt);
      return {...scope,attempt,closureGeneration,receipt};
    }
    const review = owner.reviews.get(generation);
    owner.reviews.delete(generation);
    const refuse = code => {
      const receipt = Object.freeze(blank(key,code));
      if (!prior && code !== 10) finish({key,attempt},receipt);
      return {...scope,token,generation,receipt,attempt};
    };
    if (prior) {
      if (!same(attempt,prior.attempt)) return refuse(10);
      return {...await lookup(),token,generation};
    }
    if (records.has(user+'/'+key)) return refuse(10);
    // An unknown generation may already have committed, even when a
    // restarted gateway has issued newer reviews. Keep the marker and
    // require a separate owner lookup. Only known unused reviews can
    // produce a definitive local refusal.
    if (!review) return refuse(10);
    if (performance.now() >= review.until || (op !== 3 &&
        (owner.pending || Array.from(owner.recent.values()).some(entry => !entry.receipt) || unknownMaker(user))))
      return refuse(9);
    if (op !== 1) {
      const pool = review.account.pools.find(p => p.pool_id === id);
      if (!pool || pool.name !== name || pool.isolated !== isolated) return refuse(9);
      if (amount > (op === 2 ? review.account.free : pool.cash)) return refuse(6);
      if (op === 2 && amount < minimum && amount !== review.account.free) return refuse(5);
    }
    const entry = {key,attempt};
    // Keep the first unanswered instruction pinned across independent
    // cash returns. A return has no authority to open or fund a pool.
    if (owner.pending) remember(owner.recent,key,entry,recentLimit);
    else owner.pending = entry;
    const args = op === 1 ? [name,isolated] : [id,amount];
    const row = await api(who,methods[op],key,...args);
    const receipt = checkedReceipt(row,key,attempt,true);
    finish(entry,receipt);
    return {...scope,token,generation,receipt,attempt};
  };
}
