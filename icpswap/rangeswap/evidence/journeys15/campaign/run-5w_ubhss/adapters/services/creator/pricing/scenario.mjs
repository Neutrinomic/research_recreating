// Fresh, local C15/V7 install. Faults below change the wallet's observation
// after reading the real fixture ledger. The registry and pool are unchanged.
import assert from 'node:assert/strict';
import {readFile, realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {adapter} from '../../registry/test/consent.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {bytes, client, digest, install, seed as wallet} from '../../registry/test/wallet.mjs';
import {creatorClient} from './client.mjs';
export {args} from '../../../test/chunked.mjs';

const POOL = '6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069';
const MANIFEST = 'cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864';
const REGISTRY = '041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c';
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const owner = Principal.selfAuthenticating(new TextEncoder().encode('creator/scale'));
const account = owner => ({owner,subaccount:[]});

export async function seed(ctx) {
  const {pic,canisterId:registry,baseline,sender} = ctx;
  assert.equal(baseline.wasmSha256,REGISTRY);
  assert.ok(baseline.wire.growth_review && baseline.wire.growth_capacity);
  const local = await realpath(process.env.RANGESWAP_POOL_DIR
    ?? fileURLToPath(new URL('../../../services/protocol-claims/target/exact/fresh/',import.meta.url))) + '/';
  assert.equal(digest(await readFile(local+'rangeswap.manifest.json')),MANIFEST);
  const image = await loadPool(local);
  assert.equal(digest(image.wasm),POOL);
  const {govern,gov,bank,token,expires} = await wallet(ctx);
  assert.deepEqual([bank.hash,token.hash],[LEDGER,LEDGER]);
  const pool = await install(ctx,image.wasm,image.arg);
  assert.equal(await client(pic,pool,image.wire,sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({sender,canisterId:pool,controllers:[gov,registry]});
  assert.equal(await govern('approve_hash',image.hash),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);

  const [quote,base] = [bank,token].sort((a,b)=>a.id.toText()<b.id.toText() ? -1 : 1);
  assert.deepEqual(await Promise.all([base,quote].map(t=>t.admin.icrc1_decimals())),[8,8]);
  const call = client(pic,registry,baseline.wire,owner), desk = client(pic,pool,image.wire,owner);
  const consent = adapter(ctx), records = new Map(), writes = [], reads = [], discarded = [];
  let fault = null, changeAfterInsert = false;
  const journal = {
    read:async k=>structuredClone(records.get(k)),
    async insert(k,v) {
      if (records.has(k)) return false;
      records.set(k,structuredClone(v));
      if (changeAfterInsert) {
        changeAfterInsert = false;
        fault = 'base';
      }
      return true;
    },
    async discard(k,v) {
      assert.deepEqual(records.get(k),v);
      discarded.push(v.id);
      records.delete(k);
    },
  };
  function connect(decimals=8,quotePerBase='0.25') {
    return creatorClient({
      owner,registry,registryWire:baseline.wire,manager:bank.id,poolHash:POOL,journal,
      base:{ledger:base.id,decimals:8},quote:{ledger:quote.id,decimals},feePpm:3000,quotePerBase,
      now:async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n,connected:()=>owner,
      registryCall(id,actor) {
        assert.deepEqual([id.toText(),actor.toText()],[registry.toText(),owner.toText()]);
        return async (method,...args)=>{
          if (baseline.wire[method].mode!=='query') writes.push([method,...args]);
          return call(method,...args);
        };
      },
      poolCall(id,actor) {
        assert.deepEqual([id.toText(),actor.toText()],[pool.toText(),owner.toText()]);
        return desk;
      },
      ledger(id,actor) {
        assert.equal(actor.toText(),owner.toText());
        const t = [base,quote].find(t=>t.id.toText()===id.toText());
        assert.ok(t,'Unpinned ledger');
        const peer = t.as(actor), side = t===base ? 'base' : 'quote';
        const api = {async icrc1_decimals() {
          reads.push([side,fault]);
          const observed = await peer.icrc1_decimals();
          if (fault==='offline') throw new Error('Ledger unavailable');
          return fault===side ? observed-1 : observed;
        }};
        if (t===bank) for (const m of ['icrc1_fee','icrc1_balance_of','icrc2_allowance']) {
          api[m] = (...args)=>peer[m](...args);
        }
        return api;
      },
    });
  }
  const log = async t=>(await t.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const snapshot = async()=>[await call('wallet'),await govern('metadata'),await desk('pool_terms'),
    await log(bank),await log(token),await bank.balance(registry),await bank.balance(owner),
    await bank.admin.icrc2_allowance({account:account(owner),spender:account(registry)}),
    records.size,writes.length];
  const fund = {action:'fund',via:'pull',expires}, issue = {action:'issue',expires};
  const create = issuance=>({action:'create',issuance,expires});
  const before = await snapshot();
  // The old 8/6 example and the corrected 8/8 display produce the same Q96.
  // Neither funding method may offer a ledger instruction for the wrong scale.
  for (const via of ['stage','pull']) {
    await assert.rejects(connect(6,'25').review({...fund,via}),/decimals/);
  }
  assert.ok(reads.some(([side])=>side==='quote'));
  assert.deepEqual(await snapshot(),before);
  const c = connect();
  const sign = async input=>c.confirm(await c.review(input));
  async function grant() {
    const p = await c.review(fund);
    assert.deepEqual([p.status,p.target.spender,p.target.amount,p.target.minimumBalance],
      ['ledger-required',registry.toText(),5n,7n]);
    await bank.mint(owner,7n);
    await bank.approve(owner,p.target.amount);
  }
  await grant();
  const valid = await c.review(fund);
  const approved = await snapshot();
  changeAfterInsert = true;
  await assert.rejects(c.confirm(valid),/decimals/);
  assert.ok(reads.some(([side,f])=>side==='base' && f==='base'));
  assert.deepEqual(discarded,[1n]);
  assert.deepEqual(await snapshot(),approved);
  fault = null;
  assert.equal((await sign(fund)).wallet.available,3n);
  assert.equal(await bank.balance(owner),0n);
  const approval = await c.review(issue);
  const paid = await snapshot();
  fault = 'quote';
  await assert.rejects(c.confirm(approval),/decimals/);
  assert.deepEqual(await snapshot(),paid);
  fault = null;
  assert.equal((await sign(issue)).status,'ready');

  // Losing the pricing service blocks creation but must not strand the right.
  fault = 'offline';
  await assert.rejects(c.review(create(2n)),/decimals/);
  const readsAtFailure = reads.length;
  const {operator} = await govern('metadata');
  assert.equal(await govern('set_policy',5n,true,true,operator),0);
  const refund = await c.review({action:'return',issuance:2n,expires});
  assert.deepEqual([refund.currentPrice,refund.originalPrice],[5n,3n]);
  assert.equal((await c.confirm(refund)).wallet.available,3n);
  const block = await log(bank);
  await bank.admin.set_fault(2);
  assert.equal((await sign({action:'withdraw',gross:3n,expires})).status,'pending');
  const exit = await sign({action:'reconcile',request:4n,block});
  assert.deepEqual([exit.status,exit.receipt.block,exit.wallet.available],['completed',block,0n]);
  assert.equal(await bank.balance(owner),1n);
  assert.equal(await log(bank),block+1n);
  assert.equal(reads.length,readsAtFailure);
  assert.equal(await govern('set_policy',3n,true,true,operator),0);

  fault = null;
  await grant();
  assert.equal((await sign(fund)).wallet.available,3n);
  assert.equal((await sign(issue)).status,'ready');
  const launch = await c.review(create(6n));
  const sqrt = [0n,2n<<32n,0n];
  assert.deepEqual([launch.initial.baseDecimals,launch.initial.quoteDecimals,
    launch.initial.quotePerBase,launch.initial.sqrt],[8,8,'0.25',sqrt]);
  const tx = ['create_pool',7n,launch.link,sqrt,expires];
  const fields = await consent.fields(owner,tx);
  assert.equal(fields['Initial price (token 1 atoms per token 0 atom)'],'4');
  assert.equal(fields['Signed initial square root price (Q96)'],String(2n<<96n));
  const live = await c.confirm(launch);
  assert.equal(live.status,'completed');
  assert.deepEqual(consent.encode(writes.at(-1)),consent.encode(tx));
  assert.deepEqual([live.pool.id,live.pool.creator,live.pool.phase,live.pool.mode,
    live.pool.sqrt,live.pool.canProvideLiquidity],[pool.toText(),owner.toText(),3,1,sqrt,true]);
  assert.deepEqual([...(await desk('metadata')).sqrt],sqrt);
  assert.equal((await connect().resume(6n)).status,'spent');
  assert.deepEqual(writes.map(([method])=>method),['move_funds','issue','return_code','move_funds',
    'reconcile_at','move_funds','issue','create_pool']);
  console.log('Verified stale 8/6 refusal, post-insert guard, return and reconciled exit offline, then 8/8 at 0.25 through V7 activation.');
}
