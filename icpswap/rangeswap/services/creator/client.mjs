// Headless J15/J16 client for the pinned registry Wire interface.
// "confirm" is the only method that can submit an update. Ledger adapters
// provide reads only. All displayed quantities are exact atomic units.
import {Principal} from '@icp-sdk/core/principal';
import {initialPrice, pair} from '../../test/wallet/prices.mjs';

const STAGE = 1, PULL = 2, WITHDRAW = 3, ISSUE = 4, RETURN = 5, CREATE = 6;
const PENDING = 1, DONE = 2, READY = 4, HELD = 5, EXISTS = 8;
const states = ['', 'pending', 'completed', 'refused', 'ready', 'held', 'spent', 'returned', 'existing'];
const GENERAL = 128, CAP = 256, MAX = (1n << 64n) - 1n;
const need = (condition, message) => {if (!condition) throw new Error(message);};
const text = bytes => Principal.fromUint8Array(Uint8Array.from(bytes)).toText();
const bytes = name => Principal.fromText(name).toUint8Array();
const hex = data => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
const encode = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? {integer:String(v)} : v);
const same = (a,b) => encode(a) === encode(b);
const account = (name, sub = null) => ({owner:Principal.fromText(name), subaccount:sub ? [Uint8Array.from(sub)] : []});
function pin(p) {
  const name = p.toText();
  need(bytes(name).length && !Principal.fromText(name).isAnonymous(), 'Invalid principal');
  return name;
}
function nat(n, positive = false) {
  need(typeof n === 'bigint' && n >= (positive ? 1n : 0n) && n <= MAX, 'Invalid uint64');
  return n;
}
function freeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.values(o).forEach(freeze);
    Object.freeze(o);
  }
  return o;
}
function ledgerAmounts(kind, amount, fee) {
  const gross = kind === PULL ? nat(amount + fee) : amount;
  need(gross > fee, 'Gross must cover the ledger fee');
  return {gross, fee, net:gross-fee};
}

export function creatorClient({owner, registry, manager, base, quote, feePpm, quotePerBase,
  poolHash, connected, registryCall, poolCall, ledger, journal, now}) {
  const ownerId = pin(owner), registryId = pin(registry), bankId = pin(manager);
  const input = t => ({ledger:Principal.fromText(pin(t.ledger)), decimals:t.decimals});
  const initialBase = input(base), initialQuote = input(quote);
  const p = pair(initialBase, initialQuote, feePpm);
  const a = p.ledger0.toText(), b = p.ledger1.toText();
  need(![a,b,bankId].includes(registryId), 'Registry cannot be a ledger');
  need(typeof poolHash === 'string' && /^[a-f0-9]{64}$/.test(poolHash) && !/^0+$/.test(poolHash),
    'Pin the approved pool Wasm SHA-256');
  const scope = freeze({owner:ownerId, registry:registryId, manager:bankId, key:p.key,
    ledger0:a, ledger1:b, tier:feePpm, spacing:p.spacing});
  function price() {
    try {
      return {quotePerBase, base:p.forward ? a : b, quote:p.forward ? b : a,
        baseDecimals:initialBase.decimals, quoteDecimals:initialQuote.decimals,
        ...initialPrice(p,quotePerBase)};
    } catch (error) {
      // Extremely small raw ratios can truncate to zero before the square root.
      if (error instanceof RangeError) throw new RangeError('Initial price outside pool domain', {cause:error});
      throw error;
    }
  }
  const caller = () => Principal.fromText(ownerId);
  const call = registryCall(Principal.fromText(registryId), caller());
  const bank = ledger(Principal.fromText(bankId), caller());
  const key = id => [registryId,ownerId,id].join('/');
  const address = bytes(ownerId);
  const staging = new Uint8Array(32);
  staging[0] = address.length;
  staging.set(address,1);
  let generation = 0, current;

  function guard(g) {
    if (connected()?.toText() !== ownerId) invalidate();
    need(g === generation, 'Wallet changed or approval expired');
  }
  function invalidate() {
    current = null;
    return ++generation;
  }
  async function settings() {
    const [meta, wallet] = await Promise.all([call('metadata'), call('wallet')]);
    need(text(meta.ledger) === bankId, 'Wrong manager ledger');
    need(hex(staging) === hex(wallet.subaccount), 'Staging account does not match owner');
    return {available:nat(wallet.available), high:nat(wallet.high), managerFee:nat(meta.fee),
      currentPrice:nat(meta.price,true), enabled:meta.enabled, ready:meta.ready,
      candidates:meta.available, hash:hex(meta.hash), revision:meta.changes, admissions:meta.admissions};
  }
  function checkPair(row) {
    need(text(row.ledger0) === a && text(row.ledger1) === b && row.tier === feePpm,
      'Receipt belongs to another pair or fee tier');
  }
  async function activation(entry, expected) {
    checkPair(entry);
    const id = text(entry.id);
    need(entry.spacing === p.spacing && hex(entry.hash) === poolHash, 'Unapproved pool image or spacing');
    if (expected) {
      need(expected.pool === id && expected.creation === entry.creation, 'Pool generation changed');
      if (expected.state === DONE) need(text(entry.creator) === ownerId, 'Wrong pool creator');
    }
    const result = {id, creation:entry.creation, phase:entry.phase, creator:text(entry.creator)};
    if (entry.phase !== 3) return result;
    const pool = poolCall(Principal.fromText(id), caller());
    const [meta, terms] = await Promise.all([pool('metadata'), pool('pool_terms')]);
    need(text(meta.ledger0) === a && text(meta.ledger1) === b && terms.fee_ppm === feePpm
      && terms.spacing === p.spacing && terms.creation === entry.creation && text(terms.registry) === registryId
      && text(terms.creator) === result.creator && !terms.retired, 'Pool does not match the registry');
    need([0,1,2].includes(meta.mode), 'Unknown market mode');
    return {...result, mode:meta.mode, modeLabel:['open','restricted','paused'][meta.mode],
      tick:meta.tick, sqrt:[...meta.sqrt],
      canProvideLiquidity:terms.can_deposit, activeLiquidity:[...terms.active]};
  }
  async function find() {
    const entry = (await call('get_pool',bytes(a),bytes(b),feePpm))?.some;
    if (entry) checkPair(entry);
    return entry;
  }
  async function inspect() {
    const g = generation;
    guard(g);
    const [wallet, entry] = await Promise.all([settings(), find()]);
    const pool = entry ? await activation(entry) : null;
    guard(g);
    return freeze({...scope,...wallet,pool});
  }
  async function row(id, check = true) {
    const r = await call('operation', nat(id,true));
    if (r.code === 8) return null;
    need(r.code === 0 && id === r.id && r.ticket > 0n && states[r.state], 'Invalid registry receipt');
    if (r.kind >= ISSUE && check) checkPair(r);
    const amounts = r.kind <= WITHDRAW ? ledgerAmounts(r.kind,r.amount,r.fee) : {};
    return {id, ticket:r.ticket, kind:r.kind, state:r.state, status:states[r.state],
      amount:r.amount, fee:r.fee, link:r.link, expires:r.expires, created:r.created, ...amounts,
      block:r.block?.some ?? null, pool:r.creation ? text(r.pool) : null, creation:r.creation,
      sqrt:[...r.sqrt], pair:r.kind >= ISSUE ? [text(r.ledger0),text(r.ledger1),r.tier].join('_') : null};
  }
  function matches(r, plan) {
    need(plan.owner === ownerId && plan.registry === registryId && plan.manager === bankId
      && plan.key === p.key && r.id === plan.id && r.kind === plan.kind && r.amount === plan.amount
      && r.fee === plan.fee && r.expires === plan.expires && r.link === plan.link
      && (r.kind !== CREATE || same(r.sqrt,plan.initial.sqrt)), 'Request number or signed terms conflict');
  }
  async function resume(id) {
    const g = generation;
    guard(g);
    const [wallet,r,plan] = await Promise.all([settings(),row(nat(id,true)),journal.read(key(id))]);
    if (r && plan) matches(r,plan);
    let pool = null;
    if (r?.kind === CREATE && [DONE,EXISTS].includes(r.state)) {
      const record = (await call('pool_by_creation',r.creation))?.some;
      need(record, 'Missing activation generation');
      pool = await activation(record,r);
    }
    guard(g);
    return freeze({...scope, id, wallet, receipt:r, pool,
      status:r?.status ?? (plan ? 'unknown' : 'missing')});
  }
  async function history() {
    const items = [];
    let after = 0n;
    for (;;) {
      const ids = await call('operations',after,32);
      need(ids.length <= 32 && items.length + ids.length <= CAP, 'History exceeds registry bounds');
      for (const id of ids) {
        need(id > after, 'History cursor did not advance');
        after = id;
      }
      const rows = await Promise.all(ids.map(id => row(id,false)));
      need(rows.every(Boolean), 'Incomplete registry history');
      items.push(...rows);
      if (ids.length < 32) return items;
    }
  }
  async function launch(action, w) {
    const initial = price();
    const [entry,t0,t1,items] = await Promise.all([
      find(), call('token_fee',bytes(a)),call('token_fee',bytes(b)),history(),
    ]);
    need(!entry || entry.phase === 5, 'Pool already active or being provisioned');
    need(w.enabled && w.ready && w.hash === poolHash && w.candidates > 0,
      'Creation disabled or no provisioned candidate for this Wasm');
    need(t0?.some !== undefined && t1?.some !== undefined, 'Both tokens must be enabled');
    need(w.admissions + ({fund:3,issue:2,create:1})[action] <= GENERAL, 'Insufficient registry admissions');
    if (action !== 'create') {
      need(!items.some(r => r.pair === p.key && r.kind === ISSUE && [READY,HELD].includes(r.state)),
        'Existing passcode for this pair');
    }
    if (action === 'fund') {
      need(!items.some(r => [PULL,STAGE].includes(r.kind) && r.state === PENDING), 'Reconcile the pending funding');
    }
    return {initial, tokenFees:[t0.some,t1.some], hash:w.hash, candidates:w.candidates, revision:w.revision};
  }
  async function funding(plan, via) {
    need(['stage','pull'].includes(via), 'Select stage or pull');
    const net = plan.currentPrice - plan.balance;
    need(net > 0n, 'Wallet already covers the passcode');
    const fee = plan.managerFee, gross = nat(net + fee);
    const kind = via === 'stage' ? STAGE : PULL;
    const amount = kind === STAGE ? gross : net;
    need(amount <= 1_000_000_000_000n, 'Deposit exceeds registry limit');
    need(await bank.icrc1_fee() === fee, 'Manager ledger fee changed');
    const source = account(ownerId), spender = account(registryId);
    let target, ready;
    if (kind === STAGE) {
      const existing = await bank.icrc1_balance_of(account(registryId,staging));
      const topUp = existing < gross ? gross-existing : 0n;
      ready = topUp === 0n;
      target = {method:'icrc1_transfer', owner:registryId, subaccount:[...staging],
        existing, amount:topUp, externalFee:ready ? 0n : fee, minimumBalance:ready ? 0n : topUp+fee};
    } else {
      const [grant, balance] = await Promise.all([
        bank.icrc2_allowance({account:source, spender}), bank.icrc1_balance_of(source),
      ]);
      const expiresAt = grant.expires_at[0] ?? null;
      const sufficient = grant.allowance >= gross && (expiresAt === null || expiresAt >= plan.expires);
      const externalFee = sufficient ? 0n : fee;
      ready = sufficient && balance >= gross;
      target = {method:'icrc2_approve', spender:registryId, subaccount:null,
        amount:gross, expectedAllowance:grant.allowance, currentExpiry:expiresAt, expires:plan.expires,
        needsApproval:!sufficient, externalFee, balance, minimumBalance:gross+externalFee};
    }
    return {...plan,kind,amount,gross,net,fee,target, status:ready ? 'review' : 'ledger-required'};
  }
  async function build(input) {
    const {action, expires} = input;
    const w = await settings();
    const common = {...scope,action,balance:w.available,currentPrice:w.currentPrice,managerFee:w.managerFee};
    if (action === 'reconcile') {
      const r = await row(input.request);
      need(r?.state === PENDING && [STAGE,PULL,WITHDRAW,CREATE].includes(r.kind), 'No pending receipt');
      const previous = await journal.read(key(r.id));
      if (previous) matches(r, previous);
      const block = input.block === undefined ? null : nat(input.block);
      need(block === null || r.kind !== CREATE, 'Activation does not use a ledger block');
      return {...common,id:r.id,receipt:r,block,status:'review'};
    }
    const id = nat(w.high+1n,true);
    need(w.admissions < CAP && id <= MAX - BigInt(CAP-1-w.admissions), 'No registry request capacity');
    const plan = {...common,id,expires:nat(expires,true),link:0n,fee:0n,status:'review'};
    need(!await journal.read(key(id)), 'Previous submission is unresolved. Resume its receipt');
    if (action === 'fund') return funding({...plan,...await launch(action,w)},input.via);
    if (action === 'issue') {
      const preflight = await launch(action,w);
      need(w.available >= w.currentPrice, 'Insufficient manager wallet');
      return {...plan,...preflight,kind:ISSUE,amount:w.currentPrice,gross:w.currentPrice,net:w.currentPrice};
    }
    if (action === 'withdraw') {
      const gross = nat(input.gross,true);
      need(gross <= w.available, 'Insufficient manager wallet');
      if (w.admissions >= GENERAL) {
        // The registry reserves its final admissions for returning rights and
        // withdrawing the full wallet after all other operations settle.
        need(gross === w.available, 'Reserved exit requires the full wallet balance');
        const rows = await history();
        need(!rows.some(r => [PENDING,READY,HELD].includes(r.state)),
          'Return outstanding passcodes and reconcile pending operations first');
        need(rows.filter(r => r.kind === WITHDRAW && r.ticket > BigInt(GENERAL)).length < 2,
          'Reserved withdrawal attempts exhausted');
      }
      need(await bank.icrc1_fee() === w.managerFee, 'Manager ledger fee changed');
      return {...plan,kind:WITHDRAW,amount:gross,destination:ownerId,...ledgerAmounts(WITHDRAW,gross,w.managerFee)};
    }
    need(action === 'create' || action === 'return', 'Unsupported creator action');
    const issue = await row(input.issuance);
    need(issue?.kind === ISSUE && issue.state === READY, 'Passcode is missing or unavailable');
    const right = {...plan,issuance:issue.id,link:issue.ticket,amount:issue.amount,originalPrice:issue.amount};
    if (action === 'return') return {...right,kind:RETURN,gross:issue.amount,net:issue.amount};
    return {...right,kind:CREATE,...await launch(action,w)};
  }
  async function validate(g, plan) {
    if (plan.action !== 'reconcile') {
      const time = nat(await now());
      need(plan.expires > time && plan.expires-time <= 3_600_000_000_000n, 'Invalid or expired request');
    }
    guard(g);
  }
  async function review(options) {
    const g = invalidate();
    guard(g);
    const input = freeze(structuredClone(options));
    const plan = freeze(await build(input));
    await validate(g,plan);
    if (plan.status === 'review') current = {input,plan};
    return plan;
  }
  function submit(plan) {
    const {kind,id,link,expires,amount,fee} = plan;
    if (plan.action === 'reconcile') return plan.block === null
      ? call('reconcile',id) : call('reconcile_at',id,plan.block);
    if (kind === ISSUE) return call('issue',id,bytes(a),bytes(b),feePpm,amount,expires);
    if (kind === RETURN) return call('return_code',id,link,expires);
    if (kind === CREATE) return call('create_pool',id,link,[...plan.initial.sqrt],expires);
    return call('move_funds',id,kind,amount,fee,expires);
  }
  async function confirm(plan) {
    const g = generation;
    guard(g);
    need(current && current.plan === plan, 'Use the current, unmodified review');
    const {input} = current;
    current = null;
    need(same(plan,await build(input)), 'Terms changed. Review again');
    await validate(g,plan);
    const record = plan.action !== 'reconcile';
    if (record) {
      need(await journal.insert(key(plan.id), plan), 'Request already submitted');
      try { await validate(g,plan); }
      catch (error) {await journal.discard(key(plan.id),plan); throw error;}
    }
    let result;
    try {
      guard(g);
      result = await submit(plan);
    } catch {
      guard(g);
      return freeze({...scope,id:plan.id,status:'unknown'});
    }
    guard(g);
    if (record && result.code !== 0) {
      await journal.discard(key(plan.id),plan);
      return freeze({...scope,id:plan.id,status:'rejected',code:result.code});
    }
    if (record) {
      if (result.kind >= ISSUE) checkPair(result);
      matches(result,plan);
    }
    return resume(plan.id);
  }
  return Object.freeze({inspect,review,confirm,resume,invalidate});
}
