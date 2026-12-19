import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {inspectPool,ownerSlip,markdown,staging,pin,text} from './inventory.mjs';
import {refundRunner} from './runner.mjs';

const id = i => Principal.fromUint8Array(Uint8Array.of(i,1));
const owner = id(7), identity = pin({pool:id(1),registry:id(2),creation:1n,ledgers:[id(3),id(4)]});
const header = {
  ...identity,ledger0:id(3),ledger1:id(4),revision:9n,can_clear:false,
  fee0:2n,fee1:3n,inventory0:8n,inventory1:9n,protocol0:0n,protocol1:1n,
  receiver:id(6),owner_count:1n,operation_count:0n,position_count:0n,
};
const account = {owner,available0:10n,available1:2n,high:0n,reserved0:0n,reserved1:0n,
  staging:staging(owner),pending_funding:0,can_exit:true};
const page = {...header,owners:[account],operations:[],positions:[],next:null};
const scan = async () => inspectPool(identity,async()=>({some:page}));
const target = fileURLToPath(new URL('./target/',import.meta.url));
async function fixture() {
  await mkdir(target,{recursive:true});
  const directory = await mkdtemp(target+'unit-');
  const state = {revision:9n,sent:[],op:{id:0n}};
  const actor = {principal:owner,canisterId:id(1),async call(method,...args) {
    switch (method) {
      case 'pool_terms': return {retired:true,creation:1n,registry:id(2),next_request:1n,can_exit:true,can_deposit:false};
      case 'staging_subaccount': return staging(owner);
      case 'balances': return account;
      case 'positions': return [];
      case 'metadata': return {...header,records:state.revision,mode:1};
      case 'submit':
        state.sent.push(args[0]);
        if (state.throw) throw new Error('lost');
        return state.code ?? 0;
      case 'operation': return state.op;
      default: assert.fail(method);
    }
  }};
  const client = (overrides = {}) => refundRunner({identity,owner,actor,directory,now:async()=>10n,...overrides});
  return {state,actor,client,slip:ownerSlip(await scan(),owner)};
}

test('reject mixed revisions, incomplete pages, gaps and unauthorized clearance', async () => {
  let n = 0;
  await assert.rejects(inspectPool(identity,async()=>({some:{...page,revision:9n+BigInt(n++)}})),/revision/);
  for (const changes of [{owner_count:2n},{next:{some:3n}},{can_clear:true},{pool:id(17)},
      {owners:[{...account,reserved0:8n}]},{owners:[{...account,pending_funding:1}]}]) {
    await assert.rejects(inspectPool(identity,async()=>({some:{...page,...changes}})));
  }
});
test('unavailable staging stays unknown, and the report keeps dust in available', async () => {
  const report = await inspectPool(identity,async method => method === 'retirement_inventory'
    ? {some:page} : {some:{...header,owner,staging:staging(owner),started:1n,finished:2n,token0:null,
      token1:{some:{balance:5n,fee:3n}}}},{probeOwners:[owner]});
  assert.deepEqual(report.owners[text(owner)].dust,[0n,2n]);
  assert.match(markdown(report),/10\/2.*0\/2.*unknown\/5/);
});
test('unknown admission leaves a durable intent and prohibits every new send', async () => {
  const {client,state,slip} = await fixture();
  state.throw = true;
  await assert.rejects(client().authorize(slip,20n,()=>true),/lost/);
  assert.equal((await client().recover(0)).state,'intent');
  await assert.rejects(client().authorize(slip,20n,()=>true),/Reconcile/);
  await assert.rejects(client({owner:id(8)}).history(),/Wrong owner/);
  assert.equal(state.sent.length,1);
});
test('account changes, edited confirmation and stale revisions cannot authorize', async () => {
  const {client,actor,state,slip} = await fixture();
  await assert.rejects(client().authorize(slip,20n,p=>{p.net++;return true}),/confirmation/);
  await assert.rejects(client().authorize(slip,20n,()=>{++state.revision;return true}),/Stale/);
  state.revision = 9n;
  await assert.rejects(client().authorize(slip,20n,()=>{actor.principal=id(9);return true}),/Wallet/);
  assert.equal(state.sent.length,0);
});
test('two local instances cannot both dispatch the same consent', async () => {
  const {client,state,slip} = await fixture();
  const go = () => client().authorize(slip,20n,()=>true);
  const responses = await Promise.allSettled([go(),go()]);
  assert.equal(responses.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(state.sent.length,1);
});
test('conflicts, fee holds, disputes and mismatched evidence cannot trigger replacement', async () => {
  const {client,state,slip} = await fixture();
  await client().authorize(slip,20n,()=>true);
  const r = state.sent[0];
  state.op = {...r, requested:r.amount, settled:false,output:{gross:r.amount,fee:2n,state:7,block:null}};
  assert.equal((await client().recover(0)).state,'fee-hold');
  state.op.output.state=8;
  assert.equal((await client().recover(0)).state,'disputed');
  state.op.requested=11n;
  await assert.rejects(client().recover(0),/Conflicting withdrawal/);
  await assert.rejects(client().authorize(slip,20n,()=>true),/Reconcile/);
  assert.equal(state.sent.length,1);
  const other = await fixture();
  other.state.code=2;
  assert.equal((await other.client().authorize(other.slip,20n,()=>true)).state,'conflict');
  await assert.rejects(other.client().authorize(other.slip,20n,()=>true),/Reconcile/);
});

test('detailed admission saves the reason and never falls through to a second submit', async () => {
  const {client,actor,state,slip} = await fixture();
  const raw = actor.call;
  actor.supports = m => m === 'submit_detailed';
  let calls = 0;
  actor.call = async (m,...a) => {
    if (m !== 'submit_detailed') return raw(m,...a);
    if (++calls === 2) throw new Error('dropped detailed reply');
    return {code:1,reason:'stale_fee',fee0:4n,fee1:3n,high:0n,now:11n};
  };
  const failed = await client().authorize(slip,20n,()=>true);
  assert.equal(failed.state,'declined');
  assert.equal(failed.admission.reason,'stale_fee');
  await assert.rejects(client().authorize(slip,20n,()=>true),/dropped/);
  assert.equal(state.sent.length,0);
  assert.equal((await client().history()).last[0].state,'intent');
});

test('release requires a genuine hold and independent fresh confirmations', async () => {
  const {client,actor,state,slip} = await fixture();
  const raw = actor.call, calls = [];
  actor.supports = m => ['return_refused','request_fee_refresh'].includes(m);
  actor.call = async (m,...a) => {
    if (m === 'return_refused') {
      calls.push(m);
      assert.deepEqual(a,[1n,1]);
      state.op.output.state = 5;
      state.op.settled = true;
      throw new Error('lost release reply');
    }
    if (m === 'request_fee_refresh') {
      calls.push(m);
      return true;
    }
    return raw(m,...a);
  };
  const c = client();
  await c.authorize(slip,20n,()=>true);
  state.op = {...state.sent[0],requested:10n,settled:false,output:{gross:10n,fee:2n,state:3,block:null,execution:null}};
  await assert.rejects(c.returnRefused(1n,1,()=>true),/BadFee/);
  state.op.output.state = 7;
  assert.equal((await c.recover(0)).state,'fee-hold');
  assert.equal(await c.returnRefused(1n,1,()=>false),null);
  await assert.rejects(c.returnRefused(1n,1,plan=>{plan.leg=2;return true}),/confirmation/);
  await assert.rejects(c.returnRefused(1n,1,()=>true),/lost release/);
  assert.equal((await client().recover(0)).state,'refused');
  await assert.rejects(client().preview(slip,20n),/Refresh/);
  assert.equal(await client().requestFeeRefresh(()=>false),null);
  assert.equal((await client().requestFeeRefresh(()=>true)).revision,9n);
  assert.deepEqual(calls,['return_refused','request_fee_refresh']);
  assert.equal(state.sent.length,1);
});

test('staged review binds the original amount, fee, pool and owner, including repeat late deposits', async () => {
  const {client,actor,state} = await fixture();
  const raw = actor.call;
  actor.supports = () => true;
  let amount=10n, fee=1n, sends=0, status={id:0n,state:0,code:0};
  actor.call = async (m,...a) => {
    if (m === 'staged_return_balance') return {code:0,balance:amount,fee};
    if (m === 'staged_return_status') return status;
    if (m === 'return_staged') {
      const [asset,id,gross,f,expires] = a;
      assert.equal(text(asset),identity.ledgers[0]);
      sends++;
      amount=0n;
      return status={id,code:0,state:3,gross,fee:f,expires,block:{some:BigInt(sends-1)}};
    }
    return raw(m,...a);
  };
  await assert.rejects(client().authorizeStaged(0,20n,()=>{++amount;return true}),/Review changed/);
  await assert.rejects(client().authorizeStaged(0,20n,()=>{++fee;return true}),/Review changed/);
  assert.equal(sends,0);
  assert.equal((await client().authorizeStaged(0,20n,()=>true)).block,0n);
  assert.equal(await client().previewStaged(0,20n),null);
  amount=fee;
  assert.equal(await client().previewStaged(0,20n),null);
  amount=19n;
  assert.equal((await client().authorizeStaged(0,20n,()=>true)).request.id,2n);
  assert.equal(sends,2);
  assert.equal(state.sent.length,0);
  actor.canisterId=id(20);
  await assert.rejects(client().recoverStaged(0,1n),/Wallet or pool/);
});

test('a prior wallet staged return requires its exact receipt and cannot be reissued', async () => {
  const {client,actor} = await fixture();
  const raw = actor.call, requests = [];
  actor.supports = () => true;
  const row = {code:0,id:23n,state:2,gross:57n,fee:3n,expires:16n,block:null};
  actor.call = async (m,...a) => {
    if (m === 'staged_return_status') return {...row};
    if (m === 'reconcile_staged_return_at') {
      requests.push(a);
      if (a[2] === 11n) {row.state=3;row.block={some:11n};}
      return true;
    }
    return raw(m,...a);
  };
  assert.equal((await client().recoverStaged(1,0n)).state,'unknown');
  assert.equal((await client().history()).events[0].source,'existing-owner-request');
  await assert.rejects(client().authorizeStaged(1,20n,()=>true),/earlier staged/);
  assert.equal((await client().recoverStaged(1,11n)).block,11n);
  assert.deepEqual(requests.map(([token,id,b])=>[text(token),id,b]),
    [[identity.ledgers[1],23n,0n],[identity.ledgers[1],23n,11n]]);
});
