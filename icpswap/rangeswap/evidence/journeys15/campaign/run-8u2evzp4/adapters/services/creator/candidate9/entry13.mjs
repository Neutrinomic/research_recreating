// Confirm a creator's reviewed terms against the installed registry's ICRC-21
// renderer, then compare the exact submitted IC Wire bytes with the preview.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {poolHash, registryHash, ledgerHash} from './verify.mjs';
import {creatorClient} from '../client.mjs';
import {joinSqrt} from '../../../test/wallet/prices.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {bytes, client, digest, install, seed as wallet} from '../../registry/test/wallet.mjs';
import {adapter} from '../../registry/test/consent.mjs';
export {args} from '../../../test/chunked.mjs';

const named = name => Principal.selfAuthenticating(new TextEncoder().encode('creator-9/'+name));
const principal = id => bytes(Principal.fromText(id));
const atoms = n => String(n)+' atoms';
const hex = data => '0x'+Buffer.from(data).toString('hex');

// Encode separately from creatorClient.submit so that mapping a reviewed
// field to a different argument in the submitted request fails this test.
function transaction(r) {
  switch (r.action) {
    case 'fund':
    case 'withdraw': return ['move_funds',r.id,r.kind,r.amount,r.fee,r.expires];
    case 'issue': return ['issue',r.id,principal(r.ledger0),principal(r.ledger1),r.tier,r.amount,r.expires];
    case 'return': return ['return_code',r.id,r.link,r.expires];
    case 'create': return ['create_pool',r.id,r.link,r.initial.sqrt,r.expires];
    case 'reconcile': return r.block === null ? ['reconcile',r.id] : ['reconcile_at',r.id,r.block];
    default: assert.fail('Unexpected creator review');
  }
}

function checkFields(r, method, f) {
  assert.deepEqual([f.Account,f.Registry,f['Creation wallet ledger'],f.Method,f.Request],
    [r.owner,r.registry,r.manager,method,String(r.id)]);
  const recovery = r.action==='reconcile';
  const original = recovery ? r.receipt : r;
  assert.equal(f[recovery ? 'Original expiry (Unix nanoseconds)' : 'Expires at (Unix nanoseconds)'],
    String(original.expires));
  if (recovery) {
    assert.match(f.Effect,/No new transfer or activation/);
    assert.equal(f['Ledger block to verify'],r.block===null ? undefined : String(r.block));
  }
  if (original.kind<=3) {
    assert.equal(f[recovery ? 'Original signed ledger fee' : 'Signed ledger fee'],atoms(original.fee));
    const debit = ['','Staged debit including fee','Wallet debit including fee','Creation wallet debit including fee'];
    assert.equal(f[debit[original.kind]],atoms(original.gross));
    assert.equal(f[original.kind===3 ? 'Net receipt if delivered' : 'Credit to your creation wallet if funded'],
      atoms(original.net));
    if (original.kind===1) assert.equal(f['Staging subaccount'],hex(r.target.subaccount));
    if (original.kind===2) assert.equal(f['ICRC-2 spender'],r.registry);
    if (original.kind===3) assert.match(f.Recipient,/default account/);
    return;
  }
  assert.deepEqual([f['Token 0 ledger'],f['Token 1 ledger'],f['Pool swap fee'],f['Tick spacing']],
    [r.ledger0,r.ledger1,String(r.tier)+' ppm',String(r.spacing)]);
  if (r.action==='issue') {
    assert.equal(f['Signed passcode price'],atoms(r.amount));
    assert.equal(f['Debit from your creation wallet'],atoms(r.gross));
  } else {
    assert.equal(f['Passcode ticket'],String(r.link));
    assert.equal(f['Original passcode price'],atoms(r.originalPrice));
  }
  if (r.action==='return') {
    assert.equal(f['Credit to your creation wallet'],atoms(r.net));
  } else {
    for (const i of [0,1]) assert.equal(f['Token '+i+' transfer fee'],atoms(r.tokenFees[i]));
  }
  if (r.action==='create') {
    assert.equal(f['Signed initial square root price (Q96)'],String(joinSqrt(r.initial.sqrt)));
    assert.equal(f['Initial price (token 1 atoms per token 0 atom)'],'4');
    assert.match(f['Pool selection'],/not signed/);
  }
}

export async function seed(ctx) {
  const {pic,sender,canisterId:registry,baseline} = ctx;
  assert.equal(baseline.wasmSha256,registryHash);
  process.env.RANGESWAP_POOL_DIR=fileURLToPath(new URL('../../../services/protocol-claims/target/exact/fresh/',import.meta.url));
  const compiled=await loadPool();
  assert.equal(digest(compiled.wasm),poolHash);
  const {bank,token,govern,gov,bob,expires}=await wallet(ctx);
  assert.deepEqual([bank.hash,token.hash],[ledgerHash,ledgerHash]);
  const stage=named('stage'), pull=named('pull'), other=named('observer');
  const actors=[stage,pull,bob,other,gov,sender];
  assert.equal(new Set(actors.map(p=>p.toText())).size,actors.length);
  const consent=adapter(ctx);
  const operator=(await govern('metadata')).operator;
  const policy=async (price,on)=>assert.equal(await govern('set_policy',price,on,on,operator),0);
  const [a,b]=[bank.id,token.id].sort((a,b)=>a.toText()<b.toText() ? -1 : 1);
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  const log=async()=>(await bank.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const records=new Map(), writes=[];
  const journal={
    read:async k=>structuredClone(records.get(k)),
    async insert(k,v) {
      if (records.has(k)) return false;
      records.set(k,structuredClone(v)); return true;
    },
    async discard(k,v) {
      assert.deepEqual(records.get(k),v);
      records.delete(k);
    },
  };
  let pool, connected, expected;
  function connect(owner,extra={}) {
    connected=owner;
    return creatorClient({
      owner,registry,manager:bank.id,poolHash,connected:()=>connected,journal,now,
      base:{ledger:b,decimals:8},quote:{ledger:a,decimals:6},feePpm:3000,quotePerBase:'25',
      ledger(id,actor) {
        assert.equal(id.toText(),bank.id.toText());
        assert.equal(actor.toText(),owner.toText());
        const l=bank.as(actor);
        return Object.fromEntries(['icrc1_fee','icrc1_balance_of','icrc2_allowance'].map(m=>[m,(...args)=>l[m](...args)]));
      },
      registryCall(id,actor) {
        assert.equal(id.toText(),registry.toText());
        assert.equal(actor.toText(),owner.toText());
        const query=client(pic,id,baseline.wire,actor);
        return async (method,...args)=>{
          const m=baseline.wire[method];
          if (m.mode==='query') return query(method,...args);
          const arg=m.encodeRequest(args);
          assert.equal(method,expected.method);
          assert.equal(m.methodName,method);
          assert.equal(actor.toText(),expected.owner);
          assert.deepEqual(arg,expected.arg);
          const drop=expected.drop;
          expected=null;
          const result=m.decodeResponse(await pic.updateCall({canisterId:id,sender:actor,method,arg}));
          writes.push(method);
          if (drop) throw new Error('Dropped ingress response');
          return result;
        };
      },
      poolCall(id,actor) {
        assert.equal(actor.toText(),owner.toText());
        assert.equal(id.toText(),pool.toText());
        return client(pic,id,compiled.wire,actor);
      },
      ...extra,
    });
  }
  async function snapshot(actor,id) {
    const read=client(pic,registry,baseline.wire,actor);
    const wallet=await read('wallet');
    return [await govern('metadata'),await govern('balances'),wallet,
      await read('operations',0n,32),await read('operation',id),await govern('passcodes',bytes(actor),0n,32),
      await bank.balance(registry),await bank.balance(registry,Uint8Array.from(wallet.subaccount)),
      await bank.balance(actor),await log(),
      await bank.admin.icrc2_allowance({account:{owner:actor,subaccount:[]},spender:{owner:registry,subaccount:[]}}),
      await client(pic,pool,compiled.wire,actor)('pool_terms')];
  }
  async function commit(c,r,drop=false) {
    assert.equal(r.status,'review');
    const before=await snapshot(connected,r.id);
    const tx=transaction(r), [method]=tx;
    const arg=consent.encode(tx);
    const fields=await consent.fields(connected,tx);
    checkFields(r,method,fields);
    const generic=await consent.text(connected,tx);
    for (const [label,value] of Object.entries(fields)) assert.ok(generic.includes('**'+label+'** '+value),label);
    if (['reconcile','return','create'].includes(r.action)) {
      for (const stranger of [other,Principal.anonymous()]) {
        assert.ok((await consent.call(stranger,tx)).Err?.ConsentMessageUnavailable);
      }
    }
    const altered=Uint8Array.from([...arg,0]);
    assert.ok((await consent.preview(connected,method,altered)).Err?.UnsupportedCanisterCall);
    assert.deepEqual(await snapshot(connected,r.id),before);
    expected={method,arg,owner:r.owner,drop};
    const count=writes.length;
    const result=await c.confirm(r);
    assert.equal(expected,null,'Expected one matching Wire update');
    assert.equal(writes.length,count+1);
    if (drop) assert.equal(result.status,'unknown');
    await assert.rejects(c.confirm(r),/review/);
    return result;
  }
  const plan=(action,terms={})=>({action,expires,...terms});
  const fund=via=>plan('fund',{via});
  const send=async (c,input,drop=false)=>commit(c,await c.review(input),drop);
  const ready=plan('issue');
  const launch=plan('create',{issuance:2n});
  await assert.rejects(connect(stage).review(fund('stage')),/candidate/);
  pool=await install(ctx,compiled.wasm,compiled.arg);
  const admin=client(pic,pool,compiled.wire,sender);
  const empty=await admin('pool_terms');
  assert.deepEqual([empty.creation,empty.epoch,empty.active,empty.can_deposit],[0n,0n,[0n,0n],false]);
  assert.equal(await admin('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({canisterId:pool,sender,controllers:[gov,registry]});
  assert.equal(await govern('approve_hash',compiled.hash),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);
  await assert.rejects(connect(stage,{quotePerBase:'0'}).review(fund('stage')),/price/);
  const first=connect(stage);
  const stagePlan=await first.review(fund('stage'));
  assert.deepEqual([stagePlan.status,stagePlan.target.owner,stagePlan.target.amount,stagePlan.target.externalFee],
    ['ledger-required',registry.toText(),5n,2n]);
  await assert.rejects(first.confirm(stagePlan),/review/);
  await bank.mint(stage,7n);
  const sub=Uint8Array.from(stagePlan.target.subaccount);
  assert.ok('Ok' in await bank.as(stage).icrc1_transfer({to:{owner:registry,subaccount:[sub]},amount:5n,
    fee:[2n],from_subaccount:[],memo:[],created_at_time:[]}));
  assert.equal((await send(first,fund('stage'))).wallet.available,3n);
  assert.equal(await bank.balance(registry,sub),0n);
  const stale=await first.review(ready);
  await policy(5n,true);
  assert.ok((await consent.call(stage,transaction(stale))).Err?.ConsentMessageUnavailable);
  await assert.rejects(first.confirm(stale),/Insufficient|changed/);
  await policy(3n,true);
  await send(first,ready,true);
  const again=connect(stage);
  assert.equal((await again.resume(2n)).status,'ready');
  await policy(5n,false);
  await assert.rejects(again.review(launch),/disabled/);
  const refund=await again.review(plan('return',{issuance:2n}));
  assert.deepEqual([refund.originalPrice,refund.currentPrice],[3n,5n]);
  assert.equal((await commit(again,refund)).wallet.available,3n);
  assert.equal((await again.resume(2n)).status,'returned');
  assert.equal(await bank.balance(stage),0n);
  const block=await log();
  await bank.admin.set_fault(2);
  assert.equal((await send(again,plan('withdraw',{gross:3n}))).status,'pending');
  const reconcile={action:'reconcile',request:4n};
  assert.equal((await send(again,{...reconcile,block:0n})).status,'pending');
  const paid=await send(again,{...reconcile,block});
  assert.deepEqual([paid.status,paid.receipt.block,paid.wallet.available],['completed',block,0n]);
  assert.equal(await log(),block+1n);
  assert.equal(await bank.balance(stage),1n);
  await policy(3n,true);

  const second=connect(pull);
  const grant=await second.review(fund('pull'));
  assert.deepEqual([grant.status,grant.target.spender,grant.target.amount,grant.target.minimumBalance],
    ['ledger-required',registry.toText(),5n,7n]);
  await bank.mint(pull,7n);
  await bank.approve(pull,grant.target.amount);
  await bank.admin.set_fault(2);
  assert.equal((await send(second,fund('pull'))).status,'pending');
  await assert.rejects(second.review(fund('pull')),/pending funding/);
  assert.equal((await send(second,{action:'reconcile',request:1n})).wallet.available,3n);
  assert.equal(await bank.balance(pull),0n);
  assert.equal((await send(second,ready)).status,'ready');
  const loser=connect(bob);
  const spare=await send(loser,ready);
  assert.equal(spare.status,'ready');
  connected=pull;
  const activation=await second.review(launch);
  assert.deepEqual(activation.initial.sqrt,[0n,2n<<32n,0n]);
  await commit(second,activation,true);
  const winner=connect(pull);
  const live=await winner.resume(3n);
  assert.equal(live.status,'completed');
  assert.equal(live.pool.id,pool.toText());
  assert.deepEqual([live.pool.phase,live.pool.mode,live.pool.modeLabel,live.pool.canProvideLiquidity,
    live.pool.activeLiquidity,live.pool.sqrt],[3,1,'restricted',true,[0n,0n],activation.initial.sqrt]);
  assert.equal((await winner.resume(2n)).status,'spent');
  await assert.rejects(winner.review(plan('return',{issuance:2n})),/unavailable/);
  const guest=connect(bob);
  assert.equal((await guest.inspect()).pool.canProvideLiquidity,false);
  await assert.rejects(guest.review(plan('create',{issuance:spare.id})),/already active/);
  assert.equal((await send(guest,plan('return',{issuance:spare.id}))).wallet.available,8n);
  assert.equal((await govern('metadata')).available,0);
  assert.deepEqual(writes,['move_funds','issue','return_code','move_funds','reconcile_at','reconcile_at',
    'move_funds','reconcile','issue','issue','create_pool','return_code']);
  console.log('Candidate15 and registry V7 validated all 12 approved submissions across six methods, both ICRC-21 displays and exact Wire bytes.');
}
