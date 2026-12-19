import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {openFundingJournal, pair, reviewStandard, route, standardWallet} from './review.mjs';

const principal = id => Principal.fromUint8Array(Uint8Array.of(id, 1));
const registry = principal(1), pool = principal(2), owner = principal(3);
const market = pair({ledger:principal(4), decimals:0}, {ledger:principal(5), decimals:0}, 3000);
const {ledger0, ledger1} = market;
const bytes = id => id.toUint8Array();
const grant = (allowance, expires_at = []) => ({allowance, expires_at});
const poolHash = 'ab'.repeat(32);
const expires = 2000n;
function fixture(t) {
  const dir = mkdtempSync(fileURLToPath(new URL('./target/unit-', import.meta.url)));
  const journal = openFundingJournal(dir + '/private.db', {create:true});
  t.after(() => { journal.close(); rmSync(dir, {recursive:true}); });
  const a = {owner, network:'local', names:['ICRC-1','ICRC-2'], grant:grant(0n),
    staged:0n, fee:2n, registered:2n, pending:0, high:0n, time:100n, rows:[],
    grantsRead:0, updates:[], lose:false, missing:false};
  const entry = {id:bytes(pool), phase:3, creation:7n, creator:bytes(owner),
    ledger0:bytes(ledger0), ledger1:bytes(ledger1), tier:3000, spacing:60, hash:Buffer.from(poolHash, 'hex')};
  const terms = {registry:bytes(registry), creation:7n, creator:bytes(owner), fee_ppm:3000, spacing:60,
    can_deposit:true, retired:false, remaining:16n, epoch:10n, active:[]};
  const meta = {ledger0:bytes(ledger0), ledger1:bytes(ledger1), fee0:2n, fee1:3n,
    mode:0, sqrt:[0n,1n<<32n,0n]};
  const registryCall = async (id, method) => {
    assert.equal(id.toText(), registry.toText());
    switch (method) {
      case 'pool_by_creation': return {some:entry};
      case 'get_pool': return {some:a.replacement ?? entry};
      case 'token_fee': return {some:a.registered};
      default: assert.fail(method);
    }
  };
  const call = async (id, method, ...args) => {
    assert.equal(id.toText(), pool.toText());
    switch (method) {
      case 'pool_terms': return terms;
      case 'metadata': return meta;
      case 'admission_capacity': return {pending:a.pending};
      case 'operation_page': return {...meta, owner:bytes(a.historyOwner ?? owner), pool:bytes(pool), high:a.high, rows:a.rows};
      case 'balances': return {high:a.high, available0:98n, reserved0:0n, available1:28n, reserved1:70n};
      case 'staging_subaccount': return Uint8Array.from([2, ...bytes(owner), ...Array(29).fill(0)]);
      case 'quote_for_all': return {code:0, quote:{some:{used:100n, gross:95n, residual:0n, fee:1n}}};
      case 'submit_detailed': {
        const [intent] = args;
        a.updates.push({method, intent});
        if (!a.missing) {
          a.high = intent.id;
          a.rows.push({status:{...intent, requested:intent.amount, funding:{gross:102n,fee:2n}}});
        }
        if (a.lose) throw new Error('dropped');
        return {code:0, reason:'accepted', high:a.high, fee0:2n, fee1:3n, now:a.time};
      }
      default: assert.fail(method);
    }
  };
  const ledger = id => {
    const selected = id.toText() === ledger0.toText();
    if (!selected) assert.equal(id.toText(), ledger1.toText());
    return {
      icrc1_name: async () => 'Same name',
      icrc1_symbol: async () => 'SAME',
      icrc1_decimals: async () => 0,
      icrc1_fee: async () => selected ? a.fee : 3n,
      icrc1_supported_standards: async () => (selected ? a.names : ['ICRC-1']).map(name => ({name,url:'test'})),
      icrc1_balance_of: async ({owner:id}) => id.toText() === owner.toText() ? 2000n : a.staged,
      icrc2_allowance: async ({account, spender}) => {
        assert.ok(selected && a.names.includes('ICRC-2'));
        assert.equal(account.owner.toText(), owner.toText());
        assert.equal(spender.owner.toText(), pool.toText());
        assert.deepEqual([account.subaccount, spender.subaccount], [[], []]);
        a.grantsRead++;
        return a.grant;
      },
      icrc1_transfer: async args => {
        a.updates.push({method:'transfer',args});
        a.staged += args.amount;
        if (a.lose) throw new Error('dropped');
        return {Ok:0n};
      },
      icrc2_approve: async args => {
        a.updates.push({method:'approve',args});
        a.grant = grant(args.amount, args.expires_at);
        if (a.lose) throw new Error('dropped');
        return {Ok:0n};
      },
    };
  };
  const options = {registry, pool, creation:7n, owner, pair:market, poolHash, journal,
    network:'local', session: () => a, now:async () => a.time, registryCall, call, ledger};
  const request = {input:ledger0, id:9n, amount:'100', route:route.pullDeposit, expires};
  return {a, entry, terms, meta, options, request, desk:standardWallet(options)};
}

test('operator checks the original registration and ledger before offering either route', async t => {
  const {a, entry, options, terms} = fixture(t);
  const review = await reviewStandard(options, ledger0);
  assert.equal(review.supportsPull, true);
  assert.equal(review.mutationRequired, false);
  assert.equal(a.grantsRead, 0);
  await assert.rejects(reviewStandard(options, principal(9)), /outside/);
  await assert.rejects(reviewStandard({...options,poolHash:'cc'.repeat(32)}, ledger0), /creation/);
  a.replacement = {...entry, creation:8n};
  await assert.rejects(reviewStandard(options, ledger0), /creation/);
  a.replacement = null;
  terms.retired = true;
  await assert.rejects(reviewStandard(options, ledger0), /identity/);
  terms.retired = false;
  terms.registry = bytes(owner);
  await assert.rejects(reviewStandard(options, ledger0), /identity/);
  assert.deepEqual(a.updates, []);
});

test('ICRC-1 only offers staging and never attempts an allowance read', async t => {
  const {a, options, desk, request} = fixture(t);
  a.names = ['ICRC-1','ICRC-20'];
  const review = await reviewStandard(options, ledger0);
  assert.deepEqual(review.routes, [route.stagedSwap,route.stagedDeposit]);
  await assert.rejects(desk.preview(request), /supported/);
  a.staged = 40n;
  const proposal = await desk.preview({...request, route:route.stagedDeposit});
  assert.equal(proposal.plan.budget.topUp, 60n);
  assert.equal(proposal.plan.budget.credit, 98n);
  assert.equal(a.updates.length, 0);
  assert.equal((await desk.confirm(proposal,'stage')).block, 0n);
  assert.equal(a.grantsRead, 0);
  assert.equal(a.updates[0].args.amount, 60n);
  assert.equal(a.updates[0].args.to.owner.toText(), pool.toText());
  assert.equal(a.updates[0].args.to.subaccount[0].length, 32);
  a.names = ['ICRC-2'];
  await assert.rejects(desk.preview(request), /ICRC-1/);
});

test('expired or insufficient allowance needs a separate exact approval', async t => {
  const {a, desk, request} = fixture(t);
  for (const previous of [grant(102n,[expires-1n]), grant(101n,[expires])]) {
    a.grant = previous;
    const plan = await desk.preview(request);
    assert.equal(plan.action, 'approve');
    assert.equal(plan.plan.budget.walletCost, 104n);
    await assert.rejects(desk.confirm(plan,'submit'), /consent/);
    await assert.rejects(desk.confirm(plan,'approve'), /Stale/);
  }
  assert.equal(a.updates.length, 0);
  const plan = await desk.preview(request);
  await desk.confirm(plan, 'approve');
  const {args} = a.updates[0];
  assert.deepEqual([args.amount, args.expected_allowance, args.expires_at, args.fee], [102n,[101n],[expires],[2n]]);
  assert.equal(args.spender.owner.toText(), pool.toText());
  assert.deepEqual(args.spender.subaccount, []);
  await assert.rejects(desk.preview({...request, amount:'99'}), /original terms/);
  const fresh = await desk.preview(request);
  assert.equal(fresh.action, 'submit');
  assert.equal((await desk.confirm(fresh, 'submit')).code, 0);
  assert.deepEqual(a.updates.map(u => u.method), ['approve','submit_detailed']);
});

test('an adequate grant or staged funds are usable only under a distinct new swap preview', async t => {
  const {a, desk, request} = fixture(t);
  a.grant = grant(500n,[expires]);
  a.staged = 102n;
  const pull = await desk.preview({...request, route:route.pullSwap});
  assert.equal(pull.plan.budget.remainingGrant,398n);
  assert.equal(pull.plan.intent.minimum,95n);
  const staged = await desk.preview({...request, route:route.stagedSwap});
  assert.equal(staged.plan.budget.walletCost,0n);
  await assert.rejects(desk.confirm(pull,'submit'), /Stale/);
  await assert.rejects(desk.confirm({...staged},'submit'), /Stale/);
  await desk.confirm(staged, 'submit');
  assert.equal(a.updates.length,1);
  assert.equal(a.updates[0].intent.route,route.stagedSwap);
});

test('drift blocks the displayed action before any new mutation', async t => {
  const {a, desk, request, terms} = fixture(t);
  for (const [object, key, value] of [
    [a,'owner',registry], [a,'network','changed'], [a,'fee',4n], [a,'registered',4n],
    [a,'historyOwner',registry], [a,'names',['ICRC-1']], [a,'pending',1],
    [a,'time',expires], [terms,'epoch',11n], [terms,'creation',9n],
  ]) {
    const proposal = await desk.preview(request);
    const old = object[key];
    object[key] = value;
    await assert.rejects(desk.confirm(proposal, 'approve'), undefined, key);
    object[key] = old;
  }
  a.grant = grant(102n, [expires]);
  const signed = await desk.preview(request);
  a.grant = grant(102n, [expires + 1n]);
  await assert.rejects(desk.confirm(signed,'submit'), /allowance/);
  assert.deepEqual(a.updates,[]);
});

test('missing approval result survives a new client and bars a silent switch to staging', async t => {
  const {a, options, request, desk} = fixture(t);
  const p = await desk.preview(request);
  a.lose = true;
  await assert.rejects(desk.confirm(p,'approve'), /dropped/);
  const other = standardWallet(options);
  assert.equal(other.fundingStatus(request.id).state, 'uncertain');
  await assert.rejects(other.preview({...request,id:10n,route:route.stagedDeposit}), /uncertain/);
  assert.equal(a.updates.length,1);
});

test('a missing or conflicting owner record never clears a lost admission', async t => {
  const {a, options, request, desk} = fixture(t);
  a.grant = grant(102n);
  a.lose = a.missing = true;
  const p = await desk.preview(request);
  await assert.rejects(desk.confirm(p,'submit'), /dropped/);
  const other = standardWallet(options);
  assert.equal((await other.inspectSubmission()).state,'uncertain');
  await assert.rejects(other.preview(request), /uncertain/);
  a.rows.push({status:{...p.plan.intent, requested:100n, funding:{gross:102n,fee:3n}}});
  await assert.rejects(other.inspectSubmission(), /Conflicting/);
  assert.equal(other.pendingSubmission().id,request.id);
  a.rows[0].status.funding.fee = 2n;
  await assert.rejects(standardWallet({...options,creation:8n}).inspectSubmission(), /pins/);
  assert.equal((await other.inspectSubmission()).state,'admitted');
  assert.equal(await other.inspectSubmission(),null);
  assert.equal(a.updates.length,1);
});
