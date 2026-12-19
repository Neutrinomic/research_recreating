// Opt-in recovery for a creator wallet after its ordinary attempts are spent.
// Only confirm() submits an update. Never classify an absent reply as refusal.
import {Principal} from '@icp-sdk/core/principal';

const SECOND = 1_000_000_000n;
const MAX = (1n << 64n)-1n;
const RESERVED = 16, SHARED = 5600;
const hints = Object.freeze({
  0:'Review the full withdrawal and current fee.',
  1:'Invalid exit. Refresh the wallet.',
  2:'Conflicting exit sequence. Inspect its receipt.',
  3:'Select the authenticated wallet owner.',
  4:'Recovery is disabled.',
  5:'The full balance must exceed the ledger fee.',
  6:'Check ordinary attempts, pending payments, passcodes and registry pause.',
  8:'No matching funded wallet. Check the owner and receipt.',
  11:'Wait until the retry time and review again.',
  12:'Recovery attempt limit reached.',
});
function need(ok,reason) {
  if (!ok) throw new Error(reason);
}
function nat(n) {
  need(typeof n === 'bigint' && n >= 0n && n <= MAX,'Invalid uint64');
  return n;
}
function count(n,max=0xffffffff) {
  need(Number.isInteger(n) && n >= 0 && n <= max,'Invalid count');
  return n;
}
function sequence(n) {
  need(count(n) > 0,'Invalid exit sequence');
  return n;
}
function identity(p) {
  const name = p.toText();
  const id = Principal.fromText(name);
  need(id.toUint8Array().length > 0 && !id.isAnonymous(),'Invalid principal');
  return name;
}
const text = data => identity(Principal.fromUint8Array(Uint8Array.from(data)));
const bytes = name => Principal.fromText(name).toUint8Array();
const freeze = Object.freeze;
const encode = value => JSON.stringify(value,(_,v)=>typeof v === 'bigint' ? [String(v),'bigint'] : v);

export function exitClient({registry,owner,manager,registryWire,registryCall,ledger,connected,now,journal}) {
  const scope = freeze({registry:identity(registry),owner:identity(owner),ledger:identity(manager)});
  need(scope.registry !== scope.ledger,'Registry cannot be the manager ledger');
  const wire = {};
  for (const name of ['operation','exit_status','exit_receipt','withdraw_exit','reconcile_exit']) {
    const m = registryWire?.[name];
    const update = name === 'withdraw_exit' || name === 'reconcile_exit';
    need(m?.methodName === name && m.mode === (update ? 'update' : 'query')
      && (!update || typeof m.encodeRequest === 'function'),'Pin the registry exit Wire methods');
    if (update) wire[name] = m.encodeRequest;
  }
  const actor = () => Principal.fromText(scope.owner);
  const call = registryCall(Principal.fromText(scope.registry),actor());
  const bank = ledger(Principal.fromText(scope.ledger),actor());
  // An ordinary request and its exit can have the same number.
  const key = seq => [scope.registry,scope.owner,'withdraw-exit',seq].join('/');
  let generation = 0, current;

  function invalidate() {
    current = null;
    return ++generation;
  }
  function guard(g) {
    if (connected()?.toText() !== scope.owner) invalidate();
    need(g === generation,'Wallet or approval changed');
  }
  function verifyParty(row) {
    need(text(row.owner) === scope.owner && text(row.ledger) === scope.ledger,
      'Wrong exit owner or manager ledger');
  }

  async function inspect() {
    const g = generation;
    guard(g);
    const result = await call('exit_status');
    guard(g);
    if (result === null) return freeze({...scope,status:'missing'});
    const s = result?.some;
    need(s,'Invalid exit status');
    verifyParty(s);
    const code = count(s.code,255);
    const quota = freeze({protected:count(s.protected,RESERVED),shared:count(s.shared,SHARED),
      remaining:count(s.allowance)});
    need(quota.remaining === quota.protected + quota.shared,'Inconsistent recovery quota');
    const next = sequence(s.next_sequence);
    const latestExit = next > 1 ? next-1 : null;
    const hint = code === 6 && s.pending && latestExit
      ? 'Resume recovery sequence '+latestExit+' to check the pending payment.'
      : hints[code] ?? 'Unsupported exit status. Check the registry.';
    return freeze({...scope,status:code === 0 ? 'reviewable' : 'blocked',code,hint,latestExit,
      high:nat(s.high),gross:nat(s.available),fee:nat(s.fee),revision:count(s.revision,65535),
      rights:count(s.rights),pending:count(s.pending),ordinaryRemaining:count(s.remaining,4),
      sequence:next,quota,anchor:nat(s.anchor),
      retryAfter:nat(s.retry_after),serverNow:nat(s.now)});
  }
  function checkError(row) {
    // This image uses a zeroed receipt for a definitive registry rejection.
    // Contradictory status and payment fields must never clear the journal.
    const empty = ['gross','fee','anchor','expires','created','resolved'];
    const anon = p=>Principal.fromUint8Array(Uint8Array.from(p)).isAnonymous();
    need(row.sequence === 0 && row.revision === 0 && row.state === 0 && row.block === null
      && empty.every(field=>row[field] === 0n) && anon(row.owner) && anon(row.ledger),
      'Inconsistent exit rejection');
  }
  function receipt(row,seq) {
    need(row?.code === 0 && row.sequence === seq && [1,2,3].includes(row.state),
      'Invalid recovery receipt');
    verifyParty(row);
    const gross = nat(row.gross), fee = nat(row.fee);
    const block = row.block === null ? null : nat(row.block?.some);
    const created = nat(row.created), resolved = nat(row.resolved);
    const expires = nat(row.expires), anchor = nat(row.anchor);
    need(anchor <= created && created < expires && expires - created <= 300n*SECOND,
      'Invalid receipt time');
    need(gross > fee && (row.state === 2) === (block !== null)
      && (row.state === 1 ? resolved === 0n : resolved >= created),'Inconsistent exit result');
    return freeze({...scope,sequence:seq,status:['','pending','paid','refused'][row.state],
      gross,fee,net:gross-fee,destination:scope.owner,revision:count(row.revision,65535),
      anchor,expires,created,resolved,block});
  }
  function matches(r,plan) {
    need(plan.method === 'withdraw_exit' &&
      ['owner','registry','ledger','sequence','gross','fee','revision','anchor','expires']
        .every(field=>r[field] === plan[field]),'Signed recovery terms conflict');
  }
  async function resume(seq) {
    const g = generation;
    guard(g);
    sequence(seq);
    const [row,saved] = await Promise.all([call('exit_receipt',seq),journal.read(key(seq))]);
    guard(g);
    if (row?.code === 8) {
      checkError(row);
      return freeze({...scope,sequence:seq,status:saved ? 'unknown' : 'missing'});
    }
    const r = receipt(row,seq);
    if (saved) matches(r,saved);
    return r;
  }

  async function previous(s) {
    if (s.sequence === 1) {
      const row = await call('operation',s.high);
      need(row?.code === 0 && row.id === s.high && row.kind === 3 && row.state === 3
        && row.amount === s.gross && row.created === s.anchor && row.block === null,'Missing ordinary refusal');
    } else {
      const prior = await resume(s.sequence-1);
      need(prior.status === 'refused' && prior.gross === s.gross && prior.resolved === s.anchor,
        'Previous recovery is unresolved or inconsistent');
    }
  }
  function parameters(p) {
    if (p.method === 'withdraw_exit') return [bytes(scope.owner),p.sequence,bytes(scope.ledger),
      p.gross,p.fee,p.revision,p.anchor,p.expires];
    return [p.sequence,p.block === null ? null : {some:p.block}];
  }
  function signable(p) {
    // The exact Wire bytes are also the argument for the wallet's ICRC-21 preview.
    const arg = freeze([...wire[p.method](parameters(p))]);
    return freeze({...p,arg});
  }
  async function build(input,reserved) {
    if (input.action === 'reconcile') {
      need(Object.keys(input).every(k=>['action','sequence','block'].includes(k)),'Unexpected field');
      const r = await resume(input.sequence);
      need(r.status === 'pending','Only pending receipts can be verified');
      const block = input.block === undefined ? null : nat(input.block);
      return signable({...scope,method:'reconcile_exit',sequence:r.sequence,receipt:r,block});
    }
    need(input.action === 'withdraw' && Object.keys(input).every(k=>['action','expires'].includes(k)),
      'Use a full-wallet withdrawal with an explicit expiry');
    const s = await inspect();
    need(s.status === 'reviewable',s.hint ?? 'Recovery wallet unavailable');
    const {sequence:seq,gross,fee,revision,anchor,quota,high,retryAfter} = s;
    need(high > 0n && !s.pending && !s.rights && !s.ordinaryRemaining && gross > fee,
      'Settle the wallet and exhaust ordinary attempts first');
    need(quota.remaining > 0 && seq - 1 + quota.remaining <= RESERVED + SHARED
      && quota.protected === Math.max(0,RESERVED+1-seq),
      'Recovery capacity unavailable');
    const delay = seq === 1 ? 60n : quota.protected ? 900n : 86400n;
    need(retryAfter === anchor + delay*SECOND && s.serverNow >= retryAfter,'Wait for recovery cooldown');
    const expires = nat(input.expires);
    need(expires > s.serverNow && expires-s.serverNow <= 300n*SECOND,'Invalid recovery expiry');
    if (reserved !== undefined) need(reserved === seq,'Recovery sequence changed');
    else need(!await journal.read(key(seq)),'Unresolved submission. Resume its receipt');
    await previous(s);
    const liveFee = nat(await bank.icrc1_fee());
    need(liveFee === fee,'Ledger fee changed from '+fee+' to '+liveFee
      +' atoms. Request a manager fee refresh and review again.');
    return signable({...scope,method:'withdraw_exit',sequence:seq,high,destination:scope.owner,
      gross,fee,net:gross-fee,revision,anchor,retryAfter,expires,quota});
  }
  async function validate(g,plan) {
    if (plan.method === 'withdraw_exit') {
      const time = nat(await now());
      need(time >= plan.retryAfter && time < plan.expires && plan.expires-time <= 300n*SECOND,
        'Check the recovery wait time and expiry');
    }
    guard(g);
  }
  async function review(options) {
    const g = invalidate();
    guard(g);
    const input = structuredClone(options);
    const plan = await build(input);
    await validate(g,plan);
    guard(g);
    current = {input,plan};
    return plan;
  }
  async function confirm(plan) {
    const g = generation;
    guard(g);
    need(current && current.plan === plan,'Use the current unmodified approval');
    const {input} = current;
    current = null;
    await validate(g,plan);
    guard(g);
    const {method,sequence:seq} = plan;
    const record = method === 'withdraw_exit';
    if (record) need(await journal.insert(key(seq),plan),'Recovery sequence already submitted');
    let args;
    try {
      guard(g);
      const fresh = await build(input,record ? seq : undefined);
      // The shared allowance can decrease due to other users. Eligibility
      // and the owner's protected quota are still checked in build().
      need(encode({...fresh,quota:undefined}) === encode({...plan,quota:undefined}),
        'Recovery terms changed. Review again');
      args = parameters(fresh);
      await validate(g,plan);
      guard(g);
    } catch (error) {
      if (record) await journal.discard(key(seq),plan);
      throw error;
    }
    let result;
    try { result = await call(method,...args); }
    catch {
      guard(g);
      return freeze({...scope,sequence:seq,status:'unknown'});
    }
    guard(g);
    if (!record) {
      const row = await resume(seq);
      guard(g);
      // A concurrent reconciliation may already have finalized this exit.
      // Show the actual receipt even if our own evidence was declined.
      return freeze({...row,evidenceAccepted:result === true});
    }
    if (Number.isInteger(result?.code) && result.code > 0 && Object.hasOwn(hints,result.code)) {
      checkError(result);
      await journal.discard(key(seq),plan);
      guard(g);
      return freeze({...scope,sequence:seq,status:'rejected',code:result.code,hint:hints[result.code]});
    }
    const r = receipt(result,seq);
    matches(r,plan);
    return r;
  }
  return freeze({inspect,resume,review,confirm,invalidate});
}
