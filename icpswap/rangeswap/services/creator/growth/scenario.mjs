import assert from 'node:assert/strict';
import {readFile, realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {bytes, client, digest, install, seed as wallet} from '../../registry/test/wallet.mjs';
import {creatorClient} from './client.mjs';
export {args} from '../../../test/chunked.mjs';

const POOL = '562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1';
const LEGACY = [
  'a1ef4959f173d6eea1d8278da099cbae0e588f9d44fec1021bcf582c6cbe2839',
  'ee4ac234548f9f9ae3883cb2b4f166dc1cedd33877c38d76bf3806b439be9224',
];
const INDEXED = [
  '2030b9d5e6ec589c4276354910983f7c1dee665570ed647bdb52870ae83d1730',
  '9a7eddf37c85fb53c62e49ba29c67b57e8d9b5c9a12c5f9dad993d92200bd0d8',
];
const MAX = (1n << 64n)-1n;
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const named = s => Principal.selfAuthenticating(new TextEncoder().encode('creator/' + s));

export async function seed(ctx) {
  const {pic, canisterId:registry, baseline, sender} = ctx;
  const modern = Boolean(baseline.wire.growth_capacity);
  assert.equal(Boolean(baseline.wire.growth_review),modern);
  assert.ok((modern ? INDEXED : LEGACY).includes(baseline.wasmSha256),'Unapproved registry image');
  const local = await realpath(process.env.RANGESWAP_POOL_DIR
    ?? fileURLToPath(new URL('../../../target/candidate10/',import.meta.url))) + '/';
  assert.equal(digest(await readFile(local+'rangeswap.manifest.json')),
    '2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5');
  const compiled = await loadPool(local);
  assert.equal(digest(compiled.wasm),POOL);
  const fixture = await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.equal(digest(fixture), LEDGER);
  const {govern,bank,token,gov,bob,b,x,y} = await wallet(ctx);
  const ordered = [bank.id,token.id].sort((a,b) => a.toText() < b.toText() ? -1 : 1);
  const now = async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n;
  const expires = await now() + 600_000_000_000n;
  const stage = named('staged'), pull = named('allowance');
  const records = new Map(), writes = [], reads = [];
  let connected = stage, drop;
  const log = async () => (await bank.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const journal = {
    read:async k => structuredClone(records.get(k)),
    async insert(k,v) {
      if (records.has(k)) return false;
      records.set(k,structuredClone(v));
      return true;
    },
    async discard(k,v) {
      assert.deepEqual(records.get(k),v);
      records.delete(k);
    },
  };
  function connect(owner, overrides={}) {
    connected=owner;
    return creatorClient({
      owner,registry,registryWire:baseline.wire,manager:bank.id,poolHash:POOL,now,journal,connected:()=>connected,
      base:{ledger:ordered[1],decimals:8},quote:{ledger:ordered[0],decimals:6},
      feePpm:3000,quotePerBase:'25',
      registryCall(id, actor) {
        assert.equal(id.toText(),registry.toText());
        assert.equal(actor.toText(),owner.toText());
        const invoke = client(pic,id,baseline.wire,actor);
        return async (method,...args) => {
          if (baseline.wire[method].mode !== 'query') writes.push(method);
          else reads.push(method);
          const result = await invoke(method,...args);
          if (drop === method) {
            drop = null;
            throw new Error('Dropped ingress response');
          }
          return result;
        };
      },
      ledger(id,actor) {
        assert.equal(id.toText(),bank.id.toText());
        const peer = bank.as(actor);
        return Object.fromEntries(['icrc1_fee','icrc1_balance_of','icrc2_allowance'].map(
          method=>[method,(...args)=>peer[method](...args)]));
      },
      poolCall(id,actor) {
        assert.equal(id.toText(),pool.toText());
        return client(pic,id,compiled.wire,actor);
      },
      ...overrides,
    });
  }
  const plan = (action,extra={}) => ({action,expires,...extra});
  const fund = via => plan('fund',{via});
  const commit = async (c, opts) => c.confirm(await c.review(opts));
  const provision = await connect(stage).inspect();
  assert.equal(provision.candidates,0);
  await assert.rejects(connect(stage).review(fund('stage')), /candidate/);
  const pool = await install(ctx,compiled.wasm,compiled.arg);
  assert.equal(await client(pic,pool,compiled.wire,sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({sender,canisterId:pool,controllers:[gov,registry]});
  assert.equal(await govern('approve_hash',compiled.hash),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);

  // Seed the same installed public path for both versions. Bob starts at
  // request 1, with eight atoms available and six global admissions used.
  assert.equal((await govern('metadata')).admissions,6);
  let high = 1n;
  const rounds = modern ? 130 : 61;
  for (let i=0; i<rounds; ++i) {
    const right = await b('issue',++high,x,y,3000,3n,expires);
    assert.equal(right.state,4);
    assert.equal((await b('return_code',++high,right.ticket,expires)).state,2);
  }
  const walletClient = connect(bob);
  const draw = plan('withdraw',{gross:8n});
  if (!modern) {
    assert.equal((await govern('metadata')).admissions,128);
    await assert.rejects(walletClient.review(plan('issue')), /Insufficient registry admissions/);
    await assert.rejects(walletClient.review({...draw,gross:7n}), /full wallet/);
    assert.equal((await commit(walletClient,draw)).status,'completed');
    assert.equal(await bank.balance(bob),6n);
    assert.deepEqual(writes,['move_funds']);
    console.log('Legacy review refused issue and partial withdrawal at 128. Full exit paid once.');
    return;
  }
  assert.equal((await govern('metadata')).admissions,266);
  assert.equal((await walletClient.inspect()).capacity.exit_attempts,4);
  const pages = [];
  let after = 0n;
  do {
    const page = await walletClient.historyPage({after,limit:32});
    pages.push(...page.items);
    after = page.next;
  } while (after !== null && pages.length <= 261);
  assert.equal(after,null);
  assert.deepEqual(pages.map(r=>r.id),Array.from({length:261},(_,i)=>BigInt(i+1)));
  const codes = await walletClient.historyPage({kind:'passcodes',limit:32});
  assert.equal(codes.items.length,32);
  assert.equal(codes.next,codes.items.at(-1).ticket);
  assert.equal(codes.items.every(r=>r.status==='returned'),true);
  const second = await walletClient.historyPage({kind:'passcodes',after:codes.next});
  assert.equal(second.items[0].id,66n);
  reads.length=0;
  const approval = await walletClient.review(plan('issue'));
  assert.equal(approval.id,262n);
  assert.deepEqual([...reads].sort(),['growth_capacity','growth_capacity','growth_review',
    'metadata','wallet','get_pool','token_fee','token_fee'].sort());
  // Another device issues the final possible passcode. The original issue
  // cannot be signed again. The owner can still return it and withdraw.
  const right = await b('issue',MAX-5n,x,y,3000,3n,expires);
  assert.equal(right.state,4);
  await assert.rejects(walletClient.confirm(approval), /admissions|changed|Existing/);
  assert.deepEqual(writes,[]);
  await assert.rejects(walletClient.review({...draw,gross:5n}), /outstanding passcodes/);
  const refund = await commit(walletClient,plan('return',{issuance:MAX-5n}));
  assert.deepEqual([refund.id,refund.wallet.available],[MAX-4n,8n]);
  await assert.rejects(walletClient.review({...draw,gross:7n}), /full wallet/);
  for (let tries=4; tries>1; --tries) {
    const exit = await walletClient.review(draw);
    assert.equal(exit.ownerReview.exitAttempts,tries);
    await bank.admin.set_fault(1);
    const refusal = await walletClient.confirm(exit);
    assert.deepEqual([refusal.status,refusal.wallet.available],['refused',8n]);
  }
  const block = await log();
  await bank.admin.set_fault(2);
  const pending = await commit(walletClient,draw);
  assert.deepEqual([pending.status,pending.id,pending.wallet.available],['pending',MAX,0n]);
  await assert.rejects(walletClient.review(draw),/request capacity/);
  const paid = await commit(walletClient,{action:'reconcile',request:MAX,block});
  assert.deepEqual([paid.status,paid.receipt.block,paid.wallet.high],['completed',block,MAX]);
  assert.equal(await log(),block+1n);
  assert.equal(await bank.balance(bob),6n);
  assert.ok(!reads.some(name=>['operations','passcodes','creations'].includes(name)));
  const last = await walletClient.historyPage({after:MAX-1n,limit:1});
  assert.deepEqual([last.next,last.items[0].id,last.items[0].block],[null,MAX,block]);
  assert.equal((await walletClient.historyPage({after:MAX})).items.length,0);

  const d = connect(pull);
  const approvalPlan = await d.review(fund('pull'));
  assert.deepEqual([approvalPlan.status,approvalPlan.target.amount],['ledger-required',5n]);
  await bank.mint(pull,7n);
  await bank.approve(pull,5n);
  await bank.admin.set_fault(2);
  assert.equal((await commit(d,fund('pull'))).status,'pending');
  await assert.rejects(d.review(fund('pull')), /pending funding/);
  assert.equal((await commit(d,{action:'reconcile',request:1n})).wallet.available,3n);
  assert.equal((await commit(d,plan('issue'))).status,'ready');
  await assert.rejects(d.review(plan('issue')), /Existing passcode/);
  const activate = await d.review(plan('create',{issuance:2n}));
  drop = 'create_pool';
  assert.equal((await d.confirm(activate)).status,'unknown');
  const live = await connect(pull).resume(3n);
  assert.deepEqual([live.status,live.pool.id,live.pool.phase],['completed',pool.toText(),3]);
  assert.deepEqual(live.pool.sqrt,activate.initial.sqrt);
  const created = await d.historyPage({kind:'creations'});
  assert.deepEqual([created.items[0].id,created.items[0].pool],[3n,pool.toText()]);
  assert.equal((await d.resume(2n)).status,'spent');
  assert.equal(writes.filter(method => method==='create_pool').length,1);
  assert.equal((await govern('metadata')).admissions,275);
  console.log('Verified 261 receipts, one-call filtered pages, eight-query issue review, high-ID return, four exits, final reconciliation and fresh pool activation.');
}
