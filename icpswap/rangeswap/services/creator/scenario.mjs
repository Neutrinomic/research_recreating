import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from '../registry/test/rehearse.mjs';
import {bytes, client, digest, install, seed as wallet} from '../registry/test/wallet.mjs';
import {creatorClient} from './client.mjs';
export {args} from '../../test/chunked.mjs';

const POOL = '0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b';
const REGISTRY = '4ec430e8d6c8e2e1707836be1cddde4a3d0abd4e042d56dfaebbafa79d91a826';
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const named = s => Principal.selfAuthenticating(new TextEncoder().encode('creator/' + s));

export async function seed(ctx) {
  const {pic, canisterId:registry, baseline, sender} = ctx;
  assert.equal(baseline.wasmSha256, REGISTRY);
  const local = fileURLToPath(new URL('../../target/candidate8/',import.meta.url));
  process.env.RANGESWAP_POOL_DIR = local;
  assert.equal(digest(await readFile(local+'rangeswap.manifest.json')),
    'b8fe213c43e466f603d19b3b67a7f4d9b714ad8667ab67ba80a52f6fbde39e12');
  const compiled = await loadPool();
  assert.equal(digest(compiled.wasm),POOL);
  const fixture = await readFile(new URL('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.equal(digest(fixture), LEDGER);
  const {govern,bank,token,gov,bob} = await wallet(ctx);
  const operator = (await govern('metadata')).operator;
  const policy = async (value, enabled) => assert.equal(await govern('set_policy',value,enabled,enabled,operator),0);
  const ordered = [bank.id,token.id].sort((a,b) => a.toText() < b.toText() ? -1 : 1);
  const now = async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n;
  const expires = await now() + 600_000_000_000n;
  const stage = named('staged'), pull = named('allowance');
  const records = new Map(), writes = [];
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
      owner,registry,manager:bank.id,poolHash:POOL,now,journal,connected:()=>connected,
      base:{ledger:ordered[1],decimals:8},quote:{ledger:ordered[0],decimals:6},
      feePpm:3000,quotePerBase:'25',
      registryCall(id, actor) {
        assert.equal(id.toText(),registry.toText());
        assert.equal(actor.toText(),owner.toText());
        const invoke = client(pic,id,baseline.wire,actor);
        return async (method,...args) => {
          if (baseline.wire[method].mode !== 'query') writes.push(method);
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
  await assert.rejects(connect(stage,{quotePerBase:'0'}).review(fund('stage')),/price/);
  await assert.rejects(connect(stage,{manager:token.id,ledger:()=>({})}).review(fund('stage')),/manager ledger/);
  const c = connect(stage);
  const instructions = await c.review(fund('stage'));
  assert.equal(instructions.status,'ledger-required');
  assert.equal(instructions.target.owner,registry.toText());
  assert.deepEqual([instructions.target.amount,instructions.target.externalFee],[5n,2n]);
  assert.deepEqual(instructions.initial.sqrt,[0n,2n << 32n,0n]);
  await assert.rejects(c.confirm(instructions), /review/);
  assert.deepEqual(writes,[]);
  await bank.mint(stage,7n);
  const sub = Uint8Array.from(instructions.target.subaccount);
  const staged = await bank.as(stage).icrc1_transfer({
    to:{owner:registry,subaccount:[sub]}, amount:5n, fee:[2n], from_subaccount:[], memo:[],created_at_time:[],
  });
  assert.ok('Ok' in staged);
  const deposit = await c.review(fund('stage'));
  assert.deepEqual([deposit.id,deposit.gross,deposit.net,deposit.fee],[1n,5n,3n,2n]);
  connected=pull;
  await assert.rejects(c.confirm(deposit), /Wallet changed/);
  connected=stage;
  assert.equal((await commit(c,fund('stage'))).wallet.available,3n);
  assert.equal(await bank.balance(registry,sub),0n);
  const issuance = await c.review(plan('issue'));
  await policy(5n,true);
  await assert.rejects(c.confirm(issuance),/Insufficient|changed/);
  await policy(3n,true);
  drop='issue';
  assert.equal((await commit(c,plan('issue'))).status,'unknown');
  const reconnect = connect(stage);
  const ready = await reconnect.resume(2n);
  assert.deepEqual([ready.status,ready.wallet.available,ready.receipt.amount],['ready',0n,3n]);
  await assert.rejects(reconnect.review(fund('stage')),/Existing passcode/);
  await policy(5n,false);
  await assert.rejects(reconnect.review(plan('create',{issuance:2n})),/disabled/);
  const refund = await reconnect.review(plan('return',{issuance:2n}));
  assert.deepEqual([refund.link,refund.originalPrice,refund.currentPrice,refund.net],[ready.receipt.ticket,3n,5n,3n]);
  const returned = await reconnect.confirm(refund);
  assert.equal(returned.wallet.available,3n);
  assert.equal((await reconnect.resume(2n)).status,'returned');
  assert.equal(await bank.balance(stage),0n);
  await assert.rejects(reconnect.confirm(refund),/review/);
  const draw = await reconnect.review(plan('withdraw',{gross:3n}));
  assert.deepEqual([draw.gross,draw.net,draw.destination],[3n,1n,stage.toText()]);
  const block = await log();
  await bank.admin.set_fault(2);
  assert.equal((await reconnect.confirm(draw)).status,'pending');
  assert.equal((await commit(reconnect,{action:'reconcile',request:4n,block:0n})).status,'pending');
  const paid = await commit(reconnect,{action:'reconcile',request:4n,block});
  assert.deepEqual([paid.status,paid.receipt.block,paid.wallet.available],['completed',block,0n]);
  assert.equal(await log(),block+1n);
  assert.equal(await bank.balance(stage),1n);
  await policy(3n,true);

  const d = connect(pull);
  const approve = await d.review(fund('pull'));
  assert.deepEqual([approve.status,approve.target.spender,approve.target.amount,approve.target.minimumBalance],
    ['ledger-required',registry.toText(),5n,7n]);
  await bank.mint(pull,7n);
  await bank.approve(pull,5n);
  await bank.admin.set_fault(2);
  const unconfirmed = await commit(d,fund('pull'));
  assert.deepEqual([unconfirmed.status,unconfirmed.wallet.available],['pending',0n]);
  await assert.rejects(d.review(fund('pull')), /pending funding/);
  assert.equal((await commit(d,{action:'reconcile',request:1n})).wallet.available,3n);
  assert.equal(await bank.balance(pull),0n);
  assert.equal((await commit(d,plan('issue'))).status,'ready');
  const other = connect(bob);
  const unused = await commit(other,plan('issue'));
  assert.equal(unused.status,'ready');
  connected=pull;
  const activation = await d.review(plan('create',{issuance:2n}));
  assert.deepEqual(activation.initial.sqrt,[0n,2n << 32n,0n]);
  drop='create_pool';
  assert.equal((await d.confirm(activation)).status,'unknown');
  const live = await connect(pull).resume(3n);
  assert.equal(live.status,'completed');
  assert.equal(live.pool.id,pool.toText());
  assert.deepEqual([live.pool.phase,live.pool.mode,live.pool.activeLiquidity],[3,1,[0n,0n]]);
  assert.deepEqual(live.pool.sqrt,activation.initial.sqrt);
  assert.equal((await d.resume(2n)).status,'spent');
  await assert.rejects(d.review(plan('return',{issuance:2n})),/unavailable/);
  const reconnected = connect(bob);
  assert.equal((await reconnected.inspect()).pool.id,pool.toText());
  await assert.rejects(reconnected.review(plan('create',{issuance:unused.id})),/already active/);
  await assert.rejects(connect(named('new')).review(fund('pull')), /already active/);
  connected=bob;
  assert.equal((await commit(other,plan('return',{issuance:unused.id}))).wallet.available,8n);
  assert.equal(writes.filter(method => method==='create_pool').length,1);
  assert.equal(writes.filter(method => method==='move_funds').length,3);
  assert.equal((await govern('metadata')).available,0);
}
