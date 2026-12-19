// One journal directory per original pool and owner, on a private local
// filesystem supporting atomic hard links and fsync. No secret keys stored.
import {mkdir, open, readdir, readFile, link, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {check, pin, text, bytes, staging} from './inventory.mjs';
import {exitRecovery} from './recovery.mjs';

const encode = value => JSON.stringify(value,(_,v) => typeof v === 'bigint' ? {integer:String(v)} : v);
const decode = s => JSON.parse(s,(_,v) => v && typeof v === 'object' && 'integer' in v ? BigInt(v.integer) : v);
const filename = n => String(n).padStart(10,'0') + '.json';
const terminal = state => ['paid','refused','declined'].includes(state);
const TX = 5, U64 = (1n << 64n) - 1n;

async function syncDirectory(path) {
  const d = await open(path,'r');
  try { await d.sync(); } finally { await d.close(); }
}

function journal(directory, scope) {
  async function load() {
    await mkdir(directory,{recursive:true, mode:0o700});
    const names = (await readdir(directory)).filter(x => !x.startsWith('.draft-')).sort();
    const events = [], last = [null,null], staged = [null,null];
    let refreshRequired = false;
    for (const [i,name] of names.entries()) {
      check(name === filename(i + 1), 'Missing or foreign journal record');
      const event = decode(await readFile(join(directory,name),'utf8'));
      check(same(event.scope,scope) && event.seq === i+1, 'Wrong owner or pool journal');
      if (event.kind === 'release' || event.kind === 'fees') {
        refreshRequired = event.kind === 'release';
        events.push(event);
        continue;
      }
      check([0,1].includes(event.asset) && [undefined,'staged'].includes(event.kind), 'Unknown journal entry');
      const partition = event.kind === 'staged' ? staged : last;
      const prior = partition[event.asset];
      if (event.state === 'intent') {
        check(!prior || ['refused','declined'].includes(prior.state) ||
          (event.kind === 'staged' && prior.state === 'paid' && event.request.id > prior.request.id),
          'Unsafe repeated intent');
      } else {
        check(prior && !terminal(prior.state) && same(event.request,prior.request), 'Broken attempt history');
      }
      partition[event.asset] = event;
      events.push(event);
    }
    return {events,last,staged,refreshRequired};
  }

  async function save(snapshot, event) {
    const seq = snapshot.events.length + 1;
    const record = {...event, seq, scope};
    const temp = join(directory,'.draft-' + randomUUID());
    const fd = await open(temp,'wx',0o600);
    try {
      await fd.writeFile(encode(record) + '\n');
      await fd.sync();
    } finally { await fd.close(); }
    try {
      // Only the writer that wins this exact sequence may submit a request.
      await link(temp,join(directory,filename(seq)));
      await syncDirectory(directory);
    } finally { await unlink(temp); }
    return structuredClone(record);
  }
  return {load,save};
}

// The adapter is permanently bound to one wallet identity and canister. It
// signs the Wire update itself. No authority is accepted from the operator.
export function refundRunner({identity, owner, actor, directory, now}) {
  const scope = {...pin(identity), owner:text(owner)};
  const sub = staging(scope.owner);
  check(scope.pool !== scope.owner && typeof now === 'function', 'Invalid refund owner or clock');
  const log = journal(directory,scope);
  const supports = name => actor.supports?.(name) === true || Boolean(actor.wire?.[name]);
  function call(method,...args) {
    check(text(actor.principal) === scope.owner && text(actor.canisterId) === scope.pool, 'Wallet or pool changed');
    return actor.call(method,...args);
  }
  async function checkBinding() {
    check(same([...(await call('staging_subaccount'))],sub), 'Unexpected caller subaccount');
    const terms = await call('pool_terms');
    check(terms.retired && terms.creation === scope.creation && text(terms.registry) === scope.registry, 'Wrong retirement');
    const m = await call('metadata');
    check(same([text(m.ledger0),text(m.ledger1)],scope.ledgers), 'Wrong pool ledgers');
    return {...terms,metadata:m};
  }

  async function preview(slip, expires) {
    const snapshot = await log.load();
    check(same(pin(slip),pin(scope)) && scope.owner === slip.owner && !slip.held, 'Owner, pool or exit hold mismatch');
    check(!snapshot.last.some(x => x && !terminal(x.state)), 'Reconcile the previous attempt first');
    check(!snapshot.refreshRequired, 'Refresh the pinned fees after returning a refused payment');
    const terms = await checkBinding();
    check(terms.can_exit && !terms.can_deposit, 'Exit policy blocked');
    const balances = await call('balances');
    const available = [balances.available0,balances.available1];
    check(terms.next_request === balances.high + 1n && balances.high === slip.high &&
      same(available,slip.available) && balances.reserved0 === 0n && balances.reserved1 === 0n &&
      same(slip.reserved,[0n,0n]), 'Owner balances changed');
    check((await call('positions',bytes(scope.owner),0n,1)).length === 0, 'LP or order still open');
    const m = await call('metadata');
    const fees = [m.fee0,m.fee1];
    check(m.records === slip.revision && m.mode === 1 && same(fees,slip.fees) &&
      same([text(m.ledger0),text(m.ledger1)],scope.ledgers), 'Stale inventory or pool metadata');
    const time = await now();
    check(typeof expires === 'bigint' && expires <= U64 && expires > time &&
      expires-time <= 3600000000000n, 'Invalid consent deadline');
    const asset = [0,1].find(i => available[i] > fees[i] && snapshot.last[i]?.state !== 'paid');
    if (asset === undefined) return null;
    const amount = available[asset];
    const request = {id:terms.next_request, route:TX, zero_for_one:asset === 0, amount,
      minimum:0n, partial:false, fee0:fees[0], fee1:fees[1], expires, subaccount:[]};
    return {scope:structuredClone(scope), version:snapshot.events.length, revision:m.records,
      asset, ledger:scope.ledgers[asset], destination:scope.owner, gross:amount,
      fee:fees[asset], net:amount-fees[asset], request};
  }

  async function authorize(slip,expires,approve) {
    const signed = await preview(slip,expires);
    if (!signed) return null;
    const displayed = structuredClone(signed);
    if (await approve(displayed) !== true) return null;
    check(same(displayed,signed), 'Review changed during confirmation');
    // Do not infer consent for changed amounts, IDs, fees, owners or revisions.
    check(same(signed,await preview(slip,expires)), 'Review new refund terms');
    const snapshot = await log.load();
    check(snapshot.events.length === signed.version, 'Concurrent journal change');
    const {asset,request,revision} = signed;
    const intent = await log.save(snapshot,{asset,request,revision,state:'intent'});
    snapshot.events.push(intent);
    // Any exception or termination leaves the durable intent outstanding.
    // Missing admission evidence alone cannot prove this request had no effect.
    // Choose once before calling. A failed detailed submission must never
    // fall through to a second update on the legacy endpoint.
    const detailed = supports('submit_detailed');
    const reply = await call(detailed ? 'submit_detailed' : 'submit',structuredClone(request));
    const code = detailed ? reply.code : reply;
    if (detailed) check(Number.isInteger(code) && typeof reply.reason === 'string' &&
      typeof reply.high === 'bigint' && typeof reply.now === 'bigint' &&
      typeof reply.fee0 === 'bigint' && typeof reply.fee1 === 'bigint' &&
      (code !== 0 || (reply.reason === 'accepted' && reply.high >= request.id)), 'Invalid admission evidence');
    const state = code === 0 ? 'pending' : [1,4,5,6,7].includes(code) ? 'declined' : 'conflict';
    return log.save(snapshot,{asset,request,revision,state,code,...(detailed ? {admission:reply} : {})});
  }

  async function recover(asset, evidenceBlock) {
    check([0,1].includes(asset), 'Unknown asset');
    const snapshot = await log.load(), prior = snapshot.last[asset];
    if (!prior || terminal(prior.state) || prior.state === 'conflict') return prior;
    await checkBinding();
    const {request:r,revision} = prior;
    const op = await call('operation',r.id);
    if (op.id === 0n) return prior;
    check(op.id === r.id && op.route === TX && op.zero_for_one === r.zero_for_one &&
      op.requested === r.amount && op.output.gross === r.amount && op.output.fee === (asset ? r.fee1 : r.fee0) &&
      op.minimum === 0n && op.expires === r.expires && op.subaccount.length === 0 && !op.partial,
      'Conflicting withdrawal evidence');
    const leg = op.output;
    const state = ({1:'pending',2:'pending',3:'unknown',4:'paid',5:'refused',7:'fee-hold',8:'disputed'})[leg.state];
    check(state && terminal(state) === op.settled && (state !== 'paid' || typeof leg.block?.some === 'bigint'),
      'Incomplete withdrawal evidence');
    if (state === 'unknown' && evidenceBlock !== undefined) {
      check(typeof evidenceBlock === 'bigint' && evidenceBlock >= 0n && evidenceBlock <= U64, 'Invalid receipt index');
      // The canister verifies the ledger and every original transfer field.
      // An accepted hint is not itself a final disposition.
      if (supports('verify_receipt') && await call('verify_receipt',r.id,1,evidenceBlock) !== true) {
        return recover(asset);
      }
      await call('reconcile_at',r.id,1,evidenceBlock);
      return recover(asset);
    }
    if (state === prior.state) return prior;
    return log.save(snapshot,{asset,request:r,revision,state,block:leg.block?.some ?? null});
  }
  return {preview, authorize, recover, history:log.load,
    ...exitRecovery({scope,log,call,checkBinding,recover,now,supports})};
}
